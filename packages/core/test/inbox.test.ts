import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SqliteStore, buildInbox } from '../src/index.js';
import { sampleWork, seedWork } from './fixtures/sample-work.js';

const NOW = new Date('2026-01-12T15:00:00Z');
const rows = () => buildInbox(sampleWork(NOW));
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
  const d = sampleWork(NOW);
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
test('the inbox reads the same from a store as from plain data', () => {
  const s = SqliteStore.open(':memory:');
  seedWork(s, NOW);
  const items = s.listWorkItems();
  assert.equal(items.length, 7);
  assert.equal(s.listRuns().length, 9);
  assert.deepEqual(buildInbox({ workItems: items, runs: s.listRuns(), drafts: items.flatMap((w) => s.draftsForWorkItem(w.id)) }), rows());
  s.close();
});
