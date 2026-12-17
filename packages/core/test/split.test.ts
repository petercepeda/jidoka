import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FakeTicketProvider, RunService, SqliteStore, buildInbox, buildPrompt, childUrl, classifyOutcome, closingResult, createSplit, editPiece, parseSplit, parseStream, previewSplit, runNotice, splitForRun, splitView,
  type AgentResult, type AgentRunner, type AgentStart, type Ticket, type Workspace, type WorkspaceRequest,
} from '../src/index.js';

const questions = '```jidoka-questions\n[{"header":"Cutoff","question":"How old is old?","options":[{"label":"30 days"},{"label":"90 days","recommended":true}]}]\n```';
const message = `Cut where the storage ends and the job begins.

### Record when an export was made

Every new export has a date.

\`\`\`ts
### not a title
\`\`\`

### Delete old exports

Needs "Record when an export was made" first. Ask @sam.

### Show what was deleted

A line per night.

${questions}`;

test('each level-three heading is a piece, what is above the first is for the reader, and code is not a heading (F6)', () => {
  const s = parseSplit(message)!;
  assert.deepEqual(s.pieces.map((p) => p.title), ['Record when an export was made', 'Delete old exports', 'Show what was deleted']);
  assert.equal(s.overview, 'Cut where the storage ends and the job begins.');
  assert.match(s.pieces[0]!.text, /### not a title/);
  assert.equal(s.questions.length, 1);
  assert.doesNotMatch(s.pieces[2]!.text, /jidoka-questions/);
});
test('a remark after the last piece is not created as part of it', () => {
  const s = parseSplit('### A\n\nBody.\n\n## Notes\n\nStart with A.')!;
  assert.equal(s.pieces[0]!.text, 'Body.');
  assert.match(s.overview, /Start with A/);
});
test('two pieces with the same title stay two, and an answer with no pieces is still shown', () => {
  assert.deepEqual(parseSplit('### A\nx\n### **a**\ny')!.pieces.map((p) => p.title), ['A', 'a (2)']);
  const none = parseSplit('The subtasks it has cover all of it.')!;
  assert.deepEqual([none.pieces.length, none.overview], [0, 'The subtasks it has cover all of it.']);
  for (const m of [undefined, '', ' \n']) assert.equal(parseSplit(m), undefined);
});
test('a created ticket is linked from its parent, and nowhere when that address is not known', () => {
  assert.equal(childUrl({ key: 'DEMO-5', url: 'https://example.atlassian.net/browse/DEMO-5' }, 'DEMO-16'), 'https://example.atlassian.net/browse/DEMO-16');
  assert.equal(childUrl({ key: 'acme/widgets#7', url: 'https://github.com/acme/widgets/issues/7' }, 'acme/widgets#12'), 'https://github.com/acme/widgets/issues/12');
  assert.equal(childUrl({ key: 'DEMO-5' }, 'DEMO-16'), undefined);
});
test('a split again is told what is there already and what the person asked for', () => {
  const p = buildPrompt({ kind: 'decompose', ticket: { key: 'DEMO-5', title: 't', description: 'd' }, baseBranch: 'main', existing: ['Delete old exports'], priorProposal: 'x </previous> y', note: 'Two at most.' });
  assert.match(p, /already has these subtasks[\s\S]*- Delete old exports/);
  assert.match(p, /Two at most\./);
  assert.equal(p.match(/<\/previous>/g)!.length, 1);
});

async function setup(messages: (string | undefined)[], over: Partial<Ticket> = {}) {
  const ticket: Ticket = { key: 'DEMO-5', title: 'Clean up exports', description: 'Old exports pile up.', type: 'story', components: [], labels: [], links: [], fetched: [], ...over };
  const store = SqliteStore.open(':memory:');
  const starts: AgentStart[] = [], prepared: WorkspaceRequest[] = [];
  const stream = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text });
  const runner: AgentRunner = { start: (s) => {
    starts.push(s);
    const m = messages[starts.length - 1];
    const events = m === undefined ? [] : parseStream(stream(m));
    const exitCode = m === undefined ? 1 : 0, said = closingResult(events)?.text;
    const r: AgentResult = { outcome: classifyOutcome({ exitCode, events }), exitCode, signalled: false, events, ...(said !== undefined ? { finalMessage: said } : {}) };
    return { done: Promise.resolve(r), stop: () => {} };
  } };
  const workspace: Workspace = { prepare: async (r) => { prepared.push(r); return { ok: true, cwd: '/w', notes: [], baseBranch: 'main' }; } };
  const absent = async () => ({ kind: 'absent' as const });
  const tickets = new FakeTicketProvider([ticket]);
  const svc = new RunService({ store, runner, workspace, allowedModes: ['bypassPermissions'], streamPath: (id) => `/s/${id}.jsonl`, tickets, forge: {
    getPullRequest: absent, changedFiles: absent, readFileAtBase: absent, unresolvedThreads: absent, findPullRequestByBranch: absent, openPullRequest: async () => ({ ok: false as const, error: 'no' }),
  } });
  const imp = await svc.importTicket({ provider: 'jira', key: 'DEMO-5' });
  assert.ok(imp.ok);
  const id = imp.workItemId;
  const split = async (o: Parameters<RunService['startSplit']>[1] = {}) => { const r = await svc.startSplit(id, { repo: 'acme/widgets', ...o }); if (r.ok) await r.done; return r; };
  const row = () => buildInbox({ workItems: store.listWorkItems(), runs: store.listRuns(), drafts: store.draftsForWorkItem(id) })[0]!;
  const view = () => splitView(store.draftsForWorkItem(id))!;
  const there = () => (tickets.subtasks.get('DEMO-5') ?? []).map((s) => s.title);
  return { store, svc, id, tickets, starts, prepared, split, row, view, there, stream, deps: { store, tickets } };
}

test('a split only reads: no branch is cut, nothing is created, and it waits for the person', async () => {
  const t = await setup([message]);
  await t.split();
  assert.deepEqual([t.prepared[0]!.branch, t.prepared[0]!.kind, t.there()], [undefined, 'decompose', []]);
  assert.deepEqual([t.row().attention, t.row().reason], ['needs_decision', 'A proposed split is ready to read']);
  assert.match(runNotice(t.store.listRuns()[0]!, { id: t.id, title: 't' })!.body, /proposed split is ready/);
});
test('a ticket that cannot have subtasks is refused before a run is spent on it', async () => {
  const t = await setup([message], { type: 'subtask' });
  const r = await t.split();
  assert.ok(!r.ok && /itself a subtask/.test(r.error));
  assert.equal(t.starts.length, 0);
});
test('the preview shows exactly what is then created, for the chosen pieces and no others (H1)', async () => {
  const t = await setup([message]);
  await t.split();
  const p = await previewSplit(t.deps, t.view().id, [1, 2]);
  assert.ok(p.ok);
  assert.deepEqual([t.there(), p.create.length, p.changed], [[], 2, false], 'looking creates nothing');
  assert.match(p.create[0]!.text, /Posted by Jidoka/);
  assert.doesNotMatch(p.create[0]!.text, /@sam/);
  assert.deepEqual(await createSplit(t.deps, t.view().id, [1, 2]), { ok: true, created: 2 });
  assert.deepEqual(t.tickets.subtasks.get('DEMO-5'), p.create.map((c) => ({ title: c.title, markdown: c.text })));
  assert.deepEqual(t.view().content.pieces.map((x) => x.done?.key), [undefined, 'DEMO-5-sub1', 'DEMO-5-sub2']);
  assert.deepEqual([t.row().attention, t.row().reason], ['idle', 'Not built yet']);
});
test('a failure partway says what exists, and trying again finishes the list without doubling it (H3)', async () => {
  const t = await setup([message]);
  await t.split();
  t.tickets.failSubtaskAt = 2;
  const r = await createSplit(t.deps, t.view().id, [0, 1, 2]);
  assert.ok(!r.ok && r.created === 1 && /1 created.*"Delete old exports" was not created/.test(r.error));
  assert.equal(t.row().attention, 'needs_decision', 'it still waits');
  assert.deepEqual(await createSplit(t.deps, t.view().id, [0, 1, 2]), { ok: true, created: 2 });
  assert.deepEqual(t.there(), ['Record when an export was made', 'Delete old exports', 'Show what was deleted']);
});
test('one whose answer was lost may exist, so it is not called missing, and the next look finds it', async () => {
  const t = await setup([message]);
  await t.split();
  const create = t.tickets.createSubtask.bind(t.tickets);
  t.tickets.createSubtask = async (...a) => { await create(...a); throw new Error('socket hang up'); };
  const r = await createSplit(t.deps, t.view().id, [0]);
  assert.ok(!r.ok && /may or may not have been created: socket hang up/.test(r.error));
  const p = await previewSplit(t.deps, t.view().id, [0]);
  assert.ok(!p.ok && p.already);
  assert.equal(t.there().length, 1);
  assert.ok(t.view().content.pieces[0]!.done);
});
test('when what is there cannot be read, nothing is created', async () => {
  const t = await setup([message]);
  await t.split();
  t.tickets.listSubtaskTitles = async () => { throw new Error('offline'); };
  const r = await createSplit(t.deps, t.view().id, [0]);
  assert.ok(!r.ok && /Nothing was created/.test(r.error));
  assert.deepEqual(t.there(), []);
  assert.ok(!(await t.split()).ok, 'nor is a new split started on a guess');
});
test('two clicks create one set', async () => {
  const t = await setup([message]);
  await t.split();
  const [a, b] = await Promise.all([createSplit(t.deps, t.view().id, [0, 1]), createSplit(t.deps, t.view().id, [0, 1])]);
  assert.deepEqual([a.ok, b.ok, t.there().length], [true, false, 2]);
});
test('an edit is what gets created, and one that would confuse a retry is refused', async () => {
  const t = await setup([message]);
  await t.split();
  const id = t.view().id;
  assert.ok(!editPiece(t.deps, id, 0, { title: ' ', text: '' }).ok);
  assert.ok(!editPiece(t.deps, id, 0, { title: 'delete  OLD exports', text: '' }).ok);
  assert.ok(editPiece(t.deps, id, 0, { title: 'Date every\nexport', text: 'Mine.' }).ok);
  await createSplit(t.deps, id, [0]);
  assert.match(t.tickets.subtasks.get('DEMO-5')![0]!.markdown, /^Mine\./);
  assert.deepEqual(t.there(), ['Date every export']);
  assert.ok(!editPiece(t.deps, id, 0, { title: 'Again', text: '' }).ok, 'it is on the ticket now');
});
test('a ticket edited since it was split is said to be, and the person decides', async () => {
  const t = await setup([message]);
  await t.split();
  t.tickets.tickets.get('DEMO-5')!.description = 'Something else now.';
  const p = await previewSplit(t.deps, t.view().id, [0]);
  assert.ok(p.ok && p.changed);
});
test('splitting again starts from the last split and what was decided, and knows what was created', async () => {
  const t = await setup([message, '### The rest\n\nAll of it.']);
  await t.split();
  await createSplit(t.deps, t.view().id, [0]);
  await t.split({ decisions: [{ question: 'How old is old?', choice: '90 days' }], note: 'Fewer.' });
  const p = t.starts[1]!.prompt;
  assert.match(p, /90 days/);
  assert.match(p, /Do not propose them again[\s\S]*- Record when an export was made/);
  assert.match(p, /### Show what was deleted/);
  assert.deepEqual(t.view().content.pieces.map((x) => x.title), ['The rest']);
  assert.deepEqual(t.view().content.decisions, [{ question: 'How old is old?', choice: '90 days' }]);
  assert.doesNotMatch(splitForRun({ ...parseSplit(message)!, pieces: [{ title: 'Gone', text: '', done: { at: 'x' } }] }), /Gone/);
});
test('a split that finished while the app was closed is still filed', async () => {
  const t = await setup([]);
  t.store.insertRun({ id: 'r1', workItemId: t.id, kind: 'decompose', status: 'running', startedAt: '2026-01-01T10:00:00Z' });
  t.svc.settleOrphans(() => t.stream(message));
  assert.equal(t.view().content.pieces.length, 3);
});
