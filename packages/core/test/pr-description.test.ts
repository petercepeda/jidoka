import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseAgentPr, prDisclosure, renderPrBody } from '../src/index.js';

const block = (o: unknown) => 'Done.\n```jidoka-pr\n' + JSON.stringify(o) + '\n```\n';

test('the agent description is read from its closing message, last block wins, bad input is none', () => {
  const ok = parseAgentPr(block({ summary: 'Styles the logo as a brand mark.', changes: ['Removes the tint'], testing: ['Ran typecheck: passed'], notes: [] }));
  assert.deepEqual(ok, { summary: 'Styles the logo as a brand mark.', changes: ['Removes the tint'], testing: ['Ran typecheck: passed'], notes: [] });
  assert.equal(parseAgentPr(block({ summary: 'first' }) + block({ summary: 'second' }))!.summary, 'second');
  for (const bad of [undefined, '', 'no block here', '```jidoka-pr\n{not json}\n```', block({ changes: ['x'] }), block({ summary: '   ' })]) assert.equal(parseAgentPr(bad), undefined);
});
test('lists are capped, non-strings dropped, and a mention cannot notify anyone', () => {
  const a = parseAgentPr(block({ summary: 'Thanks @octocat', changes: Array.from({ length: 12 }, (_, i) => `c${i}`).concat([5 as unknown as string]), testing: 'not a list' }))!;
  assert.equal(a.changes.length, 6);
  assert.deepEqual(a.testing, []);
  assert.ok(!/@octocat/.test(a.summary) && a.summary.includes('@​octocat'));
});
test('a conventional body: summary, closing keyword, changes with counted facts, testing, notes, disclosure last', () => {
  const body = renderPrBody({
    number: 1, title: 'Logo',
    agent: { summary: 'Makes the logo a brand mark.', changes: ['Removes the tint'], testing: ['Typecheck passed'], notes: ['Kept the icon'] },
    facts: { commits: ['fix: style logo'], files: [{ path: 'a.tsx', additions: 2, deletions: 1 }] },
  });
  const order = ['## Summary', 'Closes #1', '## Changes', '- Removes the tint', '_1 file changed (+2 −1): `a.tsx`_', '## Testing', '- Typecheck passed', '## Notes', '- Kept the icon', prDisclosure(1)].map((x) => body.indexOf(x));
  assert.ok(order.every((n) => n >= 0), body);
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'sections in order');
  assert.ok(!/on behalf of the reviewer/.test(body));
});
test('with no agent description the body is built from the counted facts and says testing was not reported', () => {
  const body = renderPrBody({ number: 7, title: 'Add CSV export', facts: { commits: ['feat: csv export', 'test: cover csv'], files: [{ path: 'a.ts', additions: 3, deletions: 0 }, { path: 'b.ts', additions: 1, deletions: 1 }] } });
  assert.match(body, /Implements #7: Add CSV export\./);
  assert.match(body, /- feat: csv export\n- test: cover csv/);
  assert.match(body, /2 files changed \(\+4 −1\)/);
  assert.match(body, /Not reported\./);
  assert.ok(!/## Notes/.test(body));
  assert.match(renderPrBody({ number: 7, title: 'T' }), /Closes #7/);
});
test('many files are listed up to eight and the rest counted', () => {
  const files = Array.from({ length: 11 }, (_, i) => ({ path: `f${i}.ts`, additions: 1, deletions: 0 }));
  assert.match(renderPrBody({ number: 1, title: 'T', facts: { commits: [], files } }), /11 files changed \(\+11 −0\).*and 3 more/);
});
