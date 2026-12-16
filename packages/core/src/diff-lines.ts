import type { ReviewDraftContent } from './review.js';

/** For each file, the line numbers (in the file after the change) that a pull request's diff shows: the changed lines and the context around them. */
export type DiffLines = Map<string, Set<number>>;

const HUNK = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

/** Reads a unified diff. Only these lines can carry a review comment; GitHub refuses the whole review otherwise. */
export function parseDiffLines(diff: string): DiffLines {
  const out: DiffLines = new Map();
  let file: Set<number> | undefined;
  let oldLeft = 0, newLeft = 0, n = 0;
  for (const line of diff.split('\n')) {
    if (oldLeft > 0 || newLeft > 0) {
      const c = line[0];
      if (c === '\\') continue; // "No newline at end of file"
      if (c === '-') { oldLeft--; continue; }
      if (c === '+') { file?.add(n); n++; newLeft--; continue; }
      if (c === ' ' || line === '') { file?.add(n); n++; oldLeft--; newLeft--; continue; }
    }
    if (line.startsWith('diff --git ')) { file = undefined; continue; }
    if (line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      if (p === '/dev/null') { file = undefined; continue; }
      const path = p.startsWith('b/') ? p.slice(2) : p;
      file = out.get(path) ?? new Set<number>();
      out.set(path, file);
      continue;
    }
    const h = HUNK.exec(line);
    if (h && file) { oldLeft = h[1] === undefined ? 1 : Number(h[1]); n = Number(h[2]); newLeft = h[3] === undefined ? 1 : Number(h[3]); }
  }
  return out;
}

/**
 * Leaves out, and marks, every comment that points at a line the diff does not show, and says so in the returned notes.
 * Left in, one such comment makes GitHub refuse the whole review.
 */
export function flagOffDiff(content: ReviewDraftContent, lines: DiffLines): string[] {
  const notes: string[] = [];
  for (const c of content.comments) {
    if (lines.get(c.path)?.has(c.line)) continue;
    c.offDiff = true;
    c.included = false;
    notes.push(`The comment on ${c.path}:${c.line} is not on a line this pull request changed, so it is left out.`);
  }
  return notes;
}
