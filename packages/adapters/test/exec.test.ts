import { test } from 'node:test';
import assert from 'node:assert/strict';
import { commandLine, quoteArg } from '../src/index.js';

test('arguments that a shell would split or interpret are quoted, plain ones are left alone', () => {
  assert.equal(quoteArg('--draft'), '--draft');
  assert.equal(quoteArg('Make the top-left logo look like a logo, not a selected tab'), '"Make the top-left logo look like a logo, not a selected tab"');
  assert.equal(quoteArg('Fish & Chips'), '"Fish & Chips"');
  assert.equal(quoteArg('a|b'), '"a|b"');
  assert.equal(quoteArg('say "hi"'), '"say \\"hi\\""');
});

test('the shell gets one command line, quoted the same way as before', () => {
  assert.equal(commandLine('claude', ['-p', 'two words', '--flag']), 'claude -p "two words" --flag');
  assert.equal(commandLine('C:\\Program Files\\gh.cmd', ['pr', 'view']), '"C:\\Program Files\\gh.cmd" pr view');
});
