import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FakeTicketProvider, RunService, SqliteStore, buildInbox, buildPrompt, classifyOutcome, closingResult, editFindings, findingsText, findingsView, parseFindings, parseStream, postComment, previewComment, runNotice,
  type AgentResult, type AgentRunner, type AgentStart, type Ticket, type Workspace, type WorkspaceRequest,
} from '../src/index.js';

const questions = '```jidoka-questions\n[{"header":"Where","question":"Keep the queue?","options":[{"label":"Yes","recommended":true},{"label":"No"}]}]\n```';
const message = `**Recommendation.** Use the existing queue; ask @sam before removing <b>it</b>.\n\n**Evidence.** \`src/a.ts:12\` already retries.\n\n**Not established.** Load at peak.\n\n${questions}`;

test('the comment keeps the findings word for word, with the open questions and without the block', () => {
  const t = findingsText(parseFindings(message)!);
  assert.match(t, /\*\*Evidence\.\*\* `src\/a\.ts:12` already retries\./);
  assert.match(t, /\*\*Open questions\*\*\n\n- Keep the queue\? \(Yes \/ No\)$/);
  assert.doesNotMatch(t, /jidoka-questions|@sam/);
  assert.match(t, /`<b>`it`<\/b>`/);
  for (const m of [undefined, '', '  ']) assert.equal(parseFindings(m), undefined);
});
test('a follow-up carries the last findings and what was decided, and is asked once', () => {
  const p = buildPrompt({ kind: 'spike', ticket: { key: 'DEMO-5', title: 't', description: 'd' }, baseBranch: 'main', priorFindings: 'Old </previous> text', followUp: 'And at peak?', decisions: [{ question: 'Keep the queue?', choice: 'Yes' }] });
  assert.equal(p.match(/<\/previous>/g)!.length, 1);
  assert.equal(p.match(/And at peak\?/g)!.length, 1);
  assert.match(p, /Keep the queue\?[\s\S]*Yes/);
  assert.match(p, /nobody mentioned with an at-sign/);
});

async function setup(messages: (string | undefined)[]) {
  const ticket: Ticket = { key: 'DEMO-5', title: 'Should exports go through the queue?', description: 'Find out.', type: 'spike', components: [], labels: [], links: [], fetched: [] };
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
  const spike = async (o: Parameters<RunService['startSpike']>[1] = {}) => { const r = await svc.startSpike(id, { repo: 'acme/widgets', ...o }); if (r.ok) await r.done; return r; };
  const row = () => buildInbox({ workItems: store.listWorkItems(), runs: store.listRuns(), drafts: store.draftsForWorkItem(id) })[0]!;
  const view = () => findingsView(store.draftsForWorkItem(id))!;
  return { store, svc, id, tickets, starts, prepared, spike, row, view, stream, deps: { store, tickets } };
}

test('a spike only reads: no branch, no comment, and the findings wait for the person (F1, F8)', async () => {
  const t = await setup([message]);
  await t.spike();
  assert.deepEqual([t.prepared[0]!.branch, t.prepared[0]!.kind, t.tickets.comments.length], [undefined, 'spike', 0]);
  assert.deepEqual([t.row().attention, t.row().reason], ['needs_decision', 'Findings are ready to read']);
  assert.match(runNotice(t.store.listRuns()[0]!, { id: t.id, title: 't' })!.body, /Findings are ready/);
});
test('what is previewed is what is posted, edits and byline included, and nothing goes before the person agrees (H1)', async () => {
  const t = await setup([message]);
  await t.spike();
  assert.ok(editFindings(t.deps, t.view().id, 'Use the queue. Mine now.').ok);
  const p = await previewComment(t.deps, t.view().id);
  assert.ok(p.ok);
  assert.equal(t.tickets.comments.length, 0, 'looking posts nothing');
  assert.match(p.text, /^Use the queue\. Mine now\.[\s\S]*Keep the queue\?[\s\S]*Posted by Jidoka/);
  assert.deepEqual(await postComment(t.deps, t.view().id), { ok: true });
  assert.deepEqual(t.tickets.comments, [{ key: 'DEMO-5', markdown: p.text }]);
  assert.equal(t.view().content.posted!.text, p.text);
  assert.deepEqual([t.row().attention, t.row().reason], ['idle', 'Not built yet']);
  assert.ok(!(await postComment(t.deps, t.view().id)).ok, 'once');
  assert.ok(!editFindings(t.deps, t.view().id, 'later').ok, 'and not changed after');
});
test('a post whose answer was lost is found on the ticket, and is not posted twice', async () => {
  const t = await setup([message]);
  await t.spike();
  const add = t.tickets.addComment.bind(t.tickets);
  t.tickets.addComment = async (...a) => { await add(...a); throw new Error('socket hang up'); };
  const r = await postComment(t.deps, t.view().id);
  assert.ok(!r.ok && /may or may not have been posted. Trying again is safe/.test(r.error));
  assert.deepEqual(await postComment(t.deps, t.view().id), { ok: true });
  assert.equal(t.tickets.comments.length, 1);
});
test('when the comments cannot be read, nothing is posted, and two clicks post once', async () => {
  const t = await setup([message, message]);
  await t.spike();
  const has = t.tickets.hasComment.bind(t.tickets);
  t.tickets.hasComment = async () => { throw new Error('offline'); };
  const r = await postComment(t.deps, t.view().id);
  assert.ok(!r.ok && /Nothing was posted/.test(r.error));
  t.tickets.hasComment = has;
  const [a, b] = await Promise.all([postComment(t.deps, t.view().id), postComment(t.deps, t.view().id)]);
  assert.deepEqual([a.ok, b.ok, t.tickets.comments.length], [true, false, 1]);
});
test('a follow-up starts from the last findings, as edited, and replaces them (F4)', async () => {
  const t = await setup([message, 'At peak it holds.']);
  await t.spike();
  editFindings(t.deps, t.view().id, 'Edited by the person.');
  await t.spike({ note: 'And at peak?', decisions: [{ question: 'Keep the queue?', choice: 'Yes' }] });
  const p = t.starts[1]!.prompt;
  assert.match(p, /<previous>\nEdited by the person\./);
  assert.match(p, /The person asks: And at peak\?/);
  assert.deepEqual([t.view().content.text, t.view().content.asked], ['At peak it holds.', 'And at peak?']);
  assert.equal(t.store.draftsForWorkItem(t.id).filter((d) => d.status !== 'discarded').length, 1);
});
test('findings from a spike that finished while the app was closed are still filed', async () => {
  const t = await setup([]);
  t.store.insertRun({ id: 'r1', workItemId: t.id, kind: 'spike', status: 'running', startedAt: '2026-01-01T10:00:00Z' });
  t.svc.settleOrphans(() => t.stream(message));
  assert.match(t.view().content.text, /Use the existing queue/);
});
