import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeSettings, validateSettings, type Settings } from '@jidoka/core';
import { TokenStore, type SafeStorage } from '../src/index.js';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jidoka-token-'));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

/** Reversible and unreadable: enough to show that only the sealed form reaches the disk. */
const flip = (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a));
const fake = (available = true): SafeStorage => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.concat([Buffer.from('v1'), flip(Buffer.from(s))]),
  decryptString: (b) => { if (b.subarray(0, 2).toString() !== 'v1') throw new Error('bad blob'); return flip(b.subarray(2)).toString(); },
});
const SITE = 'https://example.atlassian.net';
const TOKEN = 'not-a-real-token';

test('settings round trip: the connection goes to settings.json and the token only to an encrypted file', () => {
  const home = path.join(dir, 'round-trip');
  const settings: Settings = { repos: {}, maxPermission: 'acceptEdits', jira: { baseUrl: SITE, email: 'me@example.com', projectKeys: ['DEMO'], estimateField: 'customfield_10016' } };
  assert.deepEqual(validateSettings(settings), []);
  const store = new TokenStore(path.join(home, 'jira-token.bin'), fake());
  assert.deepEqual(store.read(SITE), { kind: 'absent' });
  assert.deepEqual(store.save(SITE, TOKEN), { ok: true });
  fs.writeFileSync(path.join(home, 'settings.json'), JSON.stringify(settings));

  assert.deepEqual(normalizeSettings(JSON.parse(fs.readFileSync(path.join(home, 'settings.json'), 'utf8'))).settings, settings);
  assert.deepEqual(new TokenStore(path.join(home, 'jira-token.bin'), fake()).read(SITE), { kind: 'found', value: TOKEN }, 'still there after a restart');
  assert.deepEqual(fs.readdirSync(home).sort(), ['jira-token.bin', 'settings.json'], 'no temporary copy is left');
  for (const f of fs.readdirSync(home)) assert.ok(!fs.readFileSync(path.join(home, f)).includes(TOKEN), `${f} holds the token in the clear`);
});

test('a token smuggled into the settings is dropped, so it cannot be written back out', () => {
  const { settings } = normalizeSettings({ jira: { baseUrl: SITE, email: 'me@example.com', token: TOKEN } });
  assert.ok(!JSON.stringify(settings).includes(TOKEN));
});

test('a token is only handed out for the site it was entered for', () => {
  const s = new TokenStore(path.join(dir, 'site.bin'), fake());
  s.save(SITE, TOKEN);
  assert.deepEqual(s.read('https://other.example.net'), { kind: 'absent' });
  assert.equal(s.read(SITE).kind, 'found');
});

test('without encryption nothing is written, rather than a plain copy', () => {
  const file = path.join(dir, 'plain.bin');
  const r = new TokenStore(file, fake(false)).save(SITE, TOKEN);
  assert.ok(!r.ok && /cannot encrypt/.test(r.error));
  assert.ok(!fs.existsSync(file));
});

test('a blob that cannot be decrypted is unavailable, not "no token"; clearing removes it', () => {
  const file = path.join(dir, 'broken.bin');
  fs.writeFileSync(file, 'sealed on another computer');
  const s = new TokenStore(file, fake());
  assert.equal(s.read(SITE).kind, 'unavailable');
  s.clear();
  assert.deepEqual(s.read(SITE), { kind: 'absent' });
  s.clear(); // nothing to remove is fine
});
