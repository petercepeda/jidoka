import { test } from 'node:test';
import assert from 'node:assert/strict';
import { flagOffDiff, parseDiffLines, type ReviewDraftContent } from '../src/index.js';

const diff = [
  'diff --git a/src/a.ts b/src/a.ts', 'index 1..2 100644', '--- a/src/a.ts', '+++ b/src/a.ts',
  '@@ -10,3 +10,4 @@ fn', ' ctx', '-old', '+new1', '+new2', ' ctx2',
  '@@ -40 +41 @@', '-x', '+y',
  'diff --git a/gone.ts b/gone.ts', '--- a/gone.ts', '+++ /dev/null', '@@ -1,2 +0,0 @@', '-a', '-b',
  'diff --git a/b.ts b/b.ts', '--- /dev/null', '+++ b/b.ts', '@@ -0,0 +1,2 @@', '+one', '+two', '\\ No newline at end of file', '',
].join('\n');

test('diff lines: changed lines and their context count, removed lines and other places do not', () => {
  const l = parseDiffLines(diff);
  assert.deepEqual([...l.get('src/a.ts')!], [10, 11, 12, 13, 41]);
  assert.deepEqual([...l.get('b.ts')!], [1, 2]);
  assert.ok(!l.has('gone.ts'), 'a deleted file has no new side');
});
test('a "+++"-looking added line inside a hunk is content, not a new file', () => {
  const l = parseDiffLines(['+++ b/f.ts', '@@ -1 +1,2 @@', ' a', '+++ not a header'].join('\n'));
  assert.deepEqual([...l.get('f.ts')!], [1, 2]);
});
test('comments outside the diff are left out, marked, and reported; the rest are untouched', () => {
  const c: ReviewDraftContent = { briefing: '', summary: '', comments: [
    { path: 'src/a.ts', line: 11, label: 'Nit', body: 'Nit: a.', included: true },
    { path: 'src/a.ts', line: 498, label: 'Nit', body: 'Nit: b.', included: true },
    { path: 'other.ts', line: 1, label: 'Issue', body: 'Issue: c.', included: true },
  ] };
  const notes = flagOffDiff(c, parseDiffLines(diff));
  assert.equal(notes.length, 2);
  assert.match(notes[0]!, /src\/a\.ts:498/);
  assert.deepEqual(c.comments.map((x) => [x.included, !!x.offDiff]), [[true, false], [false, true], [false, true]]);
});
