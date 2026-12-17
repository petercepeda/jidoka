import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addDetachedWorktree, addWorktree, excludeToolDir, prepareBase, resolveBase, syncBranch, trackedFiles, type Exec, type GitCtx } from '../src/index.js';

type R = { code?: number; stdout?: string; stderr?: string };
function ctx(rules: [RegExp, R][]) {
  const calls: string[] = [];
  const appended: [string, string][] = [];
  const git: Exec = async (args) => {
    const cmd = args.join(' ');
    calls.push(cmd);
    const hit = rules.find(([re]) => re.test(cmd));
    return { code: hit?.[1].code ?? (hit ? 0 : 1), stdout: hit?.[1].stdout ?? '', stderr: hit?.[1].stderr ?? '' };
  };
  const c: GitCtx = { git, repoDir: '/repo', appendFile: async (p, t) => { appended.push([p, t]); } };
  return { c, calls, appended };
}

test('base: the remote default wins, then common names, then asking the remote (B1)', async () => {
  assert.deepEqual(await resolveBase(ctx([[/symbolic-ref/, { stdout: 'origin/trunk\n' }]]).c), { name: 'trunk', how: 'remote-default' });
  assert.deepEqual(await resolveBase(ctx([[/refs\/remotes\/origin\/master/, {}]]).c), { name: 'master', how: 'common-name' });
  assert.deepEqual(await resolveBase(ctx([[/remote show/, { stdout: '  HEAD branch: release\n' }]]).c), { name: 'release', how: 'asked-remote' });
  assert.equal(await resolveBase(ctx([]).c), undefined);
});
test('trackedFiles lists the remote base without fetching, and a clone it cannot read is unavailable, not empty', async () => {
  const t = ctx([[/symbolic-ref/, { stdout: 'origin/main' }], [/^ls-tree .* origin\/main$/, { stdout: 'src/a.ts\0docs/two words.md\0' }]]);
  assert.deepEqual(await trackedFiles(t.c.git, '/repo'), { kind: 'found', value: ['src/a.ts', 'docs/two words.md'] });
  assert.ok(!t.calls.some((c) => /fetch/.test(c)));
  assert.equal((await trackedFiles(ctx([[/symbolic-ref/, { stdout: 'origin/main' }]]).c.git, '/repo')).kind, 'unavailable');
  assert.equal((await trackedFiles(ctx([]).c.git, '/repo')).kind, 'unavailable');
});
test('prepareBase fetches first and starts from the remote branch, not the checked-out one', async () => {
  const t = ctx([[/fetch/, {}], [/symbolic-ref/, { stdout: 'origin/main' }], [/rev-parse --verify --quiet refs\/remotes\/origin\/main/, {}]]);
  const r = await prepareBase(t.c);
  assert.deepEqual(r, { ok: true, startPoint: 'origin/main', notes: [] });
  assert.ok(t.calls.findIndex((x) => x.startsWith('fetch')) < t.calls.findIndex((x) => x.startsWith('symbolic-ref')));
});
test('prepareBase: a failed fetch is disclosed, and a missing remote ref falls back to HEAD with a warning (B1)', async () => {
  const stale = await prepareBase(ctx([[/fetch/, { code: 1, stderr: 'network' }], [/symbolic-ref/, { stdout: 'origin/main' }], [/--quiet refs\/remotes/, {}]]).c);
  assert.ok(stale.ok && stale.notes[0]!.includes('stale'));
  const head = await prepareBase(ctx([[/fetch/, {}], [/symbolic-ref/, { stdout: 'origin/main' }]]).c);
  assert.ok(head.ok && head.startPoint === 'HEAD' && /unrelated commits/.test(head.notes.join()));
  assert.equal((await prepareBase(ctx([[/fetch/, {}]]).c)).ok, false);
});
test('worktrees: new work gets a branch from the start point; prose gets a detached checkout (B1, F3)', async () => {
  const a = ctx([[/worktree add/, {}]]);
  assert.deepEqual(await addWorktree(a.c, { path: '/w/x', branch: 'jidoka/x', startPoint: 'origin/main' }), { ok: true });
  assert.equal(a.calls[0], 'worktree add -b jidoka/x /w/x origin/main');
  const b = ctx([[/worktree add/, {}]]);
  await addDetachedWorktree(b.c, '/w/spike', 'origin/main');
  assert.equal(b.calls[0], 'worktree add --detach /w/spike origin/main');
  assert.equal((await addWorktree(ctx([[/worktree add/, { code: 128, stderr: 'already exists' }]]).c, { path: 'p', branch: 'b', startPoint: 's' })).ok, false);
});
test('tool directory goes in the clone-local exclude file, once, never a tracked ignore file (B4)', async () => {
  const t = ctx([[/--git-path info\/exclude/, { stdout: '.git/info/exclude\n' }]]);
  assert.equal(await excludeToolDir(t.c, '.jidoka-work'), true);
  assert.deepEqual(t.appended, [['/repo/.git/info/exclude', '\n/.jidoka-work/\n']]);
  const again = ctx([[/--git-path info\/exclude/, { stdout: '.git/info/exclude\n' }], [/config --local --get/, { stdout: '.jidoka-work' }]]);
  await excludeToolDir(again.c, '.jidoka-work');
  assert.equal(again.appended.length, 0, 'already excluded: not appended twice');
  assert.ok(!t.calls.some((x) => /gitignore/.test(x)));
});
const sync = (counts: string, worktrees = '', ff: R = {}) => ctx([[/rev-list/, { stdout: counts }], [/worktree list/, { stdout: worktrees }], [/fetch origin \S+:\S+/, ff], [/fetch origin/, {}]]);
test('sync: behind fast-forwards, ahead is left alone, diverged is left with a warning, held branch is skipped (B2)', async () => {
  const behind = sync('0\t3');
  assert.deepEqual(await syncBranch(behind.c, 'feat'), { action: 'fast_forward', applied: true });
  assert.ok(behind.calls.includes('fetch origin feat:feat'));
  assert.deepEqual(await syncBranch(sync('2\t0').c, 'feat'), { action: 'leave', applied: false });
  const div = await syncBranch(sync('2\t3').c, 'feat');
  assert.equal(div.action, 'leave_and_warn');
  assert.match(div.warning!, /someone's commits/);
  const held = sync('0\t3', 'worktree /x\nbranch refs/heads/feat\n');
  assert.equal((await syncBranch(held.c, 'feat')).action, 'skip');
  assert.ok(!held.calls.some((x) => x.includes('feat:feat')), 'no ref moved under a working tree');
});
test('sync: a refused fast-forward is reported, not claimed', async () => {
  const r = await syncBranch(sync('0\t1', '', { code: 1, stderr: 'non-fast-forward' }).c, 'feat');
  assert.equal(r.applied, false);
  assert.match(r.warning!, /Could not fast-forward/);
});
test('new work starts from the latest remote base or not at all, and says which commit it started from', async () => {
  const ok = await prepareBase(ctx([[/fetch/, {}], [/symbolic-ref/, { stdout: 'origin/main' }], [/rev-parse --verify --quiet refs\/remotes\/origin\/main/, {}], [/rev-parse --short origin\/main/, { stdout: 'abc1234\n' }]]).c, { requireFresh: true });
  assert.deepEqual(ok, { ok: true, startPoint: 'origin/main', notes: ['Started from the latest origin/main (abc1234).'] });
  const offline = await prepareBase(ctx([[/fetch/, { code: 1, stderr: 'network' }], [/symbolic-ref/, { stdout: 'origin/main' }], [/--quiet refs\/remotes/, {}]]).c, { requireFresh: true });
  assert.ok(!offline.ok && /nothing was started/.test(offline.error) && /Could not fetch the latest/.test(offline.error));
  const noRef = await prepareBase(ctx([[/fetch/, {}], [/symbolic-ref/, { stdout: 'origin/main' }]]).c, { requireFresh: true });
  assert.ok(!noRef.ok && /nothing was started/.test(noRef.error), 'never falls back to whatever is checked out');
});
