import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readTail } from '../src/read-tail.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jidoka-tail-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));
const file = (name: string, text: string) => { const p = path.join(dir, name); fs.writeFileSync(p, text); return p; };

test('a small file is read whole', () => {
  assert.deepEqual(readTail(file('small', 'one\ntwo\n'), 100), { kind: 'found', value: { text: 'one\ntwo\n', truncated: false } });
  assert.deepEqual(readTail(file('empty', ''), 100), { kind: 'found', value: { text: '', truncated: false } });
});

test('a big file gives whole lines from its end and says there was more, even when the cut lands inside a character', () => {
  assert.deepEqual(readTail(file('big', 'éééééé\ntwo\nthree\n'), 13), { kind: 'found', value: { text: 'two\nthree\n', truncated: true } });
});

test('a last line longer than the limit is left out rather than shown torn', () => {
  assert.deepEqual(readTail(file('long', 'x'.repeat(50)), 10), { kind: 'found', value: { text: '', truncated: true } });
});

test('a missing file is absent; one that cannot be read is unavailable, not empty', () => {
  assert.deepEqual(readTail(path.join(dir, 'nope'), 10), { kind: 'absent' });
  assert.equal(readTail(dir, 10).kind, 'unavailable');
});
