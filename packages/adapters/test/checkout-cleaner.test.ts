import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Run } from '@jidoka/core';
import { GitCheckoutCleaner, type CheckoutCandidate } from '../src/checkout-cleaner.js';
import type { Exec } from '../src/exec.js';

type R = { code?: number; stdout?: string; stderr?: string };
function cleaner(
  rules: [RegExp, R][],
  repoDirs: Record<string, string> = { 'acme/widgets': '/clones/widgets' },
  folderExists: (p: string) => boolean = () => true,
  now: Date = new Date('2024-10-01T00:00:00Z'),
) {
  const calls: string[] = [];
  const git: Exec = async (args, opts) => {
    const cmd = args.join(' ');
    calls.push(opts?.cwd ? `[${opts.cwd}] ${cmd}` : cmd);
    const hit = rules.find(([re]) => re.test(cmd));
    return { code: hit?.[1].code ?? (hit ? 0 : 1), stdout: hit?.[1].stdout ?? '', stderr: hit?.[1].stderr ?? '' };
  };
  const c = new GitCheckoutCleaner({ repoDirs, git, folderExists, now: () => now });
  return { c, calls };
}

function run(overrides: Partial<Run> & Pick<Run, 'id' | 'workItemId'>): Run {
  return {
    kind: 'implement',
    status: 'complete',
    startedAt: '2024-09-01T00:00:00Z',
    finishedAt: '2024-09-10T00:00:00Z',
    repo: 'acme/widgets',
    branch: 'jidoka/5-add-login',
    checkoutPath: '/work/run_abc',
    ...overrides,
  };
}

const cleanRules: [RegExp, R][] = [
  [/status --porcelain/, { code: 0, stdout: '' }],
  [/rev-list --count HEAD --not --remotes/, { code: 0, stdout: '0\n' }],
];

// ── listCandidates ──────────────────────────────────────────────────────────

test('running runs are never candidates', async () => {
  const { c } = cleaner(cleanRules);
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', status: 'running', finishedAt: undefined })], new Map());
  assert.equal(r.length, 0);
});

test('a run with no checkoutPath or no finishedAt is not a candidate', async () => {
  const { c } = cleaner(cleanRules);
  const noPath = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', checkoutPath: undefined })], new Map());
  assert.equal(noPath.length, 0);
  const noDate = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', finishedAt: undefined })], new Map());
  assert.equal(noDate.length, 0);
});

test('a run is a candidate when its PR is merged', async () => {
  const { c } = cleaner(cleanRules);
  const prUrl = 'https://github.com/acme/widgets/pull/5';
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', prUrl })], new Map([[prUrl, 'merged']]));
  assert.equal(r.length, 1);
  assert.equal(r[0]!.reason, 'pr_closed');
});

test('a run is a candidate when its PR is closed', async () => {
  const { c } = cleaner(cleanRules);
  const prUrl = 'https://github.com/acme/widgets/pull/5';
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', prUrl })], new Map([[prUrl, 'closed']]));
  assert.equal(r.length, 1);
  assert.equal(r[0]!.reason, 'pr_closed');
});

test('a run is a candidate when it finished more than 7 days ago', async () => {
  const { c } = cleaner(cleanRules, undefined, undefined, new Date('2024-09-18T00:00:00Z'));
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1' })], new Map());
  assert.equal(r.length, 1);
  assert.equal(r[0]!.reason, 'old');
});

test('a run that finished exactly 7 days ago is not a candidate (must be more than 7 days)', async () => {
  const { c } = cleaner(cleanRules, undefined, undefined, new Date('2024-09-17T00:00:00Z'));
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1' })], new Map());
  assert.equal(r.length, 0);
});

test('a run with an open PR that finished 3 days ago is not a candidate', async () => {
  const { c } = cleaner(cleanRules, undefined, undefined, new Date('2024-09-13T00:00:00Z'));
  const prUrl = 'https://github.com/acme/widgets/pull/5';
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', prUrl })], new Map([[prUrl, 'open']]));
  assert.equal(r.length, 0);
});

test('a dirty checkout is not listed', async () => {
  const { c } = cleaner([[/status --porcelain/, { code: 0, stdout: ' M src/a.ts\n' }]]);
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1' })], new Map([['u', 'merged']]));
  assert.equal(r.length, 0);
});

test('a checkout with unpushed commits is not listed', async () => {
  const { c } = cleaner([[/status --porcelain/, { code: 0, stdout: '' }], [/rev-list --count HEAD --not --remotes/, { code: 0, stdout: '2\n' }]]);
  const prUrl = 'https://github.com/acme/widgets/pull/5';
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', prUrl })], new Map([[prUrl, 'merged']]));
  assert.equal(r.length, 0);
});

test('a checkout where git status fails is not listed (cannot tell)', async () => {
  const { c } = cleaner([[/status --porcelain/, { code: 128, stderr: 'not a git repo' }]]);
  const prUrl = 'https://github.com/acme/widgets/pull/5';
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', prUrl })], new Map([[prUrl, 'merged']]));
  assert.equal(r.length, 0);
});

test('a checkout where rev-list fails is not listed (cannot tell)', async () => {
  const { c } = cleaner([[/status --porcelain/, { code: 0, stdout: '' }], [/rev-list/, { code: 128, stderr: 'bad HEAD' }]]);
  const prUrl = 'https://github.com/acme/widgets/pull/5';
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', prUrl })], new Map([[prUrl, 'merged']]));
  assert.equal(r.length, 0);
});

test('a checkout whose folder is already gone is a candidate without running safety checks', async () => {
  const { c, calls } = cleaner(cleanRules, undefined, () => false);
  const prUrl = 'https://github.com/acme/widgets/pull/5';
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', prUrl })], new Map([[prUrl, 'merged']]));
  assert.equal(r.length, 1);
  assert.ok(!calls.some((x) => x.includes('status') || x.includes('rev-list')), 'no git safety checks for absent folder');
});

test('candidate carries repo, branch, checkoutPath, finishedAt, and reason', async () => {
  const { c } = cleaner(cleanRules);
  const prUrl = 'https://github.com/acme/widgets/pull/5';
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', prUrl })], new Map([[prUrl, 'merged']]));
  assert.equal(r[0]!.repo, 'acme/widgets');
  assert.equal(r[0]!.branch, 'jidoka/5-add-login');
  assert.equal(r[0]!.checkoutPath, '/work/run_abc');
  assert.equal(r[0]!.finishedAt, '2024-09-10T00:00:00Z');
  assert.equal(r[0]!.reason, 'pr_closed');
});

test('a detached checkout (no branch) is a candidate and has no branch field', async () => {
  const { c } = cleaner(cleanRules, undefined, undefined, new Date('2024-09-18T00:00:00Z'));
  const r = await c.listCandidates([run({ id: 'r1', workItemId: 'w1', kind: 'review', branch: undefined })], new Map());
  assert.equal(r.length, 1);
  assert.equal('branch' in r[0]!, false);
});

// ── removeCheckouts ─────────────────────────────────────────────────────────

test('remove runs git worktree remove then git worktree prune from the clone', async () => {
  const { c, calls } = cleaner([...cleanRules, [/worktree remove/, {}], [/worktree prune/, {}]]);
  const candidate: CheckoutCandidate = { runId: 'r1', repo: 'acme/widgets', branch: 'jidoka/5-add-login', checkoutPath: '/work/run_abc', finishedAt: '2024-09-10T00:00:00Z', reason: 'pr_closed' };
  const result = await c.removeCheckouts([candidate]);
  assert.equal(result.removed, 1);
  assert.equal(result.skipped.length, 0);
  assert.ok(calls.some((x) => x.includes('worktree remove /work/run_abc')));
  assert.ok(calls.some((x) => /\[\/clones\/widgets\] worktree prune/.test(x)));
});

test('prune is called once per clone even when multiple checkouts are removed', async () => {
  const { c, calls } = cleaner([...cleanRules, [/worktree remove/, {}], [/worktree prune/, {}]]);
  const mk = (id: string, path: string): CheckoutCandidate => ({ runId: id, repo: 'acme/widgets', checkoutPath: path, finishedAt: '2024-09-10T00:00:00Z', reason: 'old' });
  await c.removeCheckouts([mk('r1', '/work/r1'), mk('r2', '/work/r2')]);
  assert.equal(calls.filter((x) => x.includes('worktree prune')).length, 1);
});

test('a checkout whose folder is already gone counts as removed and triggers prune', async () => {
  const { c, calls } = cleaner([[/worktree prune/, {}]], undefined, () => false);
  const candidate: CheckoutCandidate = { runId: 'r1', repo: 'acme/widgets', checkoutPath: '/work/run_abc', finishedAt: '2024-09-10T00:00:00Z', reason: 'old' };
  const result = await c.removeCheckouts([candidate]);
  assert.equal(result.removed, 1);
  assert.equal(result.skipped.length, 0);
  assert.ok(!calls.some((x) => x.includes('worktree remove')), 'no worktree remove for absent folder');
  assert.ok(calls.some((x) => x.includes('worktree prune')));
});

test('a failed worktree remove is skipped with a reason, and does not stop the rest', async () => {
  let first = true;
  const git: Exec = async (args, opts) => {
    const cmd = args.join(' ');
    if (cmd.startsWith('worktree remove') && first) { first = false; return { code: 128, stdout: '', stderr: 'fatal: has changes' }; }
    return { code: 0, stdout: '', stderr: '' };
  };
  const c = new GitCheckoutCleaner({ repoDirs: { 'acme/widgets': '/clones/widgets' }, git, folderExists: () => true, now: () => new Date('2024-10-01T00:00:00Z') });
  const mk = (id: string, path: string): CheckoutCandidate => ({ runId: id, repo: 'acme/widgets', checkoutPath: path, finishedAt: '2024-09-10T00:00:00Z', reason: 'old' });
  const result = await c.removeCheckouts([mk('r1', '/work/r1'), mk('r2', '/work/r2')]);
  assert.equal(result.removed, 1);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0]!.runId, 'r1');
  assert.match(result.skipped[0]!.reason, /has changes/);
});

test('a candidate with no matching repoDirs entry is skipped, not an error', async () => {
  const { c } = cleaner([[/worktree remove/, {}], [/worktree prune/, {}]], {});
  const candidate: CheckoutCandidate = { runId: 'r1', repo: 'acme/widgets', checkoutPath: '/work/run_abc', finishedAt: '2024-09-10T00:00:00Z', reason: 'old' };
  const result = await c.removeCheckouts([candidate]);
  assert.equal(result.removed, 0);
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0]!.reason, /No local clone/);
});

test('no prune is called when nothing was successfully removed', async () => {
  const { c, calls } = cleaner([[/worktree remove/, { code: 1, stderr: 'fail' }]]);
  const candidate: CheckoutCandidate = { runId: 'r1', repo: 'acme/widgets', checkoutPath: '/work/run_abc', finishedAt: '2024-09-10T00:00:00Z', reason: 'old' };
  await c.removeCheckouts([candidate]);
  assert.ok(!calls.some((x) => x.includes('worktree prune')), 'prune not called when nothing removed');
});

test('a checkout that gained commits between list and remove is skipped, not orphaned', async () => {
  // Simulates the TOCTOU window: rev-list now shows 1 unpushed commit that was absent at list time.
  const { c } = cleaner([
    [/status --porcelain/, { code: 0, stdout: '' }],
    [/rev-list --count HEAD --not --remotes/, { code: 0, stdout: '1\n' }],
    [/worktree remove/, {}],
    [/worktree prune/, {}],
  ]);
  const candidate: CheckoutCandidate = { runId: 'r1', repo: 'acme/widgets', checkoutPath: '/work/run_abc', finishedAt: '2024-09-10T00:00:00Z', reason: 'old' };
  const result = await c.removeCheckouts([candidate]);
  assert.equal(result.removed, 0);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0]!.runId, 'r1');
});

test('safety checks run in the checkout directory, not the clone', async () => {
  const { c, calls } = cleaner(cleanRules, undefined, undefined, new Date('2024-09-18T00:00:00Z'));
  await c.listCandidates([run({ id: 'r1', workItemId: 'w1', checkoutPath: '/work/run_abc' })], new Map());
  assert.ok(calls.some((x) => x.startsWith('[/work/run_abc]')), 'safety check ran in checkout dir');
  assert.ok(!calls.some((x) => x.startsWith('[/clones/widgets]')), 'safety check did not run in clone');
});
test('a checkout handed on to a continued build belongs to the newer run, so an old run cannot offer it for removal', async () => {
  const { c } = cleaner(cleanRules);
  const old = run({ id: 'r1', workItemId: 'w1', status: 'stopped' });
  const working = run({ id: 'r2', workItemId: 'w1', status: 'running', startedAt: '2024-09-30T00:00:00Z', finishedAt: undefined });
  assert.deepEqual(await c.listCandidates([old, working], new Map()), []);
  const recent = { ...working, status: 'complete' as const, finishedAt: '2024-09-30T01:00:00Z' };
  assert.deepEqual(await c.listCandidates([old, recent], new Map()), [], 'the newer run finished yesterday');
  const stale = { ...recent, startedAt: '2024-09-11T00:00:00Z', finishedAt: '2024-09-12T00:00:00Z' };
  assert.deepEqual((await c.listCandidates([old, stale], new Map())).map((x) => x.runId), ['r2'], 'listed once, not once per run');
});
