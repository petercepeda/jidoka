import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeTicketProvider, SqliteStore, buildInbox, parseRefinement, previewTicketUpdate, refinementView, serializeRefinement, updateTicket, type Ticket } from '../src/index.js';

const ticket = (): Ticket => ({ key: 'DEMO-5', title: 'Clean up exports', description: 'Old exports pile up.', type: 'story', components: [], labels: [], links: [], fetched: [] });
function setup(basedOn: { description: string } | undefined = { description: 'Old exports pile up.' }) {
  const store = SqliteStore.open(':memory:');
  const tickets = new FakeTicketProvider([ticket()]);
  store.createWorkItem({ id: 'w', title: 'Clean up exports', ticket: { provider: 'jira', key: 'DEMO-5' }, createdAt: '2026-01-01T10:00:00Z' });
  const propose = (id: string, text: string, from = basedOn) => {
    for (const d of store.draftsForWorkItem('w')) store.setDraftStatus(d.id, 'discarded');
    store.insertDraft({ id, workItemId: 'w', kind: 'ticket_text', status: 'draft', createdAt: '2026-01-01T10:00:00Z', body: serializeRefinement({ ...parseRefinement(text)!, ...(from ? { basedOn: from } : {}) }) });
  };
  propose('d1', 'Delete exports after 90 days.');
  const deps = { store, tickets, disclosure: 'Posted by a tool.' };
  return { store, tickets, propose, deps, now: () => tickets.tickets.get('DEMO-5')!.description, view: () => refinementView(store.draftsForWorkItem('w')) };
}

test('the preview shows exactly what the update then writes, and writes nothing itself (H1)', async () => {
  const t = setup();
  const p = await previewTicketUpdate(t.deps, 'd1');
  assert.ok(p.ok);
  assert.equal(t.now(), 'Old exports pile up.');
  assert.match(p.text, /Delete exports after 90 days\.[\s\S]*Posted by a tool\./);
  assert.deepEqual(await updateTicket(t.deps, 'd1'), { ok: true });
  assert.equal(t.now(), `${p.text}\n\n## Original description\n\n${p.original}`);
  assert.ok(t.view()!.taken && t.view()!.content.written);
  assert.equal(buildInbox({ workItems: t.store.listWorkItems(), runs: [], drafts: t.store.draftsForWorkItem('w') })[0]!.pendingDrafts, 0);
  assert.ok(!(await updateTicket(t.deps, 'd1')).ok, 'a second click has nothing left to do');
});
test('a ticket someone edited since is not overwritten, whether they did it before the preview or after it', async () => {
  const t = setup();
  assert.ok((await previewTicketUpdate(t.deps, 'd1')).ok);
  t.tickets.tickets.get('DEMO-5')!.description = 'Edited meanwhile.';
  for (const r of [await updateTicket(t.deps, 'd1'), await previewTicketUpdate(t.deps, 'd1')]) assert.ok(!r.ok && r.changed && /Someone changed this ticket/.test(r.error));
  assert.equal(t.now(), 'Edited meanwhile.');
  assert.equal(t.view()!.taken, false, 'it still waits for the person');
});
test('a proposal that does not know what the ticket said is never written over it', async () => {
  const t = setup();
  t.propose('d2', 'Text.', undefined);
  t.store.updateDraftBody('d2', serializeRefinement(parseRefinement('Text.')!));
  const r = await updateTicket(t.deps, 'd2');
  assert.ok(!r.ok && /cannot tell whether it has changed/.test(r.error));
  assert.equal(t.now(), 'Old exports pile up.');
});
test('an answer lost after the write went through is recovered by trying again', async () => {
  const t = setup();
  const real = t.tickets.replaceDescription.bind(t.tickets);
  t.tickets.replaceDescription = async (...a) => { await real(...a); throw new Error('No answer in 30 seconds.'); };
  const r = await updateTicket(t.deps, 'd1');
  assert.ok(!r.ok && /may or may not have been updated/.test(r.error));
  const written = t.now();
  t.tickets.replaceDescription = real;
  const again = await previewTicketUpdate(t.deps, 'd1');
  assert.ok(!again.ok && again.already && !again.changed, 'nobody else is blamed for our own write');
  assert.ok(t.view()!.content.written);
  assert.equal(t.now(), written);
});
test('a second refinement replaces the first on the ticket and keeps the one original', async () => {
  const t = setup();
  await updateTicket(t.deps, 'd1');
  t.propose('d2', 'Delete exports after 30 days.', { description: t.now() });
  const p = await previewTicketUpdate(t.deps, 'd2');
  assert.ok(p.ok && p.original === 'Old exports pile up.');
  await updateTicket(t.deps, 'd2');
  assert.doesNotMatch(t.now(), /90 days/);
  assert.equal(t.now().match(/Original description/g)!.length, 1);
});
test('a tracker that stores the text in its own marks is still recognised as holding it', async () => {
  const t = setup();
  t.deps.disclosure = '_By a tool._';
  const stars = (s: string) => s.replace(/_(By a tool\.)_/, '*$1*');
  t.tickets.asStored = (_k, s) => stars(s);
  await updateTicket(t.deps, 'd1');
  t.tickets.tickets.get('DEMO-5')!.description = stars(t.now());
  t.propose('d2', 'Second.', { description: t.now() });
  const p = await previewTicketUpdate(t.deps, 'd2');
  assert.ok(p.ok);
  assert.equal(p.original, 'Old exports pile up.', 'the preview promises what the write does');
});
test('a ticket that cannot be reached is an error in words, never an empty ticket', async () => {
  const t = setup();
  t.tickets.getTicket = async () => { throw new Error('offline'); };
  const r = await previewTicketUpdate(t.deps, 'd1');
  assert.ok(!r.ok && !r.changed && /Could not read DEMO-5: offline/.test(r.error));
});
