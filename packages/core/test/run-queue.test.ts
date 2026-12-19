import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RunQueue } from '../src/index.js';

const settle = () => new Promise((r) => setImmediate(r));
/** A queue whose jobs end when told to. Keys in `refuse` cannot start; keys in `broken` throw. */
function rig(opts: { refuse?: string[]; broken?: string[] } = {}) {
  const started: string[] = [], end = new Map<string, () => void>();
  let idle = 0;
  const q = new RunQueue<{ key: string }>({
    start: async ({ key }) => {
      started.push(key);
      if (opts.broken?.includes(key)) throw new Error('boom');
      if (opts.refuse?.includes(key)) return { ok: false, error: 'Choose a repository.' };
      return { ok: true, done: new Promise<void>((r) => end.set(key, r)) };
    },
    onIdle: () => { idle++; },
  });
  return { q, started, finish: async (k: string) => { end.get(k)!(); await settle(); }, idle: () => idle };
}
const jobs = (...keys: string[]) => keys.map((key) => ({ key }));

test('A5: a batch runs two at a time, in order, and says once when it is over', async () => {
  const r = rig();
  r.q.add(jobs('a', 'b', 'c'));
  assert.deepEqual(r.q.state(), { waiting: ['c'], starting: ['a', 'b'], failed: [] });
  await settle();
  assert.deepEqual([r.started, r.q.state().starting], [['a', 'b'], []], 'a started run is the inbox\'s to show');
  await r.finish('b');
  assert.deepEqual([r.started, r.idle()], [['a', 'b', 'c'], 0]);
  await r.finish('a'); await r.finish('c');
  assert.equal(r.idle(), 1);
});
test('a ticket that cannot start is named with the reason, and the rest go on; the next batch forgets it', async () => {
  const r = rig({ refuse: ['a'], broken: ['b'] });
  r.q.add(jobs('a', 'b', 'c'));
  await settle(); await settle();
  assert.deepEqual(r.q.state(), { waiting: [], starting: [], failed: [{ key: 'a', error: 'Choose a repository.' }, { key: 'b', error: 'boom' }] });
  assert.deepEqual(r.started, ['a', 'b', 'c']);
  r.q.add(jobs('d'));
  assert.deepEqual(r.q.state().failed, []);
});
test('A5: a ticket already waiting or running is not added twice', async () => {
  const r = rig();
  r.q.add(jobs('a', 'a', 'b', 'c'));
  await settle();
  r.q.add(jobs('a', 'c', 'd'));
  assert.deepEqual(r.q.state().waiting, ['c', 'd']);
});
test('clearing drops what has not started and leaves the running ones alone', async () => {
  const r = rig();
  r.q.add(jobs('a', 'b', 'c', 'd'));
  await settle();
  r.q.clear();
  await r.finish('a'); await r.finish('b');
  assert.deepEqual([r.started, r.q.state().waiting, r.idle()], [['a', 'b'], [], 1]);
});
