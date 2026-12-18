import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneRepo, originUrl, remoteRepo } from '../src/index.js';

test('every address form git accepts names the same repository', () => {
  for (const url of ['https://github.com/acme/shop.git', 'https://github.com/acme/shop', 'https://token@github.com/acme/shop.git', 'git@github.com:acme/shop.git', 'git@github.com:acme/shop', 'ssh://git@github.com/acme/shop.git', 'ssh://git@github.com:22/acme/shop.git', 'https://GitHub.com/acme/shop/']) {
    assert.equal(remoteRepo(url), 'acme/shop', url);
  }
  assert.equal(remoteRepo('git@github.com:acme/my.site.git'), 'acme/my.site');
});

test('a remote on another host is not one of this GitHub\'s repositories', () => {
  assert.equal(remoteRepo('git@gitlab.com:acme/shop.git'), undefined);
  assert.equal(remoteRepo('https://github.com/acme/shop.git', 'github.example.com'), undefined);
  assert.equal(remoteRepo('git@github.example.com:acme/shop.git', 'github.example.com'), 'acme/shop');
  assert.equal(remoteRepo('/home/demo/shop.git'), undefined);
  assert.equal(remoteRepo('https://github.com/acme/shop/tree/main'), undefined);
});

const config = (remotes: string) => `[core]\n\trepositoryformatversion = 0\n\tbare = false\n${remotes}[branch "main"]\n\tremote = origin\n\tmerge = refs/heads/main\n`;

test('origin is the clone\'s repository, wherever it sits in the config', () => {
  const text = config('[remote "upstream"]\n\turl = git@github.com:acme/shop.git\n[remote "origin"]\n\turl = git@github.com:demo/shop.git\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n');
  assert.equal(originUrl(text), 'git@github.com:demo/shop.git');
  assert.equal(cloneRepo(text), 'demo/shop');
});

test('with no origin, the only remote counts, and several remotes say nothing for sure', () => {
  assert.equal(cloneRepo(config('[remote "github"]\n\turl = https://github.com/acme/shop\n')), 'acme/shop');
  assert.equal(cloneRepo(config('[remote "a"]\n\turl = https://github.com/acme/shop\n[remote "b"]\n\turl = https://github.com/acme/site\n')), undefined);
  assert.equal(cloneRepo(config('')), undefined);
});
