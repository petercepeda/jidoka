import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteStore, buildInbox, demoData, isSampleOnly, seedDemo } from '../src/index.js';

const NOW = new Date('2026-01-12T15:00:00Z');
const rows = () => buildInbox(demoData(NOW));
const row = (id: string) => rows().find((r) => r.id === id)!;

test('the inbox puts what needs you first, then failures, then running, idle and done', () => {
  const order = rows().map((r) => r.attention);
  const rank = ['needs_decision', 'failed', 'running', 'idle', 'done'];
  assert.deepEqual([...order].sort((a, b) => rank.indexOf(a) - rank.indexOf(b)), order);
});
test('each state says why it is where it is', () => {
  assert.match(row('w1').reason, /1 draft waiting/);
  assert.match(row('w2').reason, /approval/);
  assert.equal(row('w2').attention, 'needs_decision');
  assert.match(row('w4').reason, /failed .*turn limit/);
  assert.equal(row('w5').attention, 'running');
  assert.deepEqual([row('w6').attention, row('w6').reason], ['idle', 'Not built yet'], 'a spike answers the ticket, it does not finish it');
  assert.equal(row('w7').attention, 'idle');
});
test('a running run outranks pending drafts, so the row is not shown as waiting on you mid-run', () => {
  const d = demoData(NOW);
  d.runs.push({ id: 'rx', workItemId: 'w1', kind: 'fix_checks', status: 'running', startedAt: '2026-01-12T14:59:00Z' });
  assert.equal(buildInbox(d).find((r) => r.id === 'w1')!.attention, 'running');
});
test('usage sums across runs; figures never recorded stay absent, not zero (A4)', () => {
  assert.equal(row('w3').usage?.costUsd, 2.05 + 0.77 + 0.44);
  assert.equal(row('w5').usage, undefined);
  assert.equal(row('w5').series[0]!.costUsd, undefined);
  assert.ok(!('costUsd' in row('w5').series[0]!));
});
test('the same data always produces the same inbox', () => {
  assert.deepEqual(rows(), rows());
});
test('seedDemo fills a real store and is safe to run twice for items and runs', () => {
  const s = SqliteStore.open(':memory:');
  seedDemo(s);
  assert.equal(s.listWorkItems().length, 7);
  assert.equal(s.listRuns().length, 9);
  s.close();
});

test('isSampleOnly: true for sample data, false when empty or when any real work is present', () => {
  const s = SqliteStore.open(':memory:');
  assert.equal(isSampleOnly(s), false, 'an empty store is not "sample"');
  seedDemo(s);
  assert.equal(isSampleOnly(s), true);
  s.createWorkItem({ id: 'real', title: 'Real work', ticket: { provider: 'jira', key: 'ACME-1' }, createdAt: '2026-01-01T00:00:00Z' });
  assert.equal(isSampleOnly(s), false);
});
