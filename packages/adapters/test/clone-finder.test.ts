import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findClones, type FinderFs } from '../src/index.js';

const origin = (url: string) => `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n`;

/** A folder tree from a list of paths; a path ending in /.git/config holds the text given. */
function tree(files: Record<string, string>, dirs: string[] = []): FinderFs & { looked: string[] } {
  const all = new Set<string>(dirs);
  for (const f of Object.keys(files)) { const parts = f.split('/'); for (let i = 1; i < parts.length; i++) all.add(parts.slice(0, i).join('/')); }
  const looked: string[] = [];
  return {
    looked,
    folders: async (dir) => { looked.push(dir); return [...all].filter((d) => d.startsWith(dir + '/') && !d.slice(dir.length + 1).includes('/')).map((d) => d.slice(dir.length + 1)); },
    read: async (file) => files[file],
  };
}
const join = (a: string, b: string) => `${a}/${b}`;

test('clones of the person\'s GitHub are found, shallow ones first, with their folders', async () => {
  const fs = tree({
    'home/code/acme/shop/.git/config': origin('git@github.com:acme/shop.git'),
    'home/Projects/site/.git/config': origin('https://github.com/acme/site.git'),
    'home/Projects/other/.git/config': origin('git@gitlab.com:acme/other.git'),
    'home/Projects/notes/readme.md': '',
  });
  const r = await findClones({ roots: ['home'], fs, join });
  assert.deepEqual(r, { clones: [{ repo: 'acme/site', path: 'home/Projects/site' }, { repo: 'acme/shop', path: 'home/code/acme/shop' }], complete: true });
});

test('it never walks into a clone, a hidden folder, node_modules or the app\'s own checkouts', async () => {
  const fs = tree({
    'home/Projects/shop/.git/config': origin('git@github.com:acme/shop.git'),
    'home/Projects/shop/vendor/lib/.git/config': origin('git@github.com:acme/lib.git'),
    'home/.cache/x/.git/config': origin('git@github.com:acme/x.git'),
    'home/Projects/node_modules/y/.git/config': origin('git@github.com:acme/y.git'),
    'home/work/run-1/.git/config': origin('git@github.com:acme/shop.git'),
  });
  const r = await findClones({ roots: ['home'], fs, join, skip: ['home/work'] });
  assert.deepEqual(r.clones.map((c) => c.repo), ['acme/shop']);
  assert.ok(!fs.looked.some((d) => d.startsWith('home/Projects/shop')), 'the clone\'s own folders are not listed');
});

test('two clones of one repository are both offered, so the person picks the one they use', async () => {
  const fs = tree({ 'home/a/shop/.git/config': origin('git@github.com:acme/shop.git'), 'home/b/shop/.git/config': origin('https://github.com/acme/shop') });
  assert.equal((await findClones({ roots: ['home'], fs, join })).clones.length, 2);
});

test('only the GitHub in Settings counts', async () => {
  const fs = tree({ 'home/a/.git/config': origin('git@github.com:acme/a.git'), 'home/b/.git/config': origin('git@github.example.com:corp/b.git') });
  assert.deepEqual((await findClones({ roots: ['home'], fs, join, host: 'github.example.com' })).clones, [{ repo: 'corp/b', path: 'home/b' }]);
});

test('a huge home folder stops at the budget and says the search was not complete', async () => {
  const dirs = Array.from({ length: 50 }, (_, i) => `home/d${i}`);
  const fs = tree({ 'home/d49/.git/config': origin('git@github.com:acme/late.git') }, dirs);
  const r = await findClones({ roots: ['home'], fs, join, budget: 10 });
  assert.equal(r.complete, false);
  assert.deepEqual(r.clones, []);
});

test('nothing deeper than three levels is looked at', async () => {
  const fs = tree({ 'home/a/b/c/d/.git/config': origin('git@github.com:acme/deep.git'), 'home/a/b/c/.git/config': origin('git@github.com:acme/ok.git') });
  assert.deepEqual((await findClones({ roots: ['home'], fs, join })).clones.map((c) => c.repo), ['acme/ok']);
});
