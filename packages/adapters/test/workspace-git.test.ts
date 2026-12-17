import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { GitWorkspace, quoteArg, type Exec } from '../src/index.js';

function ws(rules: [RegExp, { code?: number; stdout?: string; stderr?: string }][], repoDirs: Record<string, string> = { 'acme/widgets': '/clones/widgets' }, workRoot = '/work') {
  const calls: string[] = [];
  const git: Exec = async (args) => { const cmd = args.join(' '); calls.push(cmd); const hit = rules.find(([re]) => re.test(cmd)); return { code: hit?.[1].code ?? (hit ? 0 : 1), stdout: hit?.[1].stdout ?? '', stderr: hit?.[1].stderr ?? '' }; };
  const appended: string[] = [];
  return { w: new GitWorkspace({ repoDirs, workRoot, git, appendFile: async (p) => { appended.push(p); } }), calls, appended };
}

test('a repository with no configured clone says exactly what to add', async () => {
  const r = await ws([]).w.prepare({ runId: 'r1', kind: 'review', repo: 'other/repo', pullNumber: 1 });
  assert.ok(!r.ok && /No local clone is set up for other\/repo/.test(r.error) && /Settings/.test(r.error));
});
test('a review reads the pull request head in a detached worktree (F3)', async () => {
  const t = ws([[/fetch origin pull\/9\/head/, {}], [/worktree add --detach/, {}]]);
  const r = await t.w.prepare({ runId: 'r1', kind: 'review', repo: 'acme/widgets', pullNumber: 9 });
  assert.ok(r.ok);
  assert.equal(r.cwd, path.join('/work', 'r1'));
  assert.ok(t.calls.includes(`worktree add --detach ${path.join('/work', 'r1')} FETCH_HEAD`));
  assert.ok(!t.calls.some((c) => c.includes('-b ')), 'no branch is created for a read-only review');
});
test('a failed fetch or worktree is an error, not a silent fallback', async () => {
  assert.ok(!(await ws([[/fetch/, { code: 1, stderr: 'no such ref' }]]).w.prepare({ runId: 'r', kind: 'review', repo: 'acme/widgets', pullNumber: 9 })).ok);
  assert.ok(!(await ws([[/fetch/, {}], [/worktree add/, { code: 128, stderr: 'exists' }]]).w.prepare({ runId: 'r', kind: 'review', repo: 'acme/widgets', pullNumber: 9 })).ok);
});
test('a checkout root inside the clone is excluded locally, never through a tracked ignore file (B4)', async () => {
  const t = ws([[/--git-path info\/exclude/, { stdout: '.git/info/exclude' }], [/fetch/, {}], [/worktree add/, {}]], { 'acme/widgets': '/clones/widgets' }, '/clones/widgets/.jidoka-work');
  await t.w.prepare({ runId: 'r1', kind: 'review', repo: 'acme/widgets', pullNumber: 9 });
  assert.deepEqual(t.appended, ['/clones/widgets/.git/info/exclude']);
});
test('Windows launcher quoting keeps an argument with spaces as one argument', () => {
  assert.equal(quoteArg('--disallowedTools'), '--disallowedTools');
  assert.equal(quoteArg('Edit Write NotebookEdit'), '"Edit Write NotebookEdit"');
  assert.equal(quoteArg('say "hi"'), '"say \\"hi\\""');
});
test('a build cuts a new branch from the remote base, and a taken name gets the next free suffix', async () => {
  const t = ws([
    [/symbolic-ref/, { stdout: 'origin/main' }], [/rev-parse --verify --quiet refs\/remotes\/origin\/main/, {}], [/fetch --prune/, {}],
    [/rev-parse --verify --quiet refs\/heads\/jidoka\/7-x$/, {}], [/worktree add -b jidoka\/7-x-2/, {}],
  ]);
  const r = await t.w.prepare({ runId: 'r1', kind: 'implement', repo: 'acme/widgets', branch: 'jidoka/7-x' });
  assert.ok(r.ok);
  assert.equal(r.branch, 'jidoka/7-x-2');
  assert.equal(r.baseBranch, 'main');
  assert.ok(t.calls.some((c) => c.startsWith('worktree add -b jidoka/7-x-2 ') && c.endsWith(' origin/main')));
});
test('publishing refuses a dirty tree, skips an empty branch, and pushes real commits', async () => {
  const base: [RegExp, { code?: number; stdout?: string }][] = [[/symbolic-ref/, { stdout: 'origin/main' }]];
  const dirty = ws([...base, [/status --porcelain/, { stdout: ' M a.ts\n' }]]);
  const d = await dirty.w.publish({ repo: 'acme/widgets', cwd: '/work/r1', branch: 'b' });
  assert.ok(!d.ok && /uncommitted/.test(d.error));
  assert.ok(!dirty.calls.some((c) => c.startsWith('push')), 'nothing is pushed from a dirty tree');

  const none = ws([...base, [/status --porcelain/, {}], [/rev-list --count origin\/main\.\.HEAD/, { stdout: '0\n' }]]);
  const n = await none.w.publish({ repo: 'acme/widgets', cwd: '/work/r1', branch: 'b' });
  assert.ok(n.ok && n.commits === 0);
  assert.ok(!none.calls.some((c) => c.startsWith('push')));

  const some = ws([...base, [/status --porcelain/, {}], [/rev-list --count/, { stdout: '3\n' }], [/push --set-upstream origin b/, {}], [/log --format=%s/, { stdout: 'feat: a\nfix: b\n' }], [/diff --numstat origin\/main\.\.\.HEAD/, { stdout: '2\t1\tsrc/a.ts\n-\t-\timg.png\n' }]]);
  const s = await some.w.publish({ repo: 'acme/widgets', cwd: '/work/r1', branch: 'b' });
  assert.ok(s.ok && s.commits === 3);
  assert.deepEqual(s.ok && s.facts, { commits: ['feat: a', 'fix: b'], files: [{ path: 'src/a.ts', additions: 2, deletions: 1 }, { path: 'img.png', additions: 0, deletions: 0 }] });

  const bad = ws([...base, [/status --porcelain/, {}], [/rev-list --count/, { stdout: '1\n' }], [/push/, { code: 1, stderr: 'permission denied' }]]);
  const b = await bad.w.publish({ repo: 'acme/widgets', cwd: '/work/r1', branch: 'b' });
  assert.ok(!b.ok && /permission denied/.test(b.error));
});
test('addressing comments starts at the pull request branch tip, and pushes new commits back to that branch without forcing', async () => {
  const t = ws([[/fetch origin \+refs\/heads\/feat:refs\/remotes\/origin\/feat/, {}], [/worktree add --detach/, {}], [/status --porcelain/, { stdout: '' }], [/rev-list --count --first-parent origin\/feat\.\.HEAD/, { stdout: '2\n' }], [/push origin HEAD:refs\/heads\/feat/, {}]]);
  const r = await t.w.prepare({ runId: 'r1', kind: 'address_comments', repo: 'acme/widgets', continueBranch: 'feat' });
  assert.ok(r.ok);
  assert.ok(t.calls.includes(`worktree add --detach ${path.join('/work', 'r1')} origin/feat`));
  const p = await t.w.publish({ repo: 'acme/widgets', cwd: path.join('/work', 'r1'), branch: 'feat', continueBranch: 'feat' });
  assert.ok(p.ok && p.commits === 2);
  assert.ok(!t.calls.some((c) => /--force|-f\b|\+HEAD/.test(c.replace('+refs/heads', ''))), 'never force-pushes');
});
test('addressing comments pushes nothing when the run added no commits, and refuses a dirty tree or a rejected push', async () => {
  const none = ws([[/status --porcelain/, { stdout: '' }], [/rev-list --count/, { stdout: '0\n' }]]);
  assert.deepEqual(await none.w.publish({ repo: 'acme/widgets', cwd: '/work/r', branch: 'feat', continueBranch: 'feat' }), { ok: true, commits: 0, notes: [], base: 'feat' });
  assert.ok(!none.calls.some((c) => c.startsWith('push')));
  const dirty = await ws([[/status --porcelain/, { stdout: ' M a.ts' }]]).w.publish({ repo: 'acme/widgets', cwd: '/work/r', branch: 'feat', continueBranch: 'feat' });
  assert.ok(!dirty.ok && /uncommitted/.test(dirty.error));
  const rejected = await ws([[/status --porcelain/, { stdout: '' }], [/rev-list --count/, { stdout: '1\n' }], [/^push/, { code: 1, stderr: '! [rejected] non-fast-forward' }]]).w.publish({ repo: 'acme/widgets', cwd: '/work/r', branch: 'feat', continueBranch: 'feat' });
  assert.ok(!rejected.ok && /pushed to it since/.test(rejected.error));
});
test('a branch that cannot be fetched says so, naming forks as the likely cause', async () => {
  const r = await ws([[/fetch/, { code: 1, stderr: 'couldn\'t find remote ref' }]]).w.prepare({ runId: 'r', kind: 'address_comments', repo: 'acme/widgets', continueBranch: 'feat' });
  assert.ok(!r.ok && /fork/.test(r.error));
});
test('a build refuses to start when the latest cannot be fetched, and creates nothing', async () => {
  const t = ws([[/fetch --prune/, { code: 1, stderr: 'could not resolve host' }], [/symbolic-ref/, { stdout: 'origin/main' }], [/rev-parse --verify --quiet refs\/remotes\/origin\/main/, {}]]);
  const r = await t.w.prepare({ runId: 'r1', kind: 'implement', repo: 'acme/widgets', branch: 'jidoka/7-x' });
  assert.ok(!r.ok && /nothing was started/.test(r.error));
  assert.ok(!t.calls.some((c) => c.startsWith('worktree add')), 'no worktree was made');
});

const wt = path.join('/work', 'r1');
const mergeReq = { runId: 'r1', kind: 'resolve_conflicts' as const, repo: 'acme/widgets', continueBranch: 'feat', mergeBase: 'main' };
test('resolving conflicts starts at the branch tip, fetches the latest base, merges it, and reports the conflicted files', async () => {
  const t = ws([[/fetch/, {}], [/worktree add --detach/, {}], [/^merge --no-edit -m Merge main into feat origin\/main/, { code: 1, stdout: 'CONFLICT (content)' }], [/diff --name-only --diff-filter=U/, { stdout: 'src/a.ts\nREADME.md\n' }]]);
  const r = await t.w.prepare(mergeReq);
  assert.ok(r.ok && r.merge?.state === 'conflicts');
  assert.deepEqual(r.ok && r.merge?.state === 'conflicts' && r.merge.conflicts, ['src/a.ts', 'README.md']);
  assert.ok(t.calls.includes('fetch origin +refs/heads/main:refs/remotes/origin/main'));
  assert.ok(t.calls.indexOf('fetch origin +refs/heads/main:refs/remotes/origin/main') < t.calls.indexOf('merge --no-edit -m Merge main into feat origin/main'), 'the base is fetched before it is merged');
  assert.ok(!t.calls.some((c) => /rebase|reset|--force|push/.test(c)));
});
test('a merge git does by itself, and one with nothing to merge, are told apart', async () => {
  const clean = await ws([[/fetch/, {}], [/worktree add/, {}], [/^merge/, { stdout: "Merge made by the 'ort' strategy." }]]).w.prepare(mergeReq);
  assert.ok(clean.ok && clean.merge?.state === 'clean');
  const same = await ws([[/fetch/, {}], [/worktree add/, {}], [/^merge/, { stdout: 'Already up to date.' }]]).w.prepare(mergeReq);
  assert.ok(same.ok && same.merge?.state === 'up_to_date');
});
test('a base that cannot be fetched stops the merge, and a merge that fails without conflicts is aborted, not guessed at', async () => {
  const noFetch = ws([[/worktree add/, {}], [/fetch origin \+refs\/heads\/feat/, {}], [/fetch origin \+refs\/heads\/main/, { code: 1, stderr: 'network' }]]);
  const a = await noFetch.w.prepare(mergeReq);
  assert.ok(!a.ok && /nothing was started/.test(a.error));
  assert.ok(!noFetch.calls.some((c) => c.startsWith('merge')));
  const broken = ws([[/fetch/, {}], [/worktree add/, {}], [/^merge --no-edit/, { code: 128, stderr: 'refusing to merge unrelated histories' }]]);
  const b = await broken.w.prepare(mergeReq);
  assert.ok(!b.ok && /unrelated histories/.test(b.error));
  assert.ok(broken.calls.includes('merge --abort'));
});
test('a resolved merge is pushed as one commit to the branch, fast-forward only, and leftover conflict markers stop the push', async () => {
  const ok = ws([[/status --porcelain/, { stdout: '' }], [/rev-list --count --first-parent origin\/feat\.\.HEAD/, { stdout: '1\n' }], [/^grep/, { code: 1 }], [/push origin HEAD:refs\/heads\/feat/, {}]]);
  const p = await ok.w.publish({ repo: 'acme/widgets', cwd: wt, branch: 'feat', continueBranch: 'feat', verifyResolved: ['src/a.ts'] });
  assert.ok(p.ok && p.commits === 1);
  assert.ok(ok.calls.some((c) => c.startsWith('grep -l -E') && c.endsWith('HEAD -- src/a.ts')));
  assert.ok(!ok.calls.some((c) => /--force|\+HEAD/.test(c)));
  const left = ws([[/status --porcelain/, { stdout: '' }], [/rev-list --count/, { stdout: '1\n' }], [/^grep/, { stdout: 'HEAD:src/a.ts\n' }], [/^push/, {}]]);
  const r = await left.w.publish({ repo: 'acme/widgets', cwd: wt, branch: 'feat', continueBranch: 'feat', verifyResolved: ['src/a.ts'] });
  assert.ok(!r.ok && /Conflict markers are still in src\/a\.ts/.test(r.error));
  assert.ok(!left.calls.some((c) => c.startsWith('push')));
  const unfinished = await ws([[/status --porcelain/, { stdout: 'UU src/a.ts' }]]).w.publish({ repo: 'acme/widgets', cwd: wt, branch: 'feat', continueBranch: 'feat', verifyResolved: ['src/a.ts'] });
  assert.ok(!unfinished.ok && /uncommitted/.test(unfinished.error), 'a merge left half done is not pushed');
});
test('discarding removes a checkout and branch only when the run left nothing in them', async () => {
  const req = { repo: 'acme/widgets', cwd: '/work/r1', branch: 'jidoka/7-x' };
  const base: [RegExp, { stdout?: string }][] = [[/symbolic-ref/, { stdout: 'origin/main' }]];
  const empty = ws([...base, [/rev-list/, { stdout: '0\n' }], [/worktree remove/, {}], [/branch -D/, {}]]);
  assert.equal(await empty.w.discard(req), true);
  assert.ok(empty.calls.includes('rev-list --count origin/main..refs/heads/jidoka/7-x'));
  assert.ok(empty.calls.includes('worktree remove /work/r1'), 'never forced, so git refuses when files were changed');
  const commits = ws([...base, [/rev-list/, { stdout: '2\n' }], [/worktree remove/, {}], [/branch -D/, {}]]);
  assert.equal(await commits.w.discard(req), false);
  const dirty = ws([...base, [/rev-list/, { stdout: '0\n' }], [/branch -D/, {}]]);
  assert.equal(await dirty.w.discard(req), false);
  const unknown = ws([...base, [/worktree remove/, {}], [/branch -D/, {}]]);
  assert.equal(await unknown.w.discard(req), false);
  for (const t of [commits, dirty, unknown]) assert.ok(!t.calls.some((c) => c.startsWith('branch -D')));
});
test('a continued build gets its old checkout back as it was, and only while it is still on that branch', async () => {
  const req = { runId: 'r2', kind: 'implement' as const, repo: 'acme/widgets', existing: { cwd: '/work/r1', branch: 'jidoka/7-x' } };
  const t = ws([[/symbolic-ref --short HEAD/, { stdout: 'jidoka/7-x\n' }], [/symbolic-ref/, { stdout: 'origin/main' }]]);
  assert.deepEqual(await t.w.prepare(req), { ok: true, cwd: '/work/r1', notes: [], branch: 'jidoka/7-x', baseBranch: 'main' });
  assert.ok(!t.calls.some((c) => /worktree|checkout|reset|fetch/.test(c)), 'nothing in it is touched');
  for (const head of [{ code: 128 }, { stdout: 'something-else\n' }]) {
    const r = await ws([[/symbolic-ref --short HEAD/, head]]).w.prepare(req);
    assert.ok(!r.ok && /Start over/.test(r.error));
  }
});
test('commits added to a branch are reported with the files they changed, read before the push', async () => {
  const req = { repo: 'acme/widgets', cwd: '/work/r', branch: 'feat', continueBranch: 'feat' };
  const rules: [RegExp, { code?: number; stdout?: string }][] = [[/status --porcelain/, {}], [/rev-list --count/, { stdout: '1\n' }], [/^push/, {}]];
  const t = ws([...rules, [/^diff --name-only origin\/feat HEAD/, { stdout: 'src/a.ts\ntest/a.test.ts\n' }]]);
  const p = await t.w.publish(req);
  assert.deepEqual(p.ok && p.files, ['src/a.ts', 'test/a.test.ts']);
  assert.ok(t.calls.findIndex((c) => c.startsWith('diff')) < t.calls.findIndex((c) => c.startsWith('push')));
  const unknown = await ws(rules).w.publish(req);
  assert.ok(unknown.ok && unknown.files === undefined, 'not being able to list them is not an empty list');
});
