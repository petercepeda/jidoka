import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RunService, SqliteStore, buildPrompt, classifyOutcome, closingResult, parseResolution, parseStream, readResolution, serializeResolution,
  type AgentResult, type AgentRunner, type AgentStart, type Forge, type PublishResult, type PullRequest, type Workspace, type WorkspaceRequest, type WorkspaceResult,
} from '../src/index.js';

const ref = { repo: 'acme/widgets', number: 9, url: 'https://github.com/acme/widgets/pull/9' };
const pr: PullRequest = { ...ref, title: 'Add export', body: '', headBranch: 'feat', baseBranch: 'main', headSha: 'abc', state: 'open', draft: false, mergeable: 'conflicting', reviewDecision: null };
const finalOf = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.5, num_turns: 6 });
const resultOf = (text: string): AgentResult => { const events = parseStream(finalOf(text)); return { outcome: classifyOutcome({ exitCode: 0, signalled: false, events }), exitCode: 0, signalled: false, events, finalMessage: closingResult(events)?.text, effectiveCwd: '/work/a' }; };
const account = (o: unknown) => 'Resolved.\n```jidoka-resolution\n' + JSON.stringify(o) + '\n```';

function setup(o: { merge?: WorkspaceResult; publish?: PublishResult; mergeable?: PullRequest['mergeable']; state?: PullRequest['state']; text?: string } = {}) {
  const store = SqliteStore.open(':memory:');
  const starts: AgentStart[] = [];
  const prepared: WorkspaceRequest[] = [];
  const published: Parameters<NonNullable<Workspace['publish']>>[0][] = [];
  const runner: AgentRunner = { start: (s) => { starts.push(s); return { done: Promise.resolve(resultOf(o.text ?? account({ files: [{ path: 'a.ts', how: 'kept_both', note: 'Both edits kept.' }], unsure: [], checks: 'npm test passed' }))), stop: () => {} }; } };
  const workspace: Workspace = {
    prepare: async (req) => { prepared.push(req); return o.merge ?? { ok: true, cwd: '/work/a', notes: [], branch: 'feat', merge: { state: 'conflicts', conflicts: ['a.ts', 'b.ts'] } }; },
    publish: async (req) => { published.push(req); return o.publish ?? { ok: true, commits: 1, notes: [], base: 'feat' }; },
  };
  const forge: Pick<Forge, 'getPullRequest' | 'changedFiles' | 'readFileAtBase' | 'openPullRequest' | 'findPullRequestByBranch' | 'unresolvedThreads'> = {
    getPullRequest: async () => ({ kind: 'found', value: { ...pr, mergeable: o.mergeable ?? 'conflicting', state: o.state ?? 'open' } }),
    changedFiles: async () => ({ kind: 'absent' }), readFileAtBase: async () => ({ kind: 'absent' }),
    openPullRequest: async () => ({ ok: false, error: 'unused' }), findPullRequestByBranch: async () => ({ kind: 'absent' }), unresolvedThreads: async () => ({ kind: 'absent' }),
  };
  const svc = new RunService({ store, runner, workspace, forge, allowedModes: ['bypassPermissions'], streamPath: (id) => `/s/${id}.jsonl` });
  store.createWorkItem({ id: 'wi1', title: 'Add export', ticket: { provider: 'github', key: 'acme/widgets#9', url: ref.url }, createdAt: '2026-01-01T00:00:00Z' });
  return { store, svc, starts, prepared, published };
}

test('resolving conflicts merges the latest base into the pull request branch, has the agent resolve it, pushes, and keeps the account on the run', async () => {
  const t = setup();
  const r = await t.svc.startResolveConflicts('wi1'); assert.ok(r.ok); await r.done;
  assert.deepEqual(t.prepared[0], { runId: r.runId, kind: 'resolve_conflicts', repo: 'acme/widgets', continueBranch: 'feat', mergeBase: 'main' });
  assert.equal(t.starts[0]!.kind, 'resolve_conflicts');
  assert.match(t.starts[0]!.prompt, /a\.ts, b\.ts/);
  assert.deepEqual(t.published[0]!.verifyResolved, ['a.ts', 'b.ts']);
  const run = t.store.getRun(r.runId)!;
  assert.equal(run.status, 'complete');
  const res = readResolution(run.findings)!;
  assert.deepEqual(res.conflicted, ['a.ts', 'b.ts']);
  assert.equal(res.files[0]!.how, 'kept_both');
  assert.match(res.files[1]!.note, /did not say how/, 'a file the agent skipped is still listed');
});
test('a merge git completes by itself needs no agent, and is still pushed', async () => {
  const t = setup({ merge: { ok: true, cwd: '/work/a', notes: [], branch: 'feat', merge: { state: 'clean' } } });
  const r = await t.svc.startResolveConflicts('wi1'); assert.ok(r.ok); await r.done;
  assert.equal(t.starts.length, 0);
  assert.equal(t.published.length, 1);
  assert.equal(readResolution(t.store.getRun(r.runId)!.findings)!.clean, true);
});
test('nothing is pushed when the agent ended without a merge commit, and the push failing is reported', async () => {
  const none = setup({ publish: { ok: true, commits: 0, notes: [], base: 'feat' } });
  const a = await none.svc.startResolveConflicts('wi1'); assert.ok(a.ok); await a.done;
  assert.match(none.store.getRun(a.runId)!.findings!, /without a merge commit/);
  assert.equal(readResolution(none.store.getRun(a.runId)!.findings), undefined);
  const bad = setup({ publish: { ok: false, error: 'Conflict markers are still in a.ts, so nothing was pushed.' } });
  const b = await bad.svc.startResolveConflicts('wi1'); assert.ok(b.ok); await b.done;
  assert.equal(bad.store.getRun(b.runId)!.findings, 'Conflict markers are still in a.ts, so nothing was pushed.');
});
test('refused when there is nothing to resolve, the pull request is closed, the base cannot be fetched, or a run is already going', async () => {
  const fine = await setup({ mergeable: 'mergeable' }).svc.startResolveConflicts('wi1');
  assert.ok(!fine.ok && /no conflicts/.test(fine.error));
  const closed = await setup({ state: 'merged' }).svc.startResolveConflicts('wi1');
  assert.ok(!closed.ok && /merged/.test(closed.error));
  const stale = await setup({ merge: { ok: false, error: 'Could not fetch the latest main from GitHub, so nothing was started.' } }).svc.startResolveConflicts('wi1');
  assert.ok(!stale.ok && /nothing was started/.test(stale.error));
  const same = await setup({ merge: { ok: true, cwd: '/w', notes: [], merge: { state: 'up_to_date' } } }).svc.startResolveConflicts('wi1');
  assert.ok(!same.ok && /nothing to merge/.test(same.error));
  const t = setup();
  t.store.insertRun({ id: 'x', workItemId: 'wi1', kind: 'review', status: 'running', startedAt: '2026-01-01T00:00:00Z' });
  const busy = await t.svc.startResolveConflicts('wi1');
  assert.ok(!busy.ok && /Another run/.test(busy.error));
});
test('the prompt forbids pushing, rebasing and discarding work, and asks for an account per file', () => {
  const p = buildPrompt({ kind: 'resolve_conflicts', prUrl: ref.url, branch: 'feat', baseBranch: 'main', files: ['a.ts'] });
  assert.match(p, /a\.ts/);
  assert.match(p, /Do not push, rebase, reset, force/);
  assert.match(p, /git merge --abort/);
  assert.match(p, /Never delete a test/);
  assert.match(p, /never write HEAD/);
  assert.match(p, /jidoka-resolution/);
});
test('the account is matched to the files git named: unknown hows are not trusted, extras are ignored, a missing block is said so', () => {
  const r = parseResolution(account({ files: [{ path: 'a.ts', how: 'deleted_it', note: 'x' }, { path: 'zzz.ts', how: 'kept_both', note: 'not conflicted' }], unsure: ['check b'], checks: 'ok' }), ['a.ts']);
  assert.deepEqual(r.files.map((f) => [f.path, f.how]), [['a.ts', 'rewrote']]);
  assert.deepEqual(r.unsure, ['check b']);
  const none = parseResolution('no block', ['a.ts']);
  assert.match(none.unsure[0]!, /no account/);
  assert.equal(none.checks, 'Not reported.');
  assert.deepEqual(readResolution(serializeResolution(r)), r);
  assert.equal(readResolution('The run failed'), undefined);
});
