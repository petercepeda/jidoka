import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeTicketProvider, createSubtasks, planSubtasks, stripProposalHeadings } from '../src/index.js';

const items = ['A', 'B', 'C'].map((title) => ({ title, markdown: title + ' body' }));

test('planSubtasks skips existing titles (case and spacing insensitive) and duplicates within the list', () => {
  const p = planSubtasks(['  a  '], [...items, { title: 'b', markdown: '' }]);
  assert.deepEqual(p.toCreate.map((i) => i.title), ['B', 'C']);
  assert.deepEqual(p.skipped, ['A', 'b']);
});
test('planSubtasks caps per click and reports what was held back', () => {
  const p = planSubtasks([], items, 2);
  assert.equal(p.toCreate.length, 2);
  assert.deepEqual(p.deferred.map((i) => i.title), ['C']);
});
test('retry after a partial failure completes the list instead of duplicating its front (H3)', async () => {
  const f = new FakeTicketProvider();
  f.failSubtaskAt = 2;
  const first = await createSubtasks(f, 'K-1', items);
  assert.deepEqual(first.created, ['A']);
  assert.equal(first.failed?.title, 'B');
  assert.equal(first.created.length + (first.failed ? 1 : 0), 2, 'stopped at the first failure; C was not attempted');
  f.failSubtaskAt = undefined;
  const second = await createSubtasks(f, 'K-1', items);
  assert.deepEqual(second.created, ['B', 'C']);
  assert.deepEqual(second.skipped, ['A']);
  assert.deepEqual(await f.listSubtaskTitles('K-1'), ['A', 'B', 'C']);
});
test('stripProposalHeadings drops the proposal title and a bare Summary heading only', () => {
  assert.equal(stripProposalHeadings('# KEY-1 Title\n\n## Summary\n\nBody\n\n## Summary of risks\n\nMore'), 'Body\n\n## Summary of risks\n\nMore');
  assert.equal(stripProposalHeadings('Body only'), 'Body only');
});
