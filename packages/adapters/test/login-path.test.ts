import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loginPath, type Exec } from '../src/index.js';

const shellSays = (stdout: string, code = 0): Exec & { calls: string[][] } => {
  const calls: string[][] = [];
  const f = (async (args: string[]) => { calls.push(args); return { code, stdout, stderr: '' }; }) as Exec & { calls: string[][] };
  f.calls = calls;
  return f;
};

test('the login shell\'s PATH comes first, then what the app had, then the usual places, each once', async () => {
  const shell = shellSays('__JIDOKA_PATH__/opt/homebrew/bin:/Users/demo/bin:/usr/bin__JIDOKA_PATH__');
  const p = await loginPath(shell, '/usr/bin:/bin', '/Users/demo');
  assert.equal(p, '/opt/homebrew/bin:/Users/demo/bin:/usr/bin:/bin:/usr/local/bin:/Users/demo/.local/bin:/Users/demo/.claude/local');
  assert.deepEqual(shell.calls[0]?.slice(0, 1), ['-ilc'], 'a login, interactive shell reads the files that set PATH');
});

test('whatever the startup files print around it is ignored', async () => {
  const p = await loginPath(shellSays('Welcome back!\n__JIDOKA_PATH__/a:/b__JIDOKA_PATH__\nbye'), '', '/h');
  assert.equal(p.split(':').slice(0, 2).join(':'), '/a:/b');
});

test('a shell that fails or says nothing still leaves the usual places on the PATH', async () => {
  for (const shell of [shellSays('', 1), shellSays('no markers here'), undefined]) {
    const p = await loginPath(shell, '/usr/bin:/bin', '/Users/demo');
    assert.equal(p, '/usr/bin:/bin:/opt/homebrew/bin:/usr/local/bin:/Users/demo/.local/bin:/Users/demo/.claude/local');
  }
});
