import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS, allowedModesFor, normalizeSettings, validateSettings } from '../src/index.js';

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
