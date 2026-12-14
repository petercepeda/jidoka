import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunGuard, isProse, parseStream, resolvePermissionMode, transcriptFacts } from '../src/index.js';

test('permission fallback steps down and says so; it never silently weakens (A7)', () => {
  assert.deepEqual(resolvePermissionMode('acceptEdits', ['acceptEdits', 'default']), { mode: 'acceptEdits' });
  const r = resolvePermissionMode('bypassPermissions', ['default', 'plan']);
  assert.ok('mode' in r && r.mode === 'default' && /instead/.test(r.note ?? ''));
  assert.ok('refused' in resolvePermissionMode('acceptEdits', []));
});
test('only prose kinds are read-only', () => {
  assert.ok(isProse('spike') && isProse('refine') && isProse('decompose'));
  assert.ok(!isProse('implement') && !isProse('review'));
});
test('transcript facts come from the run\'s own init event, not from seeded user events (A3)', () => {
  const ev = parseStream([
    JSON.stringify({ type: 'user', cwd: '/seeded/prompt', session_id: 'WRONG' }),
    JSON.stringify({ type: 'system', subtype: 'init', cwd: '/work/checkout', session_id: 's1' }),
  ].join('\n'));
  assert.deepEqual(transcriptFacts(ev), { sessionId: 's1', cwd: '/work/checkout' });
  assert.deepEqual(transcriptFacts([]), {});
});
test('RunGuard refuses a duplicate for the same item and kind, allows others, and releases', () => {
  const g = new RunGuard();
  assert.ok(g.tryAcquire('w1', 'implement'));
  assert.ok(!g.tryAcquire('w1', 'implement'));
  assert.ok(g.tryAcquire('w1', 'spike') && g.tryAcquire('w2', 'implement'));
  g.release('w1', 'implement');
  assert.ok(g.tryAcquire('w1', 'implement'));
});
