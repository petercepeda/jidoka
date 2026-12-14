import { test } from 'node:test';
import assert from 'node:assert/strict';
import { adfToMarkdown, markdownToAdf, lostWords, type AdfNode } from '../src/index.js';

const md = `# Title

Some **bold**, *italic*, \`code\` and a [link](https://example.com/a) here.
Second line same paragraph.

- one
- two
  - nested two-a
1. first
2. second

> quoted words

\`\`\`ts
const x = 1;
\`\`\`

---

Done.`;

test('markdown -> ADF keeps every word (H4)', () => {
  assert.deepEqual(lostWords(md, markdownToAdf(md)), []);
});
test('lostWords really detects loss (the check is not vacuous)', () => {
  assert.deepEqual(lostWords('keep this words', { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'keep this' }] }] }), ['words']);
  assert.deepEqual(lostWords('go go', { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'go' }] }] }), ['go'], 'multiplicity counts');
});
test('structure: headings, lists, nesting, code, quote, rule', () => {
  const types = markdownToAdf(md).content.map((n) => n.type);
  assert.deepEqual(types, ['heading', 'paragraph', 'bulletList', 'orderedList', 'blockquote', 'codeBlock', 'rule', 'paragraph']);
  const list = markdownToAdf(md).content[2]!;
  assert.equal(list.content![1]!.content![1]!.type, 'bulletList', 'nested list under the second item');
});
test('marks: bold, em, code, link', () => {
  const p = markdownToAdf('**b** *i* `c` [t](https://x.y)').content[0]!.content!;
  assert.deepEqual(p.filter((n) => n.marks).map((n) => n.marks![0]!.type), ['strong', 'em', 'code', 'link']);
});
test('odd markdown never loses words: unmatched markers and stray punctuation stay as text', () => {
  for (const s of ['2 * 3 * 4 and snake_case_name', '**unclosed bold', '[not a link] (spaced)', '- \n- item after empty', 'a ~~b']) {
    assert.deepEqual(lostWords(s, markdownToAdf(s)), [], s);
  }
});
test('ADF -> markdown covers marks, lists, mentions, unknown nodes (no word dropped)', () => {
  const doc: AdfNode = { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Hi ' }, { type: 'mention', attrs: { id: 'u1', text: '@Sam' } }, { type: 'text', text: ' see ' }, { type: 'text', text: 'docs', marks: [{ type: 'link', attrs: { href: 'https://d' } }] }] },
    { type: 'orderedList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'step one' }] }] }] },
    { type: 'futureWidget', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'surprise content' }] }] },
    { type: 'expand', attrs: { title: 'x' }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'folded away words' }] }] },
  ] };
  const out = adfToMarkdown(doc);
  for (const w of ['Hi', '@Sam', '[docs](https://d)', '1. step one', 'surprise content', 'folded away words']) assert.ok(out.includes(w), w);
});
test('ADF -> markdown -> ADF -> markdown is stable on a typical description', () => {
  const once = adfToMarkdown(markdownToAdf(md));
  assert.equal(adfToMarkdown(markdownToAdf(once)), once);
  assert.deepEqual(lostWords(md, markdownToAdf(once)), []);
});
test('null and plain-string descriptions are read, not crashed on', () => {
  assert.equal(adfToMarkdown(null), '');
  assert.equal(adfToMarkdown('plain text'), 'plain text');
});
