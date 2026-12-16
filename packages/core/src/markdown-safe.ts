/**
 * Text written by an agent goes onto GitHub as markdown, where a bare HTML tag is swallowed or rendered (a `<hr>` becomes a
 * ruled line and a `<div>` vanishes) and an at-sign notifies a real person. Outside code, tags are put in backticks and
 * mentions are defused. Code spans and fenced blocks are left exactly as written. Safe to apply twice.
 */
const CODE = /(```[\s\S]*?```|`[^`\n]*`)/g;
const TAG = /<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>`\n]*)?\/?>/g;
const MENTION = /(^|[\s(\[{>,;:])@(?=[\w-])/g;

export function safeMarkdown(text: string): string {
  return text.split(CODE).map((part, i) => (i % 2 === 1 ? part : part.replace(TAG, (m) => `\`${m}\``).replace(MENTION, '$1@\u200b'))).join('');
}
