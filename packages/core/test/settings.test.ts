import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, allowedModesFor, normalizeSettings, validateSettings, type Settings } from '../src/index.js';

test('normalize: usable entries are kept, bad ones are dropped and reported, nothing throws', () => {
  const { settings, problems } = normalizeSettings({ repos: { 'acme/widgets': ' C:\\a ', 'bad name': 'x', 'acme/empty': '  ' }, claudePath: 'claude', ghPath: '  ', maxPermission: 'acceptEdits' });
  assert.deepEqual(settings, { repos: { 'acme/widgets': 'C:\\a' }, claudePath: 'claude', maxPermission: 'acceptEdits' });
  assert.equal(problems.length, 2);
  for (const junk of [null, undefined, 'x', 5, [], { repos: 3 }]) assert.deepEqual(normalizeSettings(junk).settings, DEFAULT_SETTINGS);
});
test('normalize: an older allowedModes list becomes its strongest valid mode', () => {
  assert.equal(normalizeSettings({ allowedModes: ['default', 'acceptEdits', 'nonsense'] }).settings.maxPermission, 'acceptEdits');
  assert.equal(normalizeSettings({ allowedModes: [] }).settings.maxPermission, 'bypassPermissions');
});
test('allowedModesFor: everything at or below the chosen level', () => {
  assert.deepEqual(allowedModesFor('acceptEdits'), ['plan', 'default', 'acceptEdits']);
  assert.deepEqual(allowedModesFor('plan'), ['plan']);
  assert.equal(allowedModesFor('bypassPermissions').length, 4);
});
test('validate: repository names, folders and the one-line disclosure', () => {
  assert.deepEqual(validateSettings({ ...DEFAULT_SETTINGS, repos: { 'acme/widgets': 'C:\\a' }, disclosure: 'Drafted by an agent.' }), []);
  assert.equal(validateSettings({ ...DEFAULT_SETTINGS, repos: { nope: 'x' } }).length, 1);
  assert.equal(validateSettings({ ...DEFAULT_SETTINGS, repos: { 'a/b': ' ' } }).length, 1);
  assert.equal(validateSettings({ ...DEFAULT_SETTINGS, disclosure: 'two\nlines' }).length, 1);
  assert.equal(validateSettings({ ...DEFAULT_SETTINGS, disclosure: 'x'.repeat(201) }).length, 1);
});
test('jira: the address is reduced to the site, project keys are capitalised (an older file holds just one), and an empty section is no section', () => {
  const j = (jira: unknown) => normalizeSettings({ jira }).settings.jira;
  assert.deepEqual(j({ baseUrl: 'https://example.atlassian.net/jira/your-work', email: ' me@example.com ', projectKey: 'demo', estimateField: '' }), { baseUrl: 'https://example.atlassian.net', email: 'me@example.com', projectKeys: ['DEMO'] });
  assert.deepEqual(j({ baseUrl: 'https://example.atlassian.net', email: 'me@example.com', projectKeys: ['demo', ' other ', 'DEMO', ''] })?.projectKeys, ['DEMO', 'OTHER'], 'several projects, each once');
  for (const none of [undefined, 'x', {}, { baseUrl: ' ', email: '' }]) assert.equal(j(none), undefined);
});
test('jira: a half-filled or malformed connection is named, not saved', () => {
  const v = (jira: Settings['jira']) => validateSettings({ ...DEFAULT_SETTINGS, ...(jira ? { jira } : {}) });
  const good = { baseUrl: 'https://example.atlassian.net', email: 'me@example.com' };
  assert.deepEqual(v(good), []);
  assert.deepEqual(v({ ...good, projectKeys: ['DEMO', 'OTHER'], estimateField: 'customfield_10016' }), []);
  assert.match(v({ ...good, baseUrl: 'http://example.atlassian.net' })[0]!, /https/);
  assert.match(v({ ...good, email: '' })[0]!, /email/);
  assert.match(v({ ...good, estimateField: 'Story Points' })[0]!, /customfield_/);
  assert.match(v({ ...good, projectKeys: ['DEMO', 'MY PROJECT'] })[0]!, /"MY PROJECT" is not a Jira project key/);
});
test('models: one per kind of run; blanks mean the default, and an unknown kind is reported', () => {
  const r = normalizeSettings({ models: { review: ' sonnet ', implement: '', deploy: 'opus' } });
  assert.deepEqual(r.settings.models, { review: 'sonnet' });
  assert.match(r.problems[0]!, /deploy/);
  for (const none of [undefined, 'x', {}, { review: ' ' }]) assert.equal(normalizeSettings({ models: none }).settings.models, undefined);
});
test('models: a name that could be read as another argument is refused', () => {
  const v = (review: string) => validateSettings({ ...DEFAULT_SETTINGS, models: { review } });
  for (const ok of ['sonnet', 'opus[1m]', 'claude-example-1', 'vendor.claude-example-1:0']) assert.deepEqual(v(ok), []);
  for (const bad of ['--dangerous', 'a b', 'a"b', 'a&b', '%PATH%']) assert.equal(v(bad).length, 1);
});
