import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubHostOf, githubLinkHost, normalizeSettings, parseIssueRef, parsePullRequestRef } from '../src/index.js';

test('the GitHub host is kept as the host alone, whether typed or pasted from the browser', () => {
  assert.equal(githubHostOf('github.example.com'), 'github.example.com');
  assert.equal(githubHostOf(' https://GitHub.Example.com/acme/shop/pulls '), 'github.example.com');
  assert.equal(githubHostOf('git.example.com:8443'), 'git.example.com:8443');
});

test('github.com is the default, so naming it stores nothing', () => {
  for (const t of ['', 'github.com', 'https://github.com/', 'www.github.com']) assert.equal(githubHostOf(t), undefined);
  assert.equal(normalizeSettings({ githubHost: 'https://github.com' }).settings.githubHost, undefined);
});

test('something that is not a host is refused with a reason, so it cannot be saved', () => {
  for (const t of ['not a host', 'localhost', '-bad.example.com', 'a..b']) assert.equal(githubHostOf(t), null, t);
  const r = normalizeSettings({ githubHost: 'not a host' });
  assert.equal(r.settings.githubHost, undefined);
  assert.match(r.problems.join(' '), /not a GitHub address/);
});

test('links are read on the person\'s own GitHub, and the address is rebuilt there', () => {
  const host = 'github.example.com';
  assert.deepEqual(parsePullRequestRef('https://github.example.com/acme/shop/pull/12/files', host), { repo: 'acme/shop', number: 12, url: 'https://github.example.com/acme/shop/pull/12' });
  assert.deepEqual(parsePullRequestRef('acme/shop#12', host), { repo: 'acme/shop', number: 12, url: 'https://github.example.com/acme/shop/pull/12' });
  assert.deepEqual(parseIssueRef('https://github.example.com/acme/shop/issues/7', host), { repo: 'acme/shop', number: 7, url: 'https://github.example.com/acme/shop/issues/7' });
});

test('a link to another GitHub is not read as one of the person\'s: the same owner/repo there is a different repository', () => {
  assert.equal(parsePullRequestRef('https://github.com/acme/shop/pull/12', 'github.example.com'), undefined);
  assert.equal(parseIssueRef('https://github.example.com/acme/shop/issues/7'), undefined);
  assert.equal(parsePullRequestRef('https://github.example.com.evil.test/acme/shop/pull/12', 'github.example.com'), undefined);
  // ...but it is recognised as a GitHub link, so the person is told which site it is on.
  assert.equal(githubLinkHost('https://GitHub.com/acme/shop/pull/12'), 'github.com');
  assert.equal(githubLinkHost('https://example.atlassian.net/browse/DEMO-1'), undefined);
});

test('without a host setting, github.com links read as before', () => {
  assert.deepEqual(parsePullRequestRef('https://github.com/acme/shop/pull/3'), { repo: 'acme/shop', number: 3, url: 'https://github.com/acme/shop/pull/3' });
});
