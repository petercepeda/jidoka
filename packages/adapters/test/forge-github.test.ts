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
  const mk = (rollup: unknown[]) => new GitHubForge(script(() => ok({ state: 'OPEN', statusCheckRollup: rollup })).exec).checks(ref);
  assert.deepEqual(await mk([{ __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'FAILURE' }, { __typename: 'StatusContext', context: 'ci/x', state: 'ERROR' }]), { kind: 'found', value: { state: 'failing', failing: [{ name: 'lint', result: 'failure' }, { name: 'ci/x', result: 'error' }], total: 2, open: true } });
  assert.deepEqual(await mk([{ __typename: 'CheckRun', name: 'a', status: 'IN_PROGRESS' }]), { kind: 'found', value: { state: 'pending', failing: [], total: 1, open: true } });
  assert.deepEqual(await mk([{ __typename: 'CheckRun', name: 'a', status: 'COMPLETED', conclusion: 'SUCCESS' }]), { kind: 'found', value: { state: 'passing', failing: [], total: 1, open: true } });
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

test('opening a pull request is always a draft, sends the body on stdin, and reads the new address', async () => {
  const calls: { args: string[]; input?: string }[] = [];
  const forge = new GitHubForge(async (args, opts) => { calls.push({ args, ...(opts?.input !== undefined ? { input: opts.input } : {}) }); return { code: 0, stdout: 'https://github.com/acme/widgets/pull/12\n', stderr: '' }; });
  const r = await forge.openPullRequest('acme/widgets', { head: 'jidoka/7-x', base: 'main', title: 'T', body: 'Closes #7' });
  assert.deepEqual(r, { ok: true, ref: { repo: 'acme/widgets', number: 12, url: 'https://github.com/acme/widgets/pull/12' } });
  assert.ok(calls[0]!.args.includes('--draft'));
  assert.equal(calls[0]!.input, 'Closes #7');
  const enterprise = await new GitHubForge(async () => ({ code: 0, stdout: 'https://github.example.com/acme/widgets/pull/12\n', stderr: '' })).openPullRequest('acme/widgets', { head: 'h', base: 'b', title: 't', body: '' });
  assert.deepEqual(enterprise, { ok: true, ref: { repo: 'acme/widgets', number: 12, url: 'https://github.example.com/acme/widgets/pull/12' } }, 'a pull request on GitHub Enterprise is recognised too');
  const failed = await new GitHubForge(async () => ({ code: 1, stdout: '', stderr: 'a pull request already exists' })).openPullRequest('a/b', { head: 'h', base: 'b', title: 't', body: '' });
  assert.ok(!failed.ok && /already exists/.test(failed.error));
});

test('listing open pull requests gives pickable summaries; unreachable is not an empty list', async () => {
  const raw = [{ number: 5, title: 'Fix', url: 'u', author: { login: 'pete' }, isDraft: true, updatedAt: '2026-12-02T00:00:00Z' }, { number: 4, title: 'Old', url: 'v', author: null, isDraft: false }];
  const ok = await new GitHubForge(async () => ({ code: 0, stdout: JSON.stringify(raw), stderr: '' })).listOpenPullRequests('acme/widgets');
  assert.deepEqual(ok, { kind: 'found', value: [{ number: 5, title: 'Fix', url: 'u', draft: true, author: 'pete', updatedAt: '2026-12-02T00:00:00Z' }, { number: 4, title: 'Old', url: 'v', draft: false }] });
  const down = await new GitHubForge(async () => ({ code: 1, stdout: '', stderr: 'network unreachable' })).listOpenPullRequests('acme/widgets');
  assert.equal(down.kind, 'unavailable');
});
test('createPendingReview replaces the existing pending review only when told to, deleting it before creating the new one', async () => {
  const s = script((_a, input) => {
    if (input!.includes('deletePullRequestReview')) return graph({ deletePullRequestReview: { pullRequestReview: { id: 'old' } } });
    if (input!.includes('addPullRequestReview')) return graph({ addPullRequestReview: { pullRequestReview: { id: 'R', state: 'PENDING' } } });
    return graph({ repository: { pullRequest: { id: 'PR1', reviews: { nodes: [{ id: 'old' }] } } } });
  });
  assert.deepEqual(await new GitHubForge(s.exec).createPendingReview(ref, 's', [], { replace: true }), { ok: true });
  const order = s.calls.map((c) => (c.input!.includes('deletePullRequestReview') ? 'delete' : c.input!.includes('addPullRequestReview') ? 'add' : 'look'));
  assert.deepEqual(order, ['look', 'delete', 'add']);
  assert.doesNotMatch(s.calls.map((c) => c.input ?? '').join(), /submitPullRequestReview/);
});
test('createPendingReview changes nothing when the old pending review cannot be removed', async () => {
  const s = script((_a, input) => (input!.includes('deletePullRequestReview') ? ok({ errors: [{ message: 'forbidden' }] }) : graph({ repository: { pullRequest: { id: 'PR1', reviews: { nodes: [{ id: 'old' }] } } } })));
  const r = await new GitHubForge(s.exec).createPendingReview(ref, 's', [], { replace: true });
  assert.ok(!r.ok && /nothing was changed/.test(r.error));
  assert.equal(s.calls.length, 2, 'no review was created');
});
const threadNode = (o: Record<string, unknown>) => ({ id: 'T1', isResolved: false, isOutdated: false, path: 'a.ts', line: 3, comments: { nodes: [{ author: { login: 'sam' }, body: 'Why not X?', createdAt: '2026-01-01T00:00:00Z', state: 'SUBMITTED' }] }, ...o });
test('unresolvedThreads keeps open conversations with their words, and drops resolved ones and the person\'s own unsent replies', async () => {
  const s = script(() => graph({ repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false }, nodes: [
    threadNode({}),
    threadNode({ id: 'T2', isResolved: true }),
    threadNode({ id: 'T3', isOutdated: true, comments: { nodes: [{ author: { login: 'sam' }, body: 'old', createdAt: 'x', state: 'SUBMITTED' }, { author: { login: 'me' }, body: 'draft reply', createdAt: 'y', state: 'PENDING' }] } }),
    threadNode({ id: 'T4', comments: { nodes: [{ author: { login: 'me' }, body: 'only mine', createdAt: 'y', state: 'PENDING' }] } }),
  ] } } } }));
  const r = await new GitHubForge(s.exec).unresolvedThreads(ref);
  assert.ok(r.kind === 'found');
  assert.deepEqual(r.value.map((t) => t.id), ['T1', 'T3']);
  assert.equal(r.value[0]!.comments[0]!.body, 'Why not X?');
  assert.equal(r.value[1]!.outdated, true);
  assert.deepEqual(r.value[1]!.comments.map((c) => c.body), ['old']);
});
test('unresolvedThreads is unavailable, never a short list, when a page fails', async () => {
  assert.equal((await new GitHubForge(script(() => fail('boom')).exec).unresolvedThreads(ref)).kind, 'unavailable');
});
test('a thread reply is posted now, with no pending review attached, and must come back SUBMITTED', async () => {
  const good = script(() => graph({ addPullRequestReviewThreadReply: { comment: { id: 'C', state: 'SUBMITTED' } } }));
  assert.deepEqual(await new GitHubForge(good.exec).replyToThread('T1', 'ok'), { ok: true });
  assert.deepEqual(JSON.parse(good.calls[0]!.input!).variables.input, { pullRequestReviewThreadId: 'T1', body: 'ok' });
  const pending = script(() => graph({ addPullRequestReviewThreadReply: { comment: { id: 'C', state: 'PENDING' } } }));
  assert.equal((await new GitHubForge(pending.exec).replyToThread('T1', 'ok')).ok, false, 'an unexpected state is reported, not assumed');
  assert.equal((await new GitHubForge(script(() => ok({ errors: [{ message: 'nope' }] })).exec).replyToThread('T1', 'ok')).ok, false);
});

test('pullRequestDiff returns the diff text; failure is unavailable, never an empty diff', async () => {
  const s = script(() => ok('diff --git a/x b/x\n'));
  assert.deepEqual(await new GitHubForge(s.exec).pullRequestDiff(ref), { kind: 'found', value: 'diff --git a/x b/x\n' });
  assert.deepEqual(s.calls[0]!.args, ['pr', 'diff', '7', '--repo', 'acme/widgets']);
  assert.equal((await new GitHubForge(script(() => fail('diff too large')).exec).pullRequestDiff(ref)).kind, 'unavailable');
});
test('a review GitHub refuses over a line says which kind of mistake it is', async () => {
  const s = script((_a, input) => (input!.includes('mutation') ? fail('gh: Line could not be resolved') : graph({ repository: { pullRequest: { id: 'P', reviews: { nodes: [] } } } })));
  const r = await new GitHubForge(s.exec).createPendingReview(ref, 's', [{ path: 'a.ts', line: 9, body: 'x' }]);
  assert.ok(!r.ok && /not in the pull request's diff/.test(r.error) && /Untick/.test(r.error));
});
test('a failed check keeps its link, and its log is read by the job number in it', async () => {
  const url = 'https://github.com/acme/widgets/actions/runs/11/job/22';
  const s = script((a) => (a[0] === 'run' ? ok('the log') : ok({ state: 'OPEN', statusCheckRollup: [{ __typename: 'CheckRun', name: 'lint', status: 'COMPLETED', conclusion: 'TIMED_OUT', detailsUrl: url }] })));
  const f = new GitHubForge(s.exec);
  const c = await f.checks(ref);
  assert.ok(c.kind === 'found');
  assert.deepEqual(c.value.failing, [{ name: 'lint', result: 'timed_out', url }]);
  assert.deepEqual(await f.checkLog(ref, c.value.failing[0]!), { kind: 'found', value: 'the log' });
  assert.deepEqual(s.calls[1]!.args, ['run', 'view', '--job', '22', '--repo', 'acme/widgets', '--log-failed']);
});
test('a check run elsewhere has no log here, which is not the same as one that could not be read', async () => {
  const s = script(() => fail('gone'));
  const f = new GitHubForge(s.exec);
  assert.equal((await f.checkLog(ref, { name: 'x', result: 'failure', url: 'https://ci.example.com/1' })).kind, 'absent');
  assert.equal(s.calls.length, 0);
  assert.equal((await f.checkLog(ref, { name: 'x', result: 'failure', url: 'https://github.com/a/b/actions/runs/1/job/2' })).kind, 'unavailable');
});
const at = (h: number) => `2026-01-01T${h}:00:00Z`;
const said = (h: number, mine = false, state = 'SUBMITTED') => ({ createdAt: at(h), state, viewerDidAuthor: mine });
const thread = (comments: object[], isResolved = false) => ({ isResolved, comments: { nodes: comments } });
const news = async (pr: object) => {
  const r = await new GitHubForge(script(() => ok({ data: { repository: { pullRequest: { state: 'OPEN', mergeable: 'MERGEABLE', viewerDidAuthor: true, commits: { nodes: [{ commit: { committedDate: at(12), statusCheckRollup: { state: 'SUCCESS' } } }] }, latestOpinionatedReviews: { nodes: [] }, reviewThreads: { nodes: [] }, ...pr } } } })).exec).prNews(ref);
  assert.ok(r.kind === 'found');
  return r.value;
};
test('a comment waits for the person until they answer it or it is resolved (C2)', async () => {
  const waiting = async (threads: object[], own = true) => (await news({ viewerDidAuthor: own, reviewThreads: { nodes: threads } })).waitingCommentAt;
  assert.equal(await waiting([thread([said(13)]), thread([said(14)]), thread([said(15)], true)]), at(14));
  assert.equal(await waiting([thread([said(13), said(14, true)])]), undefined, 'answered');
  assert.equal(await waiting([thread([said(13), said(14, true, 'PENDING')])]), at(13), 'a reply still in a pending review has not been sent');
  assert.equal(await waiting([thread([said(13)])], false), undefined, 'a thread on someone else\'s pull request that the person is not in');
  assert.equal(await waiting([thread([said(13, true), said(14)])], false), at(14));
});
test('requested changes wait for the person only until they commit something newer', async () => {
  const asked = async (h: number) => (await news({ latestOpinionatedReviews: { nodes: [{ state: 'APPROVED', submittedAt: at(16) }, { state: 'CHANGES_REQUESTED', submittedAt: at(h) }] } })).changesRequestedAt;
  assert.equal(await asked(13), at(13));
  assert.equal(await asked(11), undefined);
});
test('no checks at all is not the same as passing (G3), and a lookup that failed is not an empty one', async () => {
  const checks = async (rollup: object | null) => (await news({ commits: { nodes: [{ commit: { committedDate: at(12), statusCheckRollup: rollup } }] } })).checks;
  assert.deepEqual([await checks(null), await checks({ state: 'ERROR' }), await checks({ state: 'EXPECTED' }), await checks({ state: 'SUCCESS' })], ['none', 'failing', 'pending', 'passing']);
  const answer = async (errors: string) => (await new GitHubForge(script(() => ok({ errors: [{ message: errors }] })).exec).prNews(ref)).kind;
  assert.equal(await answer('Could not resolve to a PullRequest with the number of 7.'), 'absent');
  assert.equal(await answer('Something went wrong'), 'unavailable');
});
