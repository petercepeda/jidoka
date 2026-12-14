/**
 * Atlassian Document Format <-> markdown, for descriptions and comments.
 * H4: converting must never drop a word. Unknown nodes degrade to their text, and writes are
 * verified with `lostWords` before anything is sent.
 */
export interface AdfNode {
  type: string;
  text?: string;
  attrs?: Record<string, any>;
  marks?: { type: string; attrs?: Record<string, any> }[];
  content?: AdfNode[];
}
export interface AdfDoc { type: 'doc'; version: 1; content: AdfNode[] }

// ---------- ADF -> markdown ----------
function inline(n: AdfNode): string {
  if (n.type === 'text') {
    let t = n.text ?? '';
    for (const m of n.marks ?? []) {
      if (m.type === 'code') t = `\`${t}\``;
      else if (m.type === 'strong') t = `**${t}**`;
      else if (m.type === 'em') t = `*${t}*`;
      else if (m.type === 'strike') t = `~~${t}~~`;
      else if (m.type === 'link' && m.attrs?.href) t = `[${t}](${m.attrs.href})`;
    }
    return t;
  }
  if (n.type === 'hardBreak') return '  \n';
  if (n.type === 'mention') return String(n.attrs?.text ?? `@${n.attrs?.id ?? 'someone'}`);
  if (n.type === 'emoji') return String(n.attrs?.text ?? n.attrs?.shortName ?? '');
  if (n.type === 'inlineCard') return String(n.attrs?.url ?? '');
  if (n.type === 'status') return `[${n.attrs?.text ?? ''}]`;
  if (n.type === 'date') return String(n.attrs?.timestamp ?? '');
  return (n.content ?? []).map(inline).join('') || (n.text ?? '');
}
const inlines = (n: AdfNode) => (n.content ?? []).map(inline).join('');

function block(n: AdfNode, indent = ''): string {
  const kids = n.content ?? [];
  switch (n.type) {
    case 'paragraph': return indent + inlines(n);
    case 'heading': return `${'#'.repeat(Math.min(6, Math.max(1, Number(n.attrs?.level ?? 1))))} ${inlines(n)}`;
    case 'rule': return '---';
    case 'codeBlock': return '```' + (n.attrs?.language ?? '') + '\n' + kids.map((k) => k.text ?? '').join('') + '\n```';
    case 'blockquote': case 'panel': return kids.map((k) => block(k)).join('\n\n').split('\n').map((l) => `> ${l}`).join('\n');
    case 'bulletList': case 'orderedList': {
      const ordered = n.type === 'orderedList';
      return kids.map((li, i) => {
        const marker = ordered ? `${i + 1}. ` : '- ';
        const parts = (li.content ?? []).map((c) => (c.type === 'bulletList' || c.type === 'orderedList' ? block(c, indent + '  ') : block(c)));
        const [first = '', ...rest] = parts;
        return indent + marker + first.replace(/^\s+/, '') + (rest.length ? '\n' + rest.join('\n') : '');
      }).join('\n');
    }
    case 'table': return kids.map((row) => '| ' + (row.content ?? []).map((c) => (c.content ?? []).map((b) => block(b)).join(' ').replace(/\n/g, ' ')).join(' | ') + ' |').join('\n');
    case 'mediaSingle': case 'mediaGroup': case 'media': {
      const m = n.type === 'media' ? n : kids.find((k) => k.type === 'media');
      return `[attachment: ${m?.attrs?.alt ?? m?.attrs?.id ?? 'file'}]`;
    }
    default: // unknown: keep every word it holds
      return kids.length ? kids.map((k) => (isInline(k) ? inline(k) : block(k))).join(isInline(kids[0]!) ? '' : '\n\n') : inline(n);
  }
}
const isInline = (n: AdfNode) => ['text', 'hardBreak', 'mention', 'emoji', 'inlineCard', 'status', 'date'].includes(n.type);

export function adfToMarkdown(doc: unknown): string {
  if (doc == null) return '';
  if (typeof doc === 'string') return doc; // some sites/versions return plain text
  const d = doc as AdfNode;
  return (d.content ?? []).map((n) => block(n)).join('\n\n').trim();
}

// ---------- markdown -> ADF ----------
const INLINE = /\*\*([^*\n]+?)\*\*|`([^`\n]+)`|\[([^\]\n]+)\]\(([^)\s]+)\)|~~([^~\n]+?)~~|(?<![*\w])\*([^*\n]+)\*(?![*\w])|(?<![_\w])_([^_\n]+)_(?![_\w])/g;

function textNode(text: string, marks?: AdfNode['marks']): AdfNode {
  return { type: 'text', text, ...(marks ? { marks } : {}) };
}
function inlineNodes(s: string): AdfNode[] {
  const out: AdfNode[] = [];
  let last = 0;
  for (const m of s.matchAll(INLINE)) {
    if (m.index! > last) out.push(textNode(s.slice(last, m.index)));
    if (m[1] !== undefined) out.push(textNode(m[1], [{ type: 'strong' }]));
    else if (m[2] !== undefined) out.push(textNode(m[2], [{ type: 'code' }]));
    else if (m[3] !== undefined) out.push(textNode(m[3], [{ type: 'link', attrs: { href: m[4] } }]));
    else if (m[5] !== undefined) out.push(textNode(m[5], [{ type: 'strike' }]));
    else out.push(textNode((m[6] ?? m[7])!, [{ type: 'em' }]));
    last = m.index! + m[0].length;
  }
  if (last < s.length) out.push(textNode(s.slice(last)));
  return out.filter((n) => n.text !== '');
}
const paragraph = (s: string): AdfNode => {
  const lines = s.split('\n').map((l) => l.replace(/\s+$/, ''));
  const content: AdfNode[] = [];
  lines.forEach((l, i) => { if (i) content.push({ type: 'hardBreak' }); content.push(...inlineNodes(l)); });
  return { type: 'paragraph', content };
};

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;

function parseList(lines: string[], start: number): { node: AdfNode; next: number } {
  const base = LIST_ITEM.exec(lines[start]!)![1]!.length;
  const ordered = /\d/.test(LIST_ITEM.exec(lines[start]!)![2]!);
  const items: AdfNode[] = [];
  let i = start;
  while (i < lines.length) {
    const m = LIST_ITEM.exec(lines[i]!);
    if (!m || m[1]!.length !== base || /\d/.test(m[2]!) !== ordered) break; // a different marker kind starts a new list
    const content: AdfNode[] = [paragraph(m[3]!)];
    i++;
    while (i < lines.length) {
      const nm = LIST_ITEM.exec(lines[i]!);
      if (nm && nm[1]!.length > base) { const sub = parseList(lines, i); content.push(sub.node); i = sub.next; }
      else if (lines[i]!.trim() && !nm && /^\s{2,}\S/.test(lines[i]!)) { content.push(paragraph(lines[i]!.trim())); i++; } // continuation
      else break;
    }
    items.push({ type: 'listItem', content });
  }
  return { node: { type: ordered ? 'orderedList' : 'bulletList', content: items }, next: i };
}

export function markdownToAdf(md: string): AdfDoc {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const content: AdfNode[] = [];
  let para: string[] = [];
  const flush = () => { if (para.length) { content.push(paragraph(para.join('\n'))); para = []; } };
  for (let i = 0; i < lines.length;) {
    const line = lines[i]!;
    let m: RegExpExecArray | null;
    if ((m = /^```(\S*)\s*$/.exec(line))) {
      flush();
      const code: string[] = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i]!)) code.push(lines[i++]!);
      i++;
      content.push({ type: 'codeBlock', ...(m[1] ? { attrs: { language: m[1] } } : {}), content: code.length ? [{ type: 'text', text: code.join('\n') }] : [] });
    } else if (!line.trim()) { flush(); i++; }
    else if ((m = /^(#{1,6})\s+(.*)$/.exec(line))) { flush(); content.push({ type: 'heading', attrs: { level: m[1]!.length }, content: inlineNodes(m[2]!) }); i++; }
    else if (/^(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flush(); content.push({ type: 'rule' }); i++; }
    else if (/^>\s?/.test(line)) {
      flush();
      const q: string[] = [];
      while (i < lines.length && /^>\s?/.test(lines[i]!)) q.push(lines[i++]!.replace(/^>\s?/, ''));
      content.push({ type: 'blockquote', content: markdownToAdf(q.join('\n')).content });
    } else if (LIST_ITEM.test(line)) { flush(); const r = parseList(lines, i); content.push(r.node); i = r.next; }
    else { para.push(line); i++; }
  }
  flush();
  return { type: 'doc', version: 1, content };
}

// ---------- verification ----------
const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
export function adfText(n: AdfNode): string {
  if (n.type === 'text') return n.text ?? '';
  const sep = ['paragraph', 'heading', 'listItem', 'codeBlock'].includes(n.type) ? ' ' : '';
  return (n.content ?? []).map(adfText).join(sep) + ' ';
}
const count = (s: string) => { const m = new Map<string, number>(); for (const w of s.toLowerCase().match(WORD) ?? []) m.set(w, (m.get(w) ?? 0) + 1); return m; };

/** Words (with multiplicity) in the markdown that are absent from the document. Empty means nothing was lost (H4). */
export function lostWords(markdown: string, doc: AdfDoc): string[] {
  const have = count(adfText(doc));
  const lost: string[] = [];
  // A link's destination lives in the href attribute, not the text, so it is checked separately.
  const hrefs = new Set<string>();
  // Same for a code fence's language tag (stored as an attribute).
  // List numbering is structure, not words (approximation: it is also stripped inside code fences).
  const visible = markdown.replace(/^\s*\d+[.)]\s+/gm, '').replace(/^```(\S+)\s*$/gm, '```').replace(/\]\(([^)\s]+)\)/g, (_m, u: string) => { hrefs.add(u); return ']'; });
  for (const [w, n] of count(visible)) { const h = have.get(w) ?? 0; for (let i = h; i < n; i++) lost.push(w); }
  const have2 = new Set<string>(); const walk = (n: AdfNode) => { for (const m of n.marks ?? []) if (m.attrs?.href) have2.add(String(m.attrs.href)); (n.content ?? []).forEach(walk); }; doc.content.forEach(walk);
  for (const u of hrefs) if (!have2.has(u)) lost.push(u);
  return lost;
}
