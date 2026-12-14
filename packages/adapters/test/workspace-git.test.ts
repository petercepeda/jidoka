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
