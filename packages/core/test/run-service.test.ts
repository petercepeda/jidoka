import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RunService, SqliteStore, parsePullRequestRef, classifyOutcome, closingResult, deserializeReview, parseStream, prKey,
  type AgentResult, type AgentRunner, type AgentStart, type Forge, type Lookup, type PullRequest, type Workspace, type PermissionMode,
} from '../src/index.js';

const ref = { repo: 'acme/widgets', number: 9, url: 'https://github.com/acme/widgets/pull/9' };
const pr: PullRequest = { ...ref, title: 'Add export', body: '', headBranch: 'feat', baseBranch: 'main', headSha: 'abc', state: 'open', draft: false, mergeable: 'mergeable', reviewDecision: null };
const final = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'notes\n```jidoka-review\n' + JSON.stringify({ summary: 'ok', comments: [{ path: 'a.ts', line: 1, body: 'Nit: x.' }] }) + '\n```', total_cost_usd: 0.4, num_turns: 5 });
const fakeResult = (lines: string[], code = 0): AgentResult => { const events = parseStream(lines.join('\n')); return { outcome: classifyOutcome({ exitCode: code, signalled: false, events }), exitCode: code, signalled: false, events, finalMessage: closingResult(events)?.text, effectiveCwd: '/work/x' }; };

function setup(o: { diff?: Lookup<string>; result?: AgentResult; pr?: Lookup<PullRequest>; files?: Lookup<{ path: string; additions: number; deletions: number }[]>; ws?: Awaited<ReturnType<Workspace['prepare']>>; modes?: PermissionMode[] } = {}) {
  const store = SqliteStore.open(':memory:');
  const starts: AgentStart[] = [];
  let release!: (r: AgentResult) => void;
  const gate = new Promise<AgentResult>((r) => (release = r));
  const runner: AgentRunner = { start: (s) => { starts.push(s); return { done: o.result ? Promise.resolve(o.result) : gate, stop: () => release({ ...fakeResult([]), signalled: true, outcome: { status: 'stopped', reason: 'signalled', resumable: true } }) }; } };
  const forge: Pick<Forge, 'getPullRequest' | 'changedFiles' | 'readFileAtBase' | 'openPullRequest' | 'findPullRequestByBranch' | 'unresolvedThreads'> = {
    getPullRequest: async () => o.pr ?? { kind: 'found', value: pr },
    changedFiles: async () => o.files ?? { kind: 'found', value: [{ path: 'a.ts', additions: 5, deletions: 1 }] },
    readFileAtBase: async () => ({ kind: 'absent' }),
    openPullRequest: async () => ({ ok: false, error: 'not used by reviews' }),
    findPullRequestByBranch: async () => ({ kind: 'absent' }),
    unresolvedThreads: async () => ({ kind: 'absent' }),
    ...(o.diff ? { pullRequestDiff: async () => o.diff! } : {}),
  };
  const workspace: Workspace = { prepare: async () => o.ws ?? { ok: true, cwd: '/work/x', notes: [] } };
  const changes: number[] = [];
  const svc = new RunService({ store, runner, workspace, forge, allowedModes: o.modes ?? ['bypassPermissions', 'default'], streamPath: (id) => `/s/${id}.jsonl`, onChange: () => changes.push(1) });
  return { store, svc, starts, release, changes };
}

test('a review run: work item created, run recorded as running, then settled and filed as a draft', async () => {
  const t = setup({ result: fakeResult([final]) });
  const r = await t.svc.startReview(ref);
  assert.ok(r.ok);
  await r.done;
  const run = t.store.getRun(r.runId)!;
  assert.equal(run.status, 'complete');
  assert.equal(run.usage?.costUsd, 0.4);
  const wi = t.store.findWorkItemByTicket('github', prKey(ref))!;
  assert.equal(wi.title, 'Add export');
  const [draft] = t.store.draftsForWorkItem(wi.id);
  assert.equal(draft!.kind, 'review');
  assert.equal(draft!.status, 'draft');
  const content = deserializeReview(draft!.body)!;
  assert.equal(content.prRef?.number, 9);
  assert.equal(content.comments.length, 1);
  assert.ok(content.risk?.facts, 'counted risk facts are filed with the draft');
  assert.ok(t.changes.length >= 2, 'UI told twice: started and finished');
});
test('the run is told the counted facts and is read-only by kind', async () => {
  const t = setup({ result: fakeResult([final]) });
  const r = await t.svc.startReview(ref);
  assert.ok(r.ok);
  await r.done;
  assert.match(t.starts[0]!.prompt, /Counted by software/);
  assert.equal(t.starts[0]!.kind, 'review');
  assert.equal(t.starts[0]!.cwd, '/work/x');
});
test('a second review of the same pull request is refused while one runs, then allowed', async () => {
  const t = setup();
  const first = await t.svc.startReview(ref);
  assert.ok(first.ok);
  const second = await t.svc.startReview(ref);
  assert.ok(!second.ok && /already running/.test(second.error));
  t.release(fakeResult([final]));
  await first.done;
  assert.ok((await t.svc.startReview(ref)).ok);
});
test('the run is handed every changed file, and a newer review replaces the open draft', async () => {
  const t = setup({ result: fakeResult([final]) });
  const a = await t.svc.startReview(ref); assert.ok(a.ok); await a.done;
  assert.match(t.starts[0]!.prompt, /- a\.ts/);
  const b = await t.svc.startReview(ref); assert.ok(b.ok); await b.done;
  const wi = t.store.findWorkItemByTicket('github', prKey(ref))!;
  assert.deepEqual(t.store.draftsForWorkItem(wi.id).map((d) => d.status).sort(), ['discarded', 'draft']);
});
test('the same pull request reuses its work item', async () => {
  const t = setup({ result: fakeResult([final]) });
  const a = await t.svc.startReview(ref); assert.ok(a.ok); await a.done;
  const b = await t.svc.startReview(ref); assert.ok(b.ok); await b.done;
  assert.equal(t.store.listWorkItems().length, 1);
  assert.equal(t.store.runsForWorkItem(a.ok ? a.workItemId : '').length, 2);
});
test('failures before the run starts leave nothing behind and free the guard', async () => {
  for (const o of [{ pr: { kind: 'absent' } as const }, { pr: { kind: 'unavailable', error: 'offline' } as const }, { files: { kind: 'unavailable' } as const }, { ws: { ok: false, error: 'no clone' } as const }, { modes: [] as PermissionMode[] }]) {
    const t = setup(o);
    const r = await t.svc.startReview(ref);
    assert.ok(!r.ok);
    assert.equal(t.store.listWorkItems().length, 0, 'no work item for a run that never started');
    assert.equal(t.starts.length, 0);
  }
  assert.match(((await setup({ pr: { kind: 'unavailable', error: 'offline' } }).svc.startReview(ref)) as { error: string }).error, /offline/);
});
test('a run that fails or is stopped is recorded as such and files no draft', async () => {
  const bad = setup({ result: fakeResult([JSON.stringify({ type: 'result', subtype: 'success', is_error: true, api_error_status: 404, result: 'no model' })], 1) });
  const r = await bad.svc.startReview(ref); assert.ok(r.ok); await r.done;
  assert.equal(bad.store.getRun(r.runId)!.status, 'failed');
  assert.equal(bad.store.draftsForWorkItem(r.workItemId).length, 0);
  const stopped = setup();
  const s = await stopped.svc.startReview(ref); assert.ok(s.ok);
  assert.ok(stopped.svc.stop(s.runId));
  await s.done;
  assert.equal(stopped.store.getRun(s.runId)!.status, 'stopped');
});
test('a run that finishes with nothing to say is complete and files no draft (F1)', async () => {
  const t = setup({ result: fakeResult([JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '' })]) });
  const r = await t.svc.startReview(ref); assert.ok(r.ok); await r.done;
  assert.equal(t.store.getRun(r.runId)!.status, 'complete');
  assert.equal(t.store.draftsForWorkItem(r.workItemId).length, 0);
});
test('startup settles orphans: a finished stream completes the run, no evidence means it crashed (A4)', () => {
  const t = setup();
  const mk = (id: string) => { t.store.createWorkItem({ id: 'w' + id, title: id, createdAt: '2026-01-01T00:00:00Z' }); t.store.insertRun({ id, workItemId: 'w' + id, kind: 'review', status: 'running', startedAt: '2026-01-01T00:00:00Z' }); };
  mk('done'); mk('lost');
  const n = t.svc.settleOrphans((p) => (p.includes('done') ? final : undefined));
  assert.equal(n, 2);
  assert.equal(t.store.getRun('done')!.status, 'complete');
  assert.equal(t.store.getRun('lost')!.status, 'failed');
  assert.equal(t.store.getRun('lost')!.reason, 'crashed');
});

test('parsePullRequestRef reads a URL or owner/repo#number, and nothing else', () => {
  assert.deepEqual(parsePullRequestRef('https://github.com/acme/widgets/pull/412'), { repo: 'acme/widgets', number: 412, url: 'https://github.com/acme/widgets/pull/412' });
  assert.deepEqual(parsePullRequestRef(' https://github.com/acme/widgets/pull/412/files?x=1 ')?.number, 412);
  assert.deepEqual(parsePullRequestRef('acme/widgets#7'), { repo: 'acme/widgets', number: 7, url: 'https://github.com/acme/widgets/pull/7' });
  for (const bad of ['', '412', 'https://example.com/acme/widgets/pull/4', 'acme#7', 'https://github.com/acme/widgets/issues/4']) assert.equal(parsePullRequestRef(bad), undefined, bad);
});

test('a review comment on a line the diff does not show is filed left out and marked, so GitHub never refuses the review', async () => {
  const diff = ['diff --git a/a.ts b/a.ts', '--- a/a.ts', '+++ b/a.ts', '@@ -1 +1,2 @@', ' x', '+y', ''].join('\n');
  const msg = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: '```jidoka-review\n' + JSON.stringify({ summary: 'ok', comments: [{ path: 'a.ts', line: 2, body: 'Nit: in.' }, { path: 'a.ts', line: 498, body: 'Nit: out.' }] }) + '\n```', total_cost_usd: 0.1, num_turns: 2 });
  const t = setup({ result: fakeResult([msg]), diff: { kind: 'found', value: diff } });
  const r = await t.svc.startReview(ref);
  assert.ok(r.ok);
  await r.done;
  const wi = t.store.findWorkItemByTicket('github', prKey(ref))!;
  const c = deserializeReview(t.store.draftsForWorkItem(wi.id)[0]!.body)!;
  assert.deepEqual(c.comments.map((x) => [x.line, x.included, !!x.offDiff]), [[2, true, false], [498, false, true]]);
});
test('when the diff cannot be read nothing is flagged', async () => {
  const t = setup({ result: fakeResult([final]), diff: { kind: 'unavailable', error: 'too large' } });
  const r = await t.svc.startReview(ref);
  assert.ok(r.ok);
  await r.done;
  const wi = t.store.findWorkItemByTicket('github', prKey(ref))!;
  assert.equal(deserializeReview(t.store.draftsForWorkItem(wi.id)[0]!.body)!.comments[0]!.included, true);
});
