import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, expandPaths, normalizeSettings, productsForTicket, resolveNamedPaths, ticketSources, validateSettings, type Product } from '../src/index.js';

const shop: Product = { name: 'Shop', project: 'DEMO', components: ['Checkout', 'Basket'], repos: ['acme/shop', 'acme/shop-ui'] };
const reports: Product = { name: 'Reports', project: 'DEMO', components: ['Reports'], repos: ['acme/reports'] };
const rest: Product = { name: 'Everything else', project: 'DEMO', repos: ['acme/misc'] };
const names = (p: Product[]) => p.map((x) => x.name);

test('a ticket belongs to the product sharing a component with it, whatever the capitals', () => {
  assert.deepEqual(names(productsForTicket([shop, reports, rest], { key: 'DEMO-1', components: ['basket'] })), ['Shop']);
  assert.deepEqual(names(productsForTicket([shop, reports], { key: 'DEMO-1', components: ['Reports', 'Checkout'] })), ['Shop', 'Reports']);
});
test('a ticket no component claims goes to the whole-project product, or to none, never to the first listed', () => {
  assert.deepEqual(names(productsForTicket([shop, rest], { key: 'DEMO-1', components: ['Search'] })), ['Everything else']);
  assert.deepEqual(productsForTicket([shop, reports], { key: 'DEMO-1', components: [] }), []);
  assert.deepEqual(productsForTicket([rest], { key: 'OTHER-1', components: [] }), []);
  assert.deepEqual(productsForTicket([rest], { key: 'acme/misc#1', components: [] }), []);
  assert.deepEqual(productsForTicket(undefined, { key: 'DEMO-1', components: [] }), []);
});

test('what can be listed: products, and each project unless a product already covers it all', () => {
  const jira = { baseUrl: 'https://example.atlassian.net', email: 'me@example.com', projectKeys: ['DEMO'] };
  const ids = (products: Product[]) => ticketSources({ jira, products }).map((s) => s.id);
  assert.deepEqual(ids([]), ['DEMO']);
  assert.deepEqual(ids([shop]), ['product:Shop', 'DEMO']);
  assert.deepEqual(ticketSources({ jira: { ...jira, projectKeys: ['DEMO', 'OTHER'] }, products: [rest] }).map((s) => s.id), ['product:Everything else', 'OTHER']);
  assert.deepEqual(ids([shop, rest]), ['product:Shop', 'product:Everything else']);
  assert.deepEqual(ticketSources({ jira, products: [shop] })[0]!.components, ['Checkout', 'Basket']);
  assert.deepEqual(ticketSources({ products: [shop] }), [], 'without a Jira connection there is nothing to list from');
});

const files = new Map([['acme/shop', ['src/cart/total.ts', 'README.md']], ['acme/shop-ui', ['ui/cart.tsx', 'ui/app.tsx']], ['acme/misc', ['tools/sync.py']]]);
test('paths: the repository holding most of them is the ticket\'s own, and leading folders may be left off', () => {
  assert.deepEqual(resolveNamedPaths(['cart/total.ts', './src/cart/total.ts'], ['acme/shop', 'acme/shop-ui'], files), { missing: [], onlyElsewhere: [] });
  assert.deepEqual(resolveNamedPaths(['cart.tsx', 'app.tsx', 'total.ts'], ['acme/shop', 'acme/shop-ui'], files), { missing: [], onlyElsewhere: ['total.ts'] });
});
test('paths: one outside the product is elsewhere, one nowhere is missing, and part of a name is not a match', () => {
  assert.deepEqual(resolveNamedPaths(['tools/sync.py', 'otal.ts'], ['acme/shop'], files), { missing: ['otal.ts'], onlyElsewhere: ['tools/sync.py'] });
});
test('paths: a repository that could not be read is never taken to mean the file does not exist', () => {
  const partly = new Map<string, string[] | undefined>([['acme/shop', ['a.ts']], ['acme/misc', undefined]]);
  assert.equal(resolveNamedPaths(['b.ts'], ['acme/shop'], partly), undefined);
  assert.deepEqual(resolveNamedPaths(['a.ts'], ['acme/shop'], partly), { missing: [], onlyElsewhere: [] });
  assert.equal(resolveNamedPaths(['a.ts'], ['acme/misc'], partly), undefined);
  assert.equal(resolveNamedPaths(['a.ts'], [], files), undefined);
});

const repos = { 'acme/shop': '~/code/shop', 'acme/shop-ui': '~/code/shop-ui', 'acme/reports': '~/code/reports' };
test('settings: products are tidied, and what cannot be used is reported', () => {
  const r = normalizeSettings({ repos, products: [
    { name: ' Shop ', project: 'demo', components: ['Checkout', ' ', 'Checkout', 4], repos: ['acme/shop', 'acme/gone'] },
    { name: 'No project' }, { project: 'DEMO' }, 'x',
  ] });
  assert.deepEqual(r.settings.products, [{ name: 'Shop', project: 'DEMO', components: ['Checkout'], repos: ['acme/shop'] }]);
  assert.equal(r.problems.length, 4);
  assert.match(r.problems[0]!, /acme\/gone/);
  for (const none of [undefined, [], 'x']) assert.equal(normalizeSettings({ products: none }).settings.products, undefined);
});
test('settings: two products with one name, or a malformed project key, stop a save', () => {
  const v = (products: Product[]) => validateSettings({ ...DEFAULT_SETTINGS, repos, products });
  assert.deepEqual(v([shop, reports]), []);
  assert.match(v([shop, { ...reports, name: 'shop' }])[0]!, /twice/);
  assert.match(v([{ ...shop, project: 'MY PROJECT' }])[0]!, /key/);
});
test('settings: ~ is the home folder, only at the start, and the settings themselves keep it', () => {
  const s = { ...DEFAULT_SETTINGS, repos: { 'a/b': '~/code/b', 'a/c': 'C:\\code\\~c', 'a/d': '~other/d' }, workRoot: '~' };
  assert.deepEqual(expandPaths(s, '/home/me').repos, { 'a/b': '/home/me/code/b', 'a/c': 'C:\\code\\~c', 'a/d': '~other/d' });
  assert.equal(expandPaths(s, '/home/me').workRoot, '/home/me');
  assert.equal(s.repos['a/b'], '~/code/b');
});
