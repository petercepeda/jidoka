import { test } from 'node:test';
import assert from 'node:assert/strict';
import { quoteArg } from '../src/index.js';

test('arguments that a shell would split or interpret are quoted, plain ones are left alone', () => {
  assert.equal(quoteArg('--draft'), '--draft');
  assert.equal(quoteArg('Make the top-left logo look like a logo, not a selected tab'), '"Make the top-left logo look like a logo, not a selected tab"');
  assert.equal(quoteArg('Fish & Chips'), '"Fish & Chips"');
  assert.equal(quoteArg('a|b'), '"a|b"');
  assert.equal(quoteArg('say "hi"'), '"say \\"hi\\""');
});
