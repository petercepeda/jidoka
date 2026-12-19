/** Text helpers shared by built-in checks. Pure, tolerant, and deliberately simple. */

export const CODE_EXT = [
  'ts', 'tsx', 'js', 'jsx', 'mjs', 'cjs', 'py', 'rb', 'go', 'rs', 'java', 'kt', 'swift', 'c', 'cc', 'cpp', 'h',
  'hpp', 'cs', 'php', 'scala', 'sql', 'sh', 'yml', 'yaml', 'json', 'toml', 'html', 'css', 'scss', 'vue', 'svelte',
  'tf', 'proto', 'graphql', 'erb',
];
const EXT = CODE_EXT.join('|');

/** Paths a ticket names: slash-separated with a code extension, or a bare file name in backticks. */
export function namedPaths(text: string): string[] {
  const found = new Set<string>();
  const slashy = new RegExp(`(?:^|[\\s\`'"(\\[])((?:[\\w.@-]+/)+[\\w.@-]+\\.(?:${EXT}))(?![\\w])`, 'gi');
  for (const m of text.matchAll(slashy)) found.add(m[1]!);
  const bare = new RegExp(`\`([\\w.@-]+\\.(?:${EXT}))\``, 'gi');
  for (const m of text.matchAll(bare)) found.add(m[1]!);
  return [...found];
}

const MAKES = /\b(?:create|creates|creating|add|adds|adding|introduce|introduces|introducing|new)(?:\s+(?:an?|the|new|unit|files?|modules?|tests?|class|component|script|called|named|in|at))*\s*[`'"(]*$/i;
const IS_NEW = /^[`'")]*\s*(?:\((?:a )?new\b|\(to be (?:created|added)\b|,\s*(?:an?|the)\s+new\b)/i;

/**
 * Paths the ticket says are to be created, so their absence is the work and not a mistake. Only wording right beside
 * the path counts: "add logging to x.ts" still names a file that should exist.
 */
export function newPaths(text: string): Set<string> {
  const out = new Set<string>();
  for (const p of namedPaths(text)) {
    for (let i = text.indexOf(p); i >= 0; i = text.indexOf(p, i + p.length)) {
      if (MAKES.test(text.slice(Math.max(0, i - 80), i)) || IS_NEW.test(text.slice(i + p.length, i + p.length + 40))) out.add(p);
    }
  }
  return out;
}

export function hasStackTrace(text: string): boolean {
  return /\bat\s+[\w$.<>]+\s*\(.*:\d+(:\d+)?\)/.test(text) || /Traceback \(most recent call last\)/.test(text) || /^\s+at\s+.+:\d+/m.test(text);
}

export function hasErrorText(text: string): boolean {
  return /\b(Error|Exception)\b\s*:/.test(text) || /\bHTTP\s*[45]\d\d\b/.test(text) || /\b[45]\d\d\s+(error|response)\b/i.test(text);
}

export function hasEndpoint(text: string): boolean {
  return /\b(GET|POST|PUT|PATCH|DELETE)\s+\/[\w\-./{}:]+/.test(text);
}

export function hasCodeIdentifier(text: string): boolean {
  // `camelCase`, `snake_case`, `Dotted.name`, or `call()` in backticks.
  return /`[A-Za-z_][\w]*(?:[A-Z_.][\w.]*|\(\))`/.test(text);
}

/** Does the ticket anchor itself in something concrete in code? */
export function isAnchored(text: string): boolean {
  return namedPaths(text).length > 0 || hasCodeIdentifier(text) || hasEndpoint(text) || hasStackTrace(text) || hasErrorText(text);
}

const HEADING = /^\s{0,3}(#{1,6}\s+.*|[A-Z][A-Za-z ]{2,40}:\s*)$/;

/** Text under the first heading whose name matches, up to the next heading. */
export function sectionText(text: string, names: RegExp): string | undefined {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (HEADING.test(line) && names.test(line)) {
      const body: string[] = [];
      for (let j = i + 1; j < lines.length; j++) {
        const l = lines[j]!;
        if (HEADING.test(l) && !/^\s*[-*]/.test(l)) break;
        body.push(l);
      }
      return body.join('\n').trim();
    }
  }
  return undefined;
}

/** The acceptance criteria, wherever they live: under a heading, as Given/When/Then, or inline. */
export function acceptanceCriteria(text: string): string | undefined {
  const section = sectionText(text, /acceptance criteria|done when|definition of done|success criteria/i);
  if (section && section.length > 0) return section;
  const gwt = text.match(/\bgiven\b[\s\S]{0,300}?\bwhen\b[\s\S]{0,300}?\bthen\b[^\n]*/i);
  if (gwt) return gwt[0];
  const inline = text.match(/(?:acceptance criteria|done when|success criteria)\s*[:\-]\s*([^\n]+)/i);
  if (inline) return inline[1];
  return undefined;
}
