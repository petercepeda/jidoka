import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { SqliteStore } from '../src/store.js';
import type { Run } from '../src/model.js';
import { FakeTicketProvider } from '../src/tickets.js';
import { seedWork } from './fixtures/sample-work.js';

const now = '2026-01-01T00:00:00.000Z';

function seed() {
  const store = SqliteStore.open(':memory:');
  const item = store.createWorkItem({ id: 'w1', title: 'Add export', ticket: { provider: 'fake', key: 'APP-1' }, createdAt: now });
  return { store, item };
}

function run(over: Partial<Run> = {}): Run {
  return { id: 'r1', workItemId: 'w1', kind: 'implement', status: 'running', startedAt: now, ...over };
}

test('a work item round-trips and can be found by its ticket', () => {
  const { store, item } = seed();
  assert.equal(item.planState, 'none');
  assert.deepEqual(store.findWorkItemByTicket('fake', 'APP-1')?.id, 'w1');
  assert.equal(store.findWorkItemByTicket('fake', 'APP-2'), undefined);
});

test('two work items cannot claim the same ticket, so a ticket has one thread', () => {
  const { store } = seed();
  assert.throws(() => store.createWorkItem({ id: 'w2', title: 'dup', ticket: { provider: 'fake', key: 'APP-1' }, createdAt: now }));
});

test('a work item can leave the inbox with everything kept, and a run on it brings it back', () => {
  const { store } = seed();
  assert.equal('hidden' in store.getWorkItem('w1')!, false);
  store.insertRun(run({ status: 'complete' }));
  store.setHidden('w1', true);
  assert.equal(store.getWorkItem('w1')!.hidden, true);
  assert.equal(store.runsForWorkItem('w1').length, 1);
  store.insertRun(run({ id: 'r2' }));
  assert.equal('hidden' in store.getWorkItem('w1')!, false);
});

test('plan approval is recorded on the work item, not inferred from a prompt (B3)', () => {
  const { store } = seed();
  store.setPlanState('w1', 'awaiting_approval');
  assert.equal(store.getWorkItem('w1')?.planState, 'awaiting_approval');
});

test('a run that recorded nothing has no usage rather than zero (A4)', () => {
  const { store } = seed();
  store.insertRun(run());
  assert.equal(store.getRun('r1')?.usage, undefined);
  store.updateRun('r1', { usage: { costUsd: 0.5, turns: 3 } });
  assert.deepEqual(store.getRun('r1')?.usage, { costUsd: 0.5, turns: 3 });
});

test('updating a run patches only what is named', () => {
  const { store } = seed();
  store.insertRun(run({ branch: 'feat/x', repo: '/r' }));
  const u = store.updateRun('r1', { status: 'complete', reason: 'success', finishedAt: now });
  assert.equal(u.status, 'complete');
  assert.equal(u.branch, 'feat/x');
  assert.equal(u.reason, 'success');
});

test('when a run was opened is kept, so a seen failure stays seen after a restart', () => {
  const { store } = seed();
  store.insertRun(run({ status: 'failed' }));
  assert.equal(store.getRun('r1')?.openedAt, undefined);
  store.updateRun('r1', { openedAt: now });
  assert.equal(store.getRun('r1')?.openedAt, now);
});

test('an unknown run field is rejected loudly instead of silently dropped', () => {
  const { store } = seed();
  store.insertRun(run());
  assert.throws(() => store.updateRun('r1', { bogus: 1 } as never), /unknown field/);
});

test('a failed transaction leaves nothing behind', () => {
  const { store } = seed();
  assert.throws(() =>
    store.transaction(() => {
      store.insertRun(run({ id: 'rA' }));
      throw new Error('boom');
    }),
  );
  assert.equal(store.getRun('rA'), undefined);
});

test('nested transactions join the outer one and roll back together', () => {
  const { store } = seed();
  assert.throws(() =>
    store.transaction(() => {
      store.insertRun(run({ id: 'rB' }));
      store.updateRun('rB', { status: 'failed' });
      throw new Error('boom');
    }),
  );
  assert.equal(store.getRun('rB'), undefined);
});

test('runs list in start order and can be filtered by status', () => {
  const { store } = seed();
  store.insertRun(run({ id: 'r2', startedAt: '2026-01-02T00:00:00.000Z', status: 'complete' }));
  store.insertRun(run({ id: 'r1', startedAt: '2026-01-01T00:00:00.000Z' }));
  assert.deepEqual(store.runsForWorkItem('w1').map((r) => r.id), ['r1', 'r2']);
  assert.deepEqual(store.listRuns({ status: 'running' }).map((r) => r.id), ['r1']);
});

test('drafts belong to a work item and keep their status', () => {
  const { store } = seed();
  store.insertDraft({ id: 'd1', workItemId: 'w1', kind: 'review', body: 'x', status: 'draft', createdAt: now });
  store.setDraftStatus('d1', 'submitted');
  assert.equal(store.draftsForWorkItem('w1')[0]?.status, 'submitted');
});

test('the fake ticket provider skips nothing and fails on demand, for exercising partial failure (H3)', async () => {
  const p = new FakeTicketProvider();
  p.failSubtaskAt = 2;
  assert.equal((await p.createSubtask('APP-1', 'a', '')).ok, true);
  assert.equal((await p.createSubtask('APP-1', 'b', '')).ok, false);
  assert.deepEqual(await p.listSubtaskTitles('APP-1'), ['a']);
});

test('opening an older store clears the sample work it was loaded with, and nothing else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jidoka-store-'));
  const file = path.join(dir, 'jidoka.db');
  try {
    const old = SqliteStore.open(file);
    seedWork(old);
    // Real work that looks like sample work: the same kind of key, and the same kind of titles.
    old.createWorkItem({ id: 'wi_real', title: 'Add CSV export to the reports page', ticket: { provider: 'jira', key: 'DEMO-101' }, createdAt: now });
    old.insertRun(run({ id: 'run_real', workItemId: 'wi_real' }));
    old.insertDraft({ id: 'dr_real', workItemId: 'wi_real', runId: 'run_real', kind: 'note', body: 'x', status: 'draft', createdAt: now });
    old.insertRun(run({ id: 'run_on_sample', workItemId: 'w2' }));
    old.close();
    const db = new DatabaseSync(file);
    db.exec('DELETE FROM schema_version WHERE version > 4; ALTER TABLE work_items DROP COLUMN hidden');
    db.close();

    const store = SqliteStore.open(file);
    assert.deepEqual(store.listWorkItems().map((w) => w.id).sort(), ['w2', 'wi_real'], 'a sample item with a run of its own is kept');
    assert.deepEqual(store.listRuns().map((r) => r.id).sort(), ['r3', 'run_on_sample', 'run_real']);
    assert.equal(store.getDraft('d1'), undefined);
    assert.equal(store.getDraft('dr_real')?.body, 'x');
    store.close();
    const again = SqliteStore.open(file);
    assert.equal(again.listWorkItems().length, 2);
    again.close();
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
