import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PrWatcher, SqliteStore, buildInbox, gather, normalizeSettings, parsePullRequestRef, prChanges, prNeeds, runNotice, serializePlan,
  type Lookup, type PrNews, type Run,
} from '../src/index.js';

const calm: PrNews = { own: true, state: 'open', checks: 'passing', mergeable: 'mergeable' };
const T1 = '2026-01-01T10:00:00Z', T2 = '2026-01-01T11:00:00Z';

test('each change is told on the way in, and a state that lasts is not told again (A6)', () => {
  for (const [bad, change] of [
    [{ ...calm, checks: 'failing' }, 'checks_failed'], [{ ...calm, mergeable: 'conflicting' }, 'conflicts'],
    [{ ...calm, changesRequestedAt: T1 }, 'changes_requested'], [{ ...calm, waitingCommentAt: T1 }, 'comment'],
    [{ ...calm, state: 'merged' }, 'merged'], [{ ...calm, state: 'closed' }, 'closed'],
  ] as [PrNews, string][]) {
    assert.deepEqual(prChanges(calm, bad), [change]);
    assert.deepEqual(prChanges(bad, bad), [], `${change} is not repeated`);
  }
});
test('checks that fail again after a new push are news again, and a second comment is too', () => {
  assert.deepEqual(prChanges({ ...calm, checks: 'pending' }, { ...calm, checks: 'failing' }), ['checks_failed']);
  assert.deepEqual(prChanges({ ...calm, waitingCommentAt: T1 }, { ...calm, waitingCommentAt: T2 }), ['comment']);
  assert.deepEqual(prChanges({ ...calm, waitingCommentAt: T2 }, { ...calm, waitingCommentAt: T1 }), [], 'resolving the newest is not a new comment');
});
test('nothing is news at the first look, so adding old work does not set off a pile of notifications', () => {
  assert.deepEqual(prChanges(undefined, { ...calm, checks: 'failing', waitingCommentAt: T1 }), []);
});
test('someone else\'s pull request asks for the person only when their own comment was answered', () => {
  const theirs: PrNews = { own: false, state: 'open', checks: 'failing', mergeable: 'conflicting', changesRequestedAt: T1 };
  assert.deepEqual(prNeeds(theirs), []);
  assert.deepEqual(prChanges({ ...calm, own: false }, theirs), []);
  assert.deepEqual(prChanges(theirs, { ...theirs, state: 'merged' }), []);
  assert.deepEqual(prNeeds({ ...theirs, waitingCommentAt: T1 }), ['Someone answered your comment']);
  assert.deepEqual(prChanges(theirs, { ...theirs, waitingCommentAt: T1 }), ['comment']);
});

const run = (o: Partial<Run> = {}): Run => ({ id: 'r', workItemId: 'w', kind: 'implement', status: 'complete', startedAt: T1, ...o });
test('a run that ended says what it means for the person, and one they stopped says nothing', () => {
  const said = (o: Partial<Run>) => runNotice(run(o), { id: 'w', title: 't' })?.body;
  assert.match(said({ prUrl: 'u' })!, /draft pull request is open/);
  assert.match(said({})!, /without a pull request/);
  assert.match(said({ status: 'blocked', findings: serializePlan({ why: 'w', steps: ['s'], decisions: [] }) })!, /needs your approval/);
  assert.match(said({ status: 'failed', reason: 'turn_limit' })!, /ran out of turns/);
  assert.match(said({ status: 'failed', reason: 'error' })!, /failed/);
  assert.equal(said({ status: 'stopped' }), undefined);
  assert.match(said({ kind: 'fix_checks', findings: '{"fixes":{}}' })!, /worked through/);
  assert.match(said({ kind: 'fix_checks', findings: 'Could not push to feat.' })!, /could not deliver/, 'a push that failed is not called done');
});
test('a few notices are shown one by one, and a pile becomes one', () => {
  const n = (i: number) => ({ workItemId: `w${i}`, title: `Item ${i}`, body: 'Checks failed' });
  assert.equal(gather([n(1), n(2), n(3)]).length, 3);
  const [one, ...rest] = gather([1, 2, 3, 4].map(n));
  assert.equal(rest.length, 0);
  assert.match(one!.title, /4 work items/);
  assert.match(one!.body, /Item 1, Item 2/);
});

function setup(items = 1) {
  const store = SqliteStore.open(':memory:');
  const url = (i: number) => `https://github.com/acme/widgets/pull/${i}`;
  for (let i = 1; i <= items; i++) store.createWorkItem({ id: `w${i}`, title: `Item ${i}`, ticket: { provider: 'github', key: `acme/widgets#${i}`, url: url(i) }, createdAt: T1 });
  const answers = new Map<number, Lookup<PrNews>>();
  const asked: number[] = [];
  const make = () => new PrWatcher({
    store, now: () => new Date(T1), prRef: (id) => parsePullRequestRef(store.getWorkItem(id)!.ticket!.url!),
    forge: () => ({ prNews: async (ref) => { asked.push(ref.number); return answers.get(ref.number) ?? { kind: 'found', value: calm }; } }),
  });
  const row = (i = 1) => buildInbox({ workItems: store.listWorkItems(), runs: store.listRuns(), drafts: [], prs: store.listPrWatches() }).find((r) => r.id === `w${i}`)!;
  const now = (i: number, n: Partial<PrNews>) => answers.set(i, { kind: 'found', value: { ...calm, ...n } });
  return { store, answers, asked, make, row, now, url };
}

test('failing checks move the item to "needs you" and are told once, also across a restart', async () => {
  const t = setup();
  const w = t.make();
  assert.deepEqual((await w.sweep()).notices, []);
  t.now(1, { checks: 'failing' });
  const r = await w.sweep();
  assert.deepEqual(r.notices, [{ workItemId: 'w1', title: 'Item 1', body: 'Checks failed' }]);
  assert.equal(t.row().attention, 'needs_decision');
  assert.equal(t.row().reason, 'Checks are failing');
  assert.deepEqual(await t.make().sweep(), { notices: [], changed: false }, 'a restart remembers what was said');
});
test('a pull request the person removed from the inbox is not asked about', async () => {
  const t = setup(2);
  t.store.setHidden('w1', true);
  await t.make().sweep();
  assert.deepEqual(t.asked, [2]);
  assert.equal(t.row(1).hidden, true);
});
test('what changed while the app was closed is told when it opens', async () => {
  const t = setup();
  await t.make().sweep();
  t.now(1, { waitingCommentAt: T2 });
  assert.equal((await t.make().sweep()).notices.length, 1);
});
test('GitHub not answering changes nothing that was known, and is reported as that', async () => {
  const t = setup();
  t.now(1, { checks: 'failing' });
  const w = t.make();
  await w.sweep();
  t.answers.set(1, { kind: 'unavailable', error: 'offline' });
  assert.deepEqual(await w.sweep(), { notices: [], changed: false, error: 'offline' });
  assert.equal(t.row().reason, 'Checks are failing');
});
test('"unknown" while GitHub works out a merge does not announce the same conflict twice', async () => {
  const t = setup();
  const w = t.make();
  const told: number[] = [];
  for (const mergeable of ['mergeable', 'conflicting', 'unknown', 'conflicting'] as const) { t.now(1, { mergeable }); told.push((await w.sweep()).notices.length); }
  assert.deepEqual(told, [0, 1, 0, 0]);
});
test('a pull request a build just opened is news from its first look; one that was already there is not', async () => {
  const t = setup(2);
  t.store.insertRun(run({ workItemId: 'w1', prUrl: t.url(1), finishedAt: T2 }));
  for (const i of [1, 2]) t.now(i, { checks: 'failing' });
  assert.deepEqual((await t.make().sweep()).notices.map((n) => n.workItemId), ['w1']);
});
test('a merged pull request is done and is never asked about again; a closed one is asked about once per start', async () => {
  const t = setup(2);
  t.now(1, { state: 'merged' }); t.now(2, { state: 'closed' });
  const w = t.make();
  await w.sweep(); await w.sweep();
  assert.deepEqual([...t.asked].sort(), [1, 2]);
  assert.deepEqual([t.row(1).attention, t.row(1).reason, t.row(2).attention], ['done', 'Merged', 'done']);
  await t.make().sweep();
  assert.deepEqual([...t.asked].sort(), [1, 2, 2]);
});
test('two looks at once are one look, so nothing is told twice', async () => {
  const t = setup();
  const w = t.make();
  await w.sweep();
  t.now(1, { checks: 'failing' });
  const [a, b] = await Promise.all([w.sweep(), w.sweep()]);
  assert.equal(a, b);
  assert.equal(t.asked.length, 2);
});
test('a failed or running run is not hidden behind what the pull request needs', () => {
  const t = setup();
  t.store.savePrWatch({ ...calm, checks: 'failing', workItemId: 'w1', url: t.url(1) });
  t.store.insertRun(run({ workItemId: 'w1', status: 'failed', reason: 'error' }));
  assert.equal(t.row().attention, 'failed');
  t.store.insertRun(run({ id: 'r2', workItemId: 'w1', status: 'running', startedAt: T2 }));
  assert.equal(t.row().attention, 'running');
});
test('notifications are on unless turned off', () => {
  assert.equal(normalizeSettings({}).settings.notifications, undefined);
  assert.equal(normalizeSettings({ notifications: false }).settings.notifications, false);
  assert.equal(normalizeSettings({ notifications: 'no' }).settings.notifications, undefined);
});
