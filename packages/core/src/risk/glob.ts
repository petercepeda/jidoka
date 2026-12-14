/**
 * Small glob dialect for the sensitive-path list.
 *  - `*` matches within one path segment, `**` across segments
 *  - `{a,b}` alternation (no nesting)
 *  - a pattern with no slash matches at any depth (`*.lock`, `Dockerfile`)
 *  - a trailing slash means a folder and everything under it
 */
export type GlobResult = { ok: true; test: (path: string) => boolean } | { ok: false; reason: string };

function escapeChar(c: string): string {
  return /[.+^$()|[\]\\?]/.test(c) ? `\\${c}` : c;
}

function body(pattern: string): string | null {
  let out = '';
  let inBraces = false;
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i] as string;
    if (c === '*') {
      if (pattern[i + 1] === '*') {
        i++;
        if (pattern[i + 1] === '/') {
          i++;
          out += '(?:.*/)?';
        } else out += '.*';
      } else out += '[^/]*';
    } else if (c === '{') {
      if (inBraces) return null;
      inBraces = true;
      out += '(?:';
    } else if (c === '}') {
      if (!inBraces) return null;
      inBraces = false;
      out += ')';
    } else if (c === ',' && inBraces) out += '|';
    else out += escapeChar(c);
  }
  return inBraces ? null : out;
}

export function compileGlob(raw: string): GlobResult {
  let pattern = raw.trim().replace(/^\.?\//, '');
  if (!pattern) return { ok: false, reason: 'empty pattern' };
  if (pattern.startsWith('!')) return { ok: false, reason: 'negation is not supported' };
  const folder = pattern.endsWith('/');
  if (folder) pattern = pattern.slice(0, -1);
  if (!pattern) return { ok: false, reason: 'empty pattern' };
  const anyDepth = !pattern.includes('/');
  const b = body(pattern);
  if (b === null) return { ok: false, reason: 'unbalanced or nested braces' };
  const prefix = anyDepth ? '(?:.*/)?' : '';
  const suffix = folder ? '/.*' : '(?:/.*)?';
  // A bare name like `migrations/` or `Dockerfile` also covers what sits under it.
  const re = new RegExp(`^${prefix}${b}${suffix}$`);
  return { ok: true, test: (p) => re.test(p.replace(/^\.?\//, '')) };
}
