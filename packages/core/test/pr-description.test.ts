import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classify, composition, parseAgentPr, prDisclosure, renderComposition, renderPrBody } from '../src/index.js';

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
test('a ticket kept outside GitHub is linked, never "closed", and the disclosure names it', () => {
  const url = 'https://example.atlassian.net/browse/DEMO-12';
  const body = renderPrBody({ key: 'DEMO-12', url, title: 'Add CSV export' });
  assert.match(body, /Implements DEMO-12: Add CSV export\.\n\nTicket: \[DEMO-12\]\(https:\/\/example\.atlassian\.net\/browse\/DEMO-12\)/);
  assert.ok(!/closes|#/i.test(body.replace(/^## /gm, '')), body);
  assert.match(body, /Written by an AI agent from ticket DEMO-12 and/);
  assert.match(renderPrBody({ key: 'DEMO-12', title: 'T' }), /\n\nTicket: DEMO-12\n/);
});
test('many files are listed up to eight and the rest counted', () => {
  const files = Array.from({ length: 11 }, (_, i) => ({ path: `f${i}.ts`, additions: 1, deletions: 0 }));
  assert.match(renderPrBody({ number: 1, title: 'T', facts: { commits: [], files } }), /11 files changed \(\+11 −0\).*and 3 more/);
});

test('files are sorted into code, tests, config and docs from their paths; lockfiles are set apart', () => {
  const kinds = (ps: string[]) => ps.map(classify);
  assert.deepEqual(kinds(['src/a.ts', 'packages/app/src/x.tsx', 'a.test.ts', 'test/b.ts', 'package.json', 'tsconfig.base.json', '.github/workflows/ci.yml', 'vite.config.ts', 'README.md', 'docs/design.md', 'package-lock.json']),
    ['code', 'code', 'tests', 'tests', 'config', 'config', 'config', 'config', 'docs', 'docs', 'lockfile']);
});
test('shares add up to exactly 100, a tiny share is never shown as nothing, and lockfiles do not skew it', () => {
  const c = composition([
    { path: 'a.ts', additions: 100, deletions: 0 }, { path: 'a.test.ts', additions: 100, deletions: 0 }, { path: 'package.json', additions: 100, deletions: 0 },
    { path: 'package-lock.json', additions: 9000, deletions: 0 },
  ]);
  assert.equal(c.slices.reduce((n, s) => n + s.percent, 0), 100);
  assert.equal(c.lockfileLines, 9000);
  assert.equal(c.totalLines, 300);
  const tiny = renderComposition([{ path: 'a.ts', additions: 999, deletions: 0 }, { path: 'README.md', additions: 1, deletions: 0 }]);
  assert.match(tiny, /📝 Docs \| 1 \| 1 \| `█░{19}` <1%|📝 Docs \| 1 \| 1 \| `█░{19}` 0%/);
  assert.equal(renderComposition([]), '');
  assert.equal(renderComposition([{ path: 'package-lock.json', additions: 5, deletions: 0 }]), '');
});
test('the description shows the makeup as a table with bars, before the file list', () => {
  const body = renderPrBody({ number: 1, title: 'T', facts: { commits: [], files: [{ path: 'src/a.ts', additions: 60, deletions: 0 }, { path: 'src/a.test.ts', additions: 30, deletions: 0 }, { path: 'package.json', additions: 10, deletions: 0 }] } });
  assert.match(body, /\| Makeup \| Files \| Lines \| Share \|/);
  assert.match(body, /🧩 Code \| 1 \| 60 \| `████████████░░░░░░░░` 60%/);
  assert.match(body, /🧪 Tests \| 1 \| 30 \| `██████░░░░░░░░░░░░░░` 30%/);
  assert.match(body, /⚙️ Config \| 1 \| 10 \| `██░░░░░░░░░░░░░░░░░░` 10%/);
  assert.ok(body.indexOf('| Makeup') < body.indexOf('3 files changed'));
});
