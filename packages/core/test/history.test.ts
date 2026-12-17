import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runHistory } from '../src/history.js';
import type { Run } from '../src/model.js';

const run = (over: Partial<Run> = {}): Run => ({ id: 'r1', workItemId: 'w1', kind: 'implement', status: 'complete', startedAt: '2026-01-01T10:00:00.000Z', ...over });
const one = (over: Partial<Run>) => runHistory([run(over)])[0]!;

test('every run is listed, newest first, without reordering the caller\'s list', () => {
  const runs = [run({ id: 'a' }), run({ id: 'c', kind: 'review', startedAt: '2026-01-03T10:00:00.000Z' }), run({ id: 'b', startedAt: '2026-01-02T10:00:00.000Z' })];
  assert.deepEqual(runHistory(runs).map((r) => r.id), ['c', 'b', 'a']);
  assert.deepEqual(runs.map((r) => r.id), ['a', 'c', 'b']);
});

test('duration and cost are counted from the record, and left out when they were never recorded (A4)', () => {
  const full = one({ finishedAt: '2026-01-01T10:04:30.000Z', exitCode: 0, reason: 'success', usage: { costUsd: 1.2 } });
  assert.equal(full.durationMs, 270_000);
  assert.equal(full.costUsd, 1.2);
  const bare = one({ status: 'running' });
  assert.ok(!('durationMs' in bare) && !('costUsd' in bare));
});

test('a run settled when the app came back does not claim the days the app was closed as its length (A4)', () => {
  const back = '2026-01-04T10:00:00.000Z';
  assert.equal(one({ status: 'failed', reason: 'crashed', finishedAt: back }).durationMs, undefined);
  assert.equal(one({ status: 'complete', reason: 'success', finishedAt: back }).durationMs, undefined);
});

test('a stopped run, and a merge that needed no agent, have no exit code but did end when they say', () => {
  const finishedAt = '2026-01-01T10:00:05.000Z';
  assert.equal(one({ status: 'stopped', reason: 'signalled', finishedAt }).durationMs, 5000);
  assert.equal(one({ kind: 'resolve_conflicts', finishedAt }).durationMs, 5000);
});

test('the branch is where the work landed, and the pull request only the one the run recorded (A3, C1)', () => {
  const r = one({ branch: 'jidoka/1-x', effectiveBranch: 'jidoka/1-x-2', prUrl: 'https://github.com/acme/widgets/pull/4' });
  assert.equal(r.branch, 'jidoka/1-x-2');
  assert.equal(r.prUrl, 'https://github.com/acme/widgets/pull/4');
  assert.ok(!('prUrl' in one({ kind: 'review', branch: 'feat/x' })));
});

test('only a failed run the person has not opened asks for attention', () => {
  const finishedAt = '2026-01-01T10:10:00.000Z';
  assert.equal(one({ status: 'failed', finishedAt }).unopenedFailure, true);
  assert.equal(one({ status: 'failed', finishedAt, openedAt: '2026-01-01T11:00:00.000Z' }).unopenedFailure, false);
  for (const status of ['running', 'complete', 'blocked', 'stopped'] as const) assert.equal(one({ status, finishedAt }).unopenedFailure, false, status);
});

test('looking at a run while it works is not having seen it fail', () => {
  assert.equal(one({ status: 'failed', finishedAt: '2026-01-01T10:10:00.000Z', openedAt: '2026-01-01T10:05:00.000Z' }).unopenedFailure, true);
});

test('a failure is explained in the run\'s own words, or by the reason it reported, each worded differently (A1)', () => {
  assert.equal(one({ status: 'failed', reason: 'error', findings: 'spawn claude ENOENT' }).failure, 'spawn claude ENOENT');
  assert.match(one({ status: 'failed', reason: 'turn_limit', findings: '' }).failure!, /out of turns/);
  assert.match(one({ status: 'failed', reason: 'crashed' }).failure!, /without saying why/);
  assert.ok(!('failure' in one({ status: 'complete', findings: 'Done.' })));
});
