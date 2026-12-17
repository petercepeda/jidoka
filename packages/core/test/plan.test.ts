import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FakeTicketProvider, PLAN_BLOCK, RunService, SqliteStore, buildInbox, buildPrompt, classifyOutcome, closingResult, parsePlan, parseStream, readPlan, serializePlan,
  type AgentResult, type AgentRunner, type AgentStart, type Ticket, type Workspace, type WorkspaceRequest,
} from '../src/index.js';

const body = { why: 'It deletes old exports.', plan: ['Add a cleanup job', 'Delete exports over 90 days old'], decisions: ['Keep starred exports, since the page promises to'] };
const block = (o: unknown) => 'I stopped before writing code.\n```' + PLAN_BLOCK + '\n' + (typeof o === 'string' ? o : JSON.stringify(o)) + '\n```';
const stream = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text });

test('a plan is read from the closing message, and an ordinary message has none', () => {
  assert.deepEqual(parsePlan(block(body)), { why: body.why, steps: body.plan, decisions: body.decisions });
  assert.equal(parsePlan('Done.\n```jidoka-pr\n{"summary":"x"}\n```'), undefined);
  assert.equal(parsePlan(undefined), undefined);
});
test('a plan block that cannot be read, or was cut off, still stops the build and shows what it said', () => {
  for (const bad of [block('1. delete the table'), '```' + PLAN_BLOCK + '\n1. delete the table']) assert.deepEqual(parsePlan(bad)!.steps, ['1. delete the table']);
  assert.equal(parsePlan(block('null'))!.decisions.length, 0);
});
test('a stored plan reads back, and a message stored in the same place is not one', () => {
  const p = parsePlan(block(body))!;
  assert.deepEqual(readPlan(serializePlan(p)), p);
  for (const other of [undefined, '', 'Could not push.', '{"resolution":{}}']) assert.equal(readPlan(other), undefined);
});

const ticketText = { key: 'DEMO-5', title: 'Clean up exports', description: 'Old exports pile up.' };
const prompt = (extra = {}) => buildPrompt({ kind: 'implement', ticket: ticketText, baseBranch: 'main', branch: 'b', mode: 'auto', planState: 'none', ...extra });
test('a build is told to just start: ordinary doubt is settled and recorded, and only a costly guess stops it', () => {
  const p = prompt();
  assert.match(p, /Build this now, without asking anyone/);
  assert.match(p, /is not a reason to stop/);
  assert.match(p, /nothing in the ticket or the code settles it, and a wrong guess would be costly/);
  assert.match(p, /If the ticket plainly asks for one of these, that is the approval/);
  assert.match(p, /first each open question you settled yourself/);
  assert.doesNotMatch(p, /jidoka-questions/, 'a second way to ask would be used');
});
test('an approved plan is handed over word for word, with the person\'s own words over it, and is not asked about again', () => {
  const p = prompt({ planState: 'approved', plan: { ...parsePlan(block(body))!, note: 'Use 30 days, not 90.' } });
  assert.match(p, /do not stop for approval again/);
  for (const s of [...body.plan, ...body.decisions, 'Use 30 days, not 90.']) assert.ok(p.includes(s), s);
  assert.doesNotMatch(p, /Stop for approval only when/);
  assert.match(p, /Read the ticket and implement it/);
});

const ticket: Ticket = { ...ticketText, type: 'story', components: [], labels: [], links: [], fetched: [], url: 'https://example.atlassian.net/browse/DEMO-5' };
async function setup(messages: string[]) {
  const store = SqliteStore.open(':memory:');
  const starts: AgentStart[] = [], prepared: WorkspaceRequest[] = [], discarded: string[] = [];
  let published = 0, fetchFails = false;
  const runner: AgentRunner = { start: (s) => {
    starts.push(s);
    const events = parseStream(stream(messages[starts.length - 1]!));
    const r: AgentResult = { outcome: classifyOutcome({ exitCode: 0, events }), exitCode: 0, signalled: false, events, finalMessage: closingResult(events)!.text };
    return { done: Promise.resolve(r), stop: () => {} };
  } };
  const workspace: Workspace = {
    prepare: async (r) => { prepared.push(r); return fetchFails ? { ok: false, error: 'Could not fetch.' } : { ok: true, cwd: '/w', notes: [], baseBranch: 'main' }; },
    publish: async () => { published++; return { ok: true, commits: 1, notes: [] }; },
    discard: async (r) => { discarded.push(r.branch); return true; },
  };
  const absent = async () => ({ kind: 'absent' as const });
  const svc = new RunService({ store, runner, workspace, allowedModes: ['bypassPermissions'], streamPath: (id) => `/s/${id}.jsonl`, tickets: new FakeTicketProvider([ticket]), forge: {
    getPullRequest: absent, changedFiles: absent, readFileAtBase: absent, unresolvedThreads: absent, findPullRequestByBranch: absent,
    openPullRequest: async (repo) => ({ ok: true as const, ref: { repo, number: 9, url: `https://github.com/${repo}/pull/9` } }),
  } });
  const imp = await svc.importTicket({ provider: 'jira', key: 'DEMO-5' });
  assert.ok(imp.ok);
  const id = imp.workItemId;
  const go = async (p: ReturnType<RunService['startBuild']>) => { const r = await p; if (r.ok) await r.done; return r; };
  const row = () => buildInbox({ workItems: store.listWorkItems(), runs: store.listRuns(), drafts: [] })[0]!;
  return { store, svc, id, starts, prepared, discarded, go, row, published: () => published, failFetch: (v: boolean) => { fetchFails = v; } };
}

test('a build that stops for approval publishes nothing, clears its empty branch, and waits for the person', async () => {
  const t = await setup([block(body)]);
  await t.go(t.svc.startBuild(t.id, { repo: 'acme/widgets' }));
  assert.equal(t.published(), 0);
  assert.deepEqual(t.discarded, ['jidoka/DEMO-5-clean-up-exports']);
  assert.equal(t.store.listRuns()[0]!.status, 'blocked');
  assert.equal(t.row().attention, 'needs_decision');
  assert.match(t.row().reason, /Plan is waiting/);
  const again = await t.svc.startBuild(t.id, { repo: 'acme/widgets' });
  assert.ok(!again.ok && /waiting for your approval/.test(again.error), 'a plan nobody read is never built');
});
test('approving builds the plan in the same repository and opens the pull request', async () => {
  const t = await setup([block(body), 'Built.']);
  await t.go(t.svc.startBuild(t.id, { repo: 'acme/widgets' }));
  const r = await t.go(t.svc.approvePlan(t.id, '  Use 30 days. '));
  assert.ok(r.ok);
  assert.equal(t.prepared[1]!.repo, 'acme/widgets');
  assert.match(t.starts[1]!.prompt, /Use 30 days\./);
  assert.equal(t.store.getRun(r.runId)!.prUrl, 'https://github.com/acme/widgets/pull/9');
  assert.ok(!(await t.svc.approvePlan(t.id)).ok, 'there is nothing left to approve');
});
test('an approval is kept when its build could not start, so the plan is not asked about twice', async () => {
  const t = await setup([block(body), 'Built.']);
  await t.go(t.svc.startBuild(t.id, { repo: 'acme/widgets' }));
  t.failFetch(true);
  assert.ok(!(await t.svc.approvePlan(t.id)).ok);
  assert.match(t.row().reason, /approved the plan, but the build has not started/);
  t.failFetch(false);
  await t.go(t.svc.startBuild(t.id, { repo: 'acme/widgets' }));
  assert.match(t.starts[1]!.prompt, /<approved-plan>/);
});
test('dismissing a plan stops it asking for attention, and the next build starts from the ticket alone', async () => {
  const t = await setup([block(body), 'Built.']);
  await t.go(t.svc.startBuild(t.id, { repo: 'acme/widgets' }));
  t.svc.dismissPlan(t.id);
  assert.equal(t.row().attention, 'idle');
  await t.go(t.svc.startBuild(t.id, { repo: 'acme/widgets' }));
  assert.doesNotMatch(t.starts[1]!.prompt, /<approved-plan>/);
});
test('a plan written while the app was closed is still found at startup (A4)', async () => {
  const t = await setup([]);
  t.store.insertRun({ id: 'r1', workItemId: t.id, kind: 'implement', status: 'running', startedAt: '2026-01-01T00:00:00Z', repo: 'acme/widgets' });
  t.svc.settleOrphans(() => stream(block(body)));
  assert.equal(t.store.getRun('r1')!.status, 'blocked');
  assert.equal(t.store.getWorkItem(t.id)!.planState, 'awaiting_approval');
});
