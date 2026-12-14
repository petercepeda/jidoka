import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compileGlob, parsePolicy, resolveSensitiveList, gradeRisk, POLICY_PATH, describeSource, type Lookup, type ChangedFile } from '../src/index.js';

const ref = { repo: 'acme/widgets', number: 1, url: 'x' };
const forgeWith = (r: Lookup<string>) => ({ readFileAtBase: async () => r });
const m = (p: string, path: string) => { const g = compileGlob(p); assert.ok(g.ok); return g.test(path); };
const f = (path: string, additions = 5, deletions = 0): ChangedFile => ({ path, additions, deletions });

test('glob: no slash matches at any depth', () => {
  assert.ok(m('*.lock', 'a/b/yarn.lock'));
  assert.ok(m('Dockerfile', 'svc/api/Dockerfile'));
  assert.ok(!m('Dockerfile', 'svc/Dockerfile.md'));
});
test('glob: trailing slash is a folder, with contents', () => {
  assert.ok(m('migrations/', 'migrations/001.sql'));
  assert.ok(m('db/migrate/', 'db/migrate/x/y.rb'));
  assert.ok(!m('migrations/', 'migrations.md'));
  assert.ok(!m('db/migrate/', 'other/db/migrate/x.rb'));
});
test('glob: braces, star and double star', () => {
  assert.ok(m('docker-compose*.{yml,yaml}', 'docker-compose.prod.yaml'));
  assert.ok(!m('src/*.ts', 'src/a/b.ts'));
  assert.ok(m('src/**/*.ts', 'src/a/b.ts'));
  assert.ok(m('.env*', 'apps/web/.env.local'));
});
test('glob: bad patterns are rejected with a reason', () => {
  for (const bad of ['', '{a,b', 'a}', '!x', '{a,{b}}']) assert.equal(compileGlob(bad).ok, false, bad);
});
test('policy: one bad entry is skipped and reported, the rest kept', () => {
  const r = parsePolicy('# team list\npayments/\n{oops\n  *.pem   # keys\n');
  assert.deepEqual(r.patterns, ['payments/', '*.pem']);
  assert.equal(r.skipped.length, 1);
  assert.equal(r.skipped[0]?.entry, '{oops');
});
test('list: found file is team policy, and says so', async () => {
  const l = await resolveSensitiveList(forgeWith({ kind: 'found', value: 'payments/\n' }), ref);
  assert.equal(l.source.kind, 'repo');
  assert.ok(l.matches('payments/charge.ts'));
  assert.ok(!l.matches('migrations/1.sql'), 'built-ins are not mixed into team policy');
});
test('list: absent and unavailable are different and never read as team policy', async () => {
  const a = await resolveSensitiveList(forgeWith({ kind: 'absent' }), ref);
  const u = await resolveSensitiveList(forgeWith({ kind: 'unavailable', error: 'timeout' }), ref);
  assert.deepEqual(a.source, { kind: 'builtin', reason: 'no-policy-file' });
  assert.equal(u.source.kind === 'builtin' && u.source.reason, 'lookup-failed');
  assert.match(describeSource(a.source), /no policy file/);
  assert.match(describeSource(u.source), /could not be checked/);
  assert.ok(a.matches('migrations/1.sql') && u.matches('.github/workflows/ci.yml'));
});
test('list: a policy with no usable entries falls back to built-in and reports it', async () => {
  const l = await resolveSensitiveList(forgeWith({ kind: 'found', value: '# nothing\n{bad\n' }), ref);
  assert.deepEqual(l.source, { kind: 'builtin', reason: 'policy-file-empty' });
  assert.equal(l.skipped.length, 1);
});
test('grade: small change to a sensitive path outranks a large docs change', async () => {
  const list = await resolveSensitiveList(forgeWith({ kind: 'found', value: 'payments/\n' }), ref);
  const small = gradeRisk([f('payments/charge.ts', 3), f('payments/charge.test.ts', 4)], list);
  const docs = gradeRisk([f('docs/a.md', 500), f('docs/b.md', 300)], list);
  assert.equal(small.grade, 'medium');
  assert.equal(docs.grade, 'low');
  assert.equal(docs.facts.sourceFilesChanged, 0);
});
test('grade: grade is the higher of likelihood and impact, from counted facts', async () => {
  const list = await resolveSensitiveList(forgeWith({ kind: 'absent' }), ref);
  const wide = gradeRisk(['a/x.ts', 'b/x.ts', 'c/x.ts', 'd/x.ts'].map((p) => f(p, 120)), list);
  assert.equal(wide.likelihood, 'high');
  assert.equal(wide.impact, 'low');
  assert.equal(wide.grade, 'high');
  assert.deepEqual(wide.facts.areas, ['a', 'b', 'c', 'd']);
  assert.match(wide.listSource, /built-in/);
});
test('grade: editing the policy file is always high, even when tiny', async () => {
  const list = await resolveSensitiveList(forgeWith({ kind: 'found', value: 'payments/\n' }), ref);
  const g = gradeRisk([f(POLICY_PATH, 1, 1), f('README.md', 1)], list);
  assert.equal(g.grade, 'high');
  assert.equal(g.impact, 'high');
  assert.ok(g.reasons.some((r) => r.includes('sensitive-path list')));
});
test('grade: skipped policy entries travel with the grade', async () => {
  const list = await resolveSensitiveList(forgeWith({ kind: 'found', value: 'ok/\n{bad\n' }), ref);
  assert.equal(gradeRisk([f('ok/a.ts')], list).skippedEntries.length, 1);
});
