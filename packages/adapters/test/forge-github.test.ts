import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GitHubForge, type Exec } from '../src/index.js';

const ref = { repo: 'acme/widgets', number: 7, url: 'u' };
const ok = (v: unknown) => ({ code: 0, stdout: typeof v === 'string' ? v : JSON.stringify(v), stderr: '' });
const fail = (stderr: string) => ({ code: 1, stdout: '', stderr });
const script = (fn: (args: string[], input?: string) => ReturnType<typeof ok>): { exec: Exec; calls: { args: string[]; input?: string }[] } => {
  const calls: { args: string[]; input?: string }[] = [];
  return { calls, exec: async (args, o) => { calls.push({ args, ...(o?.input !== undefined ? { input: o.input } : {}) }); return fn(args, o?.input); } };
};
const rawPr = { number: 7, url: 'u', title: 't', body: null, headRefName: 'feat', baseRefName: 'main', headRefOid: 'abc', state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', reviewDecision: '' };

test('getPullRequest maps fields; not-found is absent, other failures are unavailable (E2)', async () => {
  assert.deepEqual((await new GitHubForge(script(() => ok(rawPr)).exec).getPullRequest(ref)), { kind: 'found', value: { repo: 'acme/widgets', number: 7, url: 'u', title: 't', body: '', headBranch: 'feat', baseBranch: 'main', headSha: 'abc', state: 'open', draft: false, mergeable: 'mergeable', reviewDecision: null } });
  assert.equal((await new GitHubForge(script(() => fail('Could not resolve to a PullRequest with the number of 7')).exec).getPullRequest(ref)).kind, 'absent');
  assert.equal((await new GitHubForge(script(() => fail('network down')).exec).getPullRequest(ref)).kind, 'unavailable');
});
test('findPullRequestByBranch prefers an open pull request over an older closed one', async () => {
  const r = await new GitHubForge(script(() => ok([{ ...rawPr, number: 1, state: 'CLOSED' }, { ...rawPr, number: 2 }])).exec).findPullRequestByBranch('acme/widgets', 'feat');
  assert.equal(r.kind === 'found' && r.value.number, 2);
  assert.equal((await new GitHubForge(script(() => ok([])).exec).findPullRequestByBranch('a/b', 'x')).kind, 'absent');
});
test('checks: failing, pending and passing are told apart; status contexts count', async () => {
  const mk = (rollup: unknown[]) => new GitHubForge(script(() => ok({ statusCheckRollup: rollup })).exec).checks(ref);
  assert.deepEqual(await mk([{ __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }, { __typename: 'StatusContext', context: 'ci/x', state: 'ERROR' }]), { kind: 'found', value: { state: 'failing', failing: ['lint', 'ci/x'] } });
  assert.deepEqual(await mk([{ __typename: 'CheckRun', name: 'a', status: 'IN_PROGRESS' }]), { kind: 'found', value: { state: 'pending', failing: [] } });
  assert.deepEqual(await mk([{ __typename: 'CheckRun', name: 'a', status: 'COMPLETED', conclusion: 'SUCCESS' }]), { kind: 'found', value: { state: 'passing', failing: [] } });
});
test('readFileAtBase reads the BASE branch ref and encodes the path (E2)', async () => {
  const s = script((a) => (a[0] === 'pr' ? ok(rawPr) : ok('payments/\n')));
  const r = await new GitHubForge(s.exec).readFileAtBase(ref, '.jidoka/sensitive paths');
  assert.deepEqual(r, { kind: 'found', value: 'payments/\n' });
  const api = s.calls.find((c) => c.args[0] === 'api')!.args.join(' ');
  assert.match(api, /contents\/\.jidoka\/sensitive%20paths\?ref=main/);
  assert.doesNotMatch(api, /abc|feat/);
});
test('readFileAtBase: 404 is absent, other failure is unavailable', async () => {
  const mk = (stderr: string) => new GitHubForge(script((a) => (a[0] === 'pr' ? ok(rawPr) : fail(stderr))).exec).readFileAtBase(ref, 'x');
  assert.equal((await mk('gh: Not Found (HTTP 404)')).kind, 'absent');
  assert.equal((await mk('gh: timeout')).kind, 'unavailable');
});
const threadsPage = (ids: string[], next: string | null) => ok({ data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: !!next, endCursor: next }, nodes: ids.map((id) => ({ id, isResolved: id === 'T2', path: 'a.ts', first: { nodes: [{ author: { login: 'rev' } }] }, last: { nodes: [{ createdAt: '2026-01-01T00:00:00Z', author: { login: 'me' } }] } })) } } } } });
test('reviewThreads pages through every thread and keeps resolved state (C2)', async () => {
  let n = 0;
  const r = await new GitHubForge(script(() => (n++ === 0 ? threadsPage(['T1', 'T2'], 'c1') : threadsPage(['T3'], null))).exec).reviewThreads(ref);
  assert.ok(r.kind === 'found');
  assert.deepEqual(r.value.map((t) => [t.id, t.resolved]), [['T1', false], ['T2', true], ['T3', false]]);
  assert.equal(r.value[0]?.firstCommentAuthor, 'rev');
});
test('reviewThreads: a failed page is unavailable, never a shorter list', async () => {
  let n = 0;
  const r = await new GitHubForge(script(() => (n++ === 0 ? threadsPage(['T1'], 'c1') : fail('boom'))).exec).reviewThreads(ref);
  assert.equal(r.kind, 'unavailable');
});
test('annotations: one failed read is unavailable, not "no annotations" (C2)', async () => {
  const mk = (annFails: boolean) => new GitHubForge(script((a) => {
    if (a[0] === 'pr') return ok(rawPr);
    if (a[1]?.includes('check-runs?')) return ok({ check_runs: [{ id: 9, name: 'lint', output: { annotations_count: 2 } }] });
    return annFails ? fail('rate limited') : ok([{ path: 'a.ts', start_line: 3, annotation_level: 'failure', message: 'bad' }, { path: 'b.ts', start_line: 1, annotation_level: 'notice', message: 'fyi' }]);
  }).exec).annotations(ref);
  assert.equal((await mk(true)).kind, 'unavailable');
  const good = await mk(false);
  assert.ok(good.kind === 'found');
  assert.deepEqual(good.value, [{ check: 'lint', path: 'a.ts', line: 3, level: 'failure', title: 'bad' }]);
});
const graph = (data: unknown) => ok({ data });
test('createPendingReview creates a PENDING review and never submits (D2)', async () => {
  const s = script((_a, input) => (input!.includes('mutation') ? graph({ addPullRequestReview: { pullRequestReview: { id: 'R', state: 'PENDING' } } }) : graph({ repository: { pullRequest: { id: 'PR1', reviews: { nodes: [] } } } })));
  const r = await new GitHubForge(s.exec).createPendingReview(ref, 'sum', [{ path: 'a.ts', line: 3, body: 'Nit: x' }]);
  assert.deepEqual(r, { ok: true });
  const sent = JSON.parse(s.calls.at(-1)!.input!);
  assert.equal(sent.variables.input.event, undefined, 'no event means pending');
  assert.deepEqual(sent.variables.input.threads, [{ path: 'a.ts', line: 3, body: 'Nit: x' }]);
  assert.doesNotMatch(s.calls.map((c) => c.input ?? '').join(), /submitPullRequestReview/);
});
test('createPendingReview stops when a pending review already exists, without replacing it', async () => {
  const s = script(() => graph({ repository: { pullRequest: { id: 'PR1', reviews: { nodes: [{ id: 'old' }] } } } }));
  const r = await new GitHubForge(s.exec).createPendingReview(ref, 's', []);
  assert.ok(!r.ok && r.existingPending === true);
  assert.equal(s.calls.length, 1, 'no mutation was attempted');
});
test('createPendingReview refuses to report success unless the review is actually PENDING', async () => {
  const s = script((_a, input) => (input!.includes('mutation') ? graph({ addPullRequestReview: { pullRequestReview: { id: 'R', state: 'COMMENTED' } } }) : graph({ repository: { pullRequest: { id: 'P', reviews: { nodes: [] } } } })));
  assert.equal((await new GitHubForge(s.exec).createPendingReview(ref, 's', [])).ok, false);
});
