import { test } from 'node:test';
import assert from 'node:assert/strict';
import { auditTicket, buildRubric, groupBacklog, joinSources, locatePaths, namedFiles, newPaths, resolveNamedPaths, searchTickets, type Attention, type InboxRow, type Ticket } from '../src/index.js';

const t = (n: number, score?: number, extra: { assignee?: string; product?: string } = {}) => ({
  key: `DEMO-${n}`, title: `Ticket ${n}`, ...extra,
  readiness: score === undefined ? {} : { score, grade: score >= 85 ? 'ready' as const : score >= 60 ? 'needs_pass' as const : 'not_ready' as const },
});
const row = (n: number, attention: Attention): InboxRow => ({ id: `i${n}`, title: '', ticketKey: `DEMO-${n}`, attention, reason: '', planState: 'none', runCount: 1, series: [], pendingDrafts: 0, updatedAt: '' });
const shape = (g: ReturnType<typeof groupBacklog>) => g.map((x) => [x.group, x.tickets.map((y) => y.key.slice(5)).join()]);

test('the backlog is grouped by what to do next, and the inbox decides for tickets already worked on', () => {
  const tickets = [t(1, 90), t(2, 70), t(3, 95), t(4, 95), t(5, 95), t(6, 30), t(7, 95)];
  const inbox = [row(4, 'needs_decision'), row(6, 'failed'), row(5, 'running'), row(2, 'idle'), row(7, 'done')];
  assert.deepEqual(shape(groupBacklog(tickets, inbox)), [['waiting', '4,6'], ['running', '5'], ['ready', '3,1'], ['needs_work', '2'], ['under_way', '7']]);
});
test('what needs work starts with the nearly ready and ends with what could not be scored; empty groups are left out (G3)', () => {
  assert.deepEqual(shape(groupBacklog([t(1), t(2, 20), t(3, 80)], [])), [['needs_work', '3,2,1']]);
  assert.deepEqual(groupBacklog([], [row(1, 'running')]), [], 'an inbox item that is not an open ticket here is not added');
});
test('waiting tickets keep the order the inbox gives them', () => {
  assert.deepEqual(shape(groupBacklog([t(1, 90), t(2, 90)], [row(2, 'needs_decision'), row(1, 'failed')])), [['waiting', '2,1']]);
});
test('tickets a batch has yet to reach count as being worked on, after the running ones and in the order of the queue', () => {
  const g = groupBacklog([t(1, 90), t(2, 20), t(3, 50), t(4, 90)], [row(4, 'running'), row(2, 'failed')], ['DEMO-3', 'DEMO-2']);
  assert.deepEqual(shape(g), [['running', '4,3,2'], ['ready', '1']]);
});
test('a ticket removed from the inbox waits for nobody, but one already built is still under way', () => {
  const off = (n: number, a: Attention) => ({ ...row(n, a), hidden: true as const });
  const g = groupBacklog([t(1, 90), t(2, 20), t(3, 90), t(4, 90)], [off(1, 'needs_decision'), off(2, 'failed'), off(3, 'done'), off(4, 'idle')]);
  assert.deepEqual(shape(g), [['ready', '1,4'], ['needs_work', '2'], ['under_way', '3']]);
});

test('search finds every word, in any order, across key, title, person and product', () => {
  const list = [t(1, 90, { assignee: 'Sam Lee', product: 'Shop' }), t(12, 90, { product: 'Reports' })];
  const keys = (s: string) => searchTickets(list, s).map((x) => x.key);
  assert.deepEqual(keys('shop sam'), ['DEMO-1']);
  assert.deepEqual(keys('demo-12'), ['DEMO-12']);
  assert.deepEqual(keys('  '), ['DEMO-1', 'DEMO-12']);
  assert.deepEqual(keys('sam reports'), []);
});

test('several sources: a shared ticket and a shared epic count once, and one that failed is named, not taken as empty', () => {
  const r = joinSources([
    { label: 'Shop', items: [t(1), t(2)], skipped: ['DEMO-9'], more: true },
    { label: 'DEMO (Jira)', items: [t(2), t(3)], skipped: ['DEMO-9', 'DEMO-10'], more: false },
    { label: 'Reports', error: 'no access' },
  ]);
  assert.deepEqual([r.items.map((x) => x.key), r.skipped, r.more, r.failed], [['DEMO-1', 'DEMO-2', 'DEMO-3'], 2, ['Shop'], [{ label: 'Reports', error: 'no access' }]]);
});

const files = new Map([['acme/shop', ['src/OldOrders.java', 'src/cart.ts']], ['acme/reports', ['src/report.ts']]]);
test('files: only wording right beside a path says it is to be created', () => {
  const fresh = (s: string) => [...newPaths(s)];
  assert.deepEqual(fresh('Replace `OldOrders.java` with `OrdersV2.java`, a new controller.'), ['OrdersV2.java']);
  assert.deepEqual(fresh('Create src/tax.ts and add a unit test in src/tax.test.ts'), ['src/tax.ts', 'src/tax.test.ts']);
  assert.deepEqual(fresh('src/tax.ts (new) holds the rate'), ['src/tax.ts']);
  assert.deepEqual(fresh('Add logging to src/cart.ts. The renewed src/b.ts is fine, and so is src/c.ts, the old one.'), []);
});
test('files: each is found, in another repository, to be created, or missing', () => {
  const text = 'Change src/cart.ts and src/report.ts, add src/tax.ts, and fix src/gone.ts.';
  const located = locatePaths(['src/cart.ts', 'src/report.ts', 'src/tax.ts', 'src/gone.ts'], ['acme/shop'], files)!;
  assert.deepEqual(namedFiles(text, located), [
    { path: 'src/cart.ts', state: 'found', repo: 'acme/shop' }, { path: 'src/report.ts', state: 'elsewhere', repo: 'acme/reports' },
    { path: 'src/tax.ts', state: 'new' }, { path: 'src/gone.ts', state: 'missing' },
  ]);
});
test('a ticket is not marked down for naming a file it asks for, and one naming nothing else is unanswered (G3)', () => {
  const check = (description: string) => {
    const ticket: Ticket = { key: 'DEMO-1', title: 'Orders', description, type: 'task', components: [], labels: [], links: [], fetched: [] };
    const r = auditTicket(ticket, buildRubric().checks, { resolvePaths: (p) => resolveNamedPaths(p, ['acme/shop'], files) }).results.find((x) => x.id === 'anchors-resolve')!;
    return [r.status, r.detail];
  };
  assert.deepEqual(check('Replace `OldOrders.java` with `OrdersV2.java`, a new controller.'), ['pass', undefined]);
  assert.deepEqual(check('Create src/tax.ts.'), ['skipped', 'every file named is one to create']);
  assert.deepEqual(check('Create src/tax.ts and change src/gone.ts.'), ['fail', 'not found: src/gone.ts']);
});
