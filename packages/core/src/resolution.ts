/** How the agent resolved a merge, as shown to the person. Counted facts (which files conflicted) come from git; the "how" and notes are the agent's account. */
export const RESOLUTION_BLOCK = 'jidoka-resolution';
const FENCE = new RegExp('```' + RESOLUTION_BLOCK + '\\s*\\n([\\s\\S]*?)\\n```', 'g');

export type How = 'kept_both' | 'took_main' | 'took_branch' | 'rewrote';
export interface ResolvedFile { path: string; how: How; note: string }
export interface Resolution {
  /** The files git reported as conflicted, in git's words, whatever the agent said about them. */
  conflicted: string[];
  files: ResolvedFile[];
  unsure: string[];
  /** What the agent says it ran, and what happened. */
  checks: string;
  /** The merge needed no hand work. */
  clean?: boolean;
}

const HOWS: readonly How[] = ['kept_both', 'took_main', 'took_branch', 'rewrote'];
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

/** The agent's account, matched to the files git said conflicted. A file the agent did not mention is still listed, as unexplained: never dropped. */
export function parseResolution(message: string | undefined, conflicted: string[]): Resolution {
  const blocks = message ? [...message.matchAll(FENCE)] : [];
  const raw = blocks[blocks.length - 1]?.[1];
  let o: Record<string, unknown> = {};
  if (raw) { try { o = JSON.parse(raw) as Record<string, unknown>; } catch { /* treated as no account */ } }
  const said = new Map<string, ResolvedFile>();
  for (const f of Array.isArray(o.files) ? o.files : []) {
    const path = str(f?.path, 300);
    if (!path) continue;
    const how = HOWS.includes(f?.how) ? (f.how as How) : 'rewrote';
    said.set(path, { path, how, note: str(f?.note, 300) });
  }
  const files = conflicted.map((p) => said.get(p) ?? { path: p, how: 'rewrote' as const, note: 'The agent did not say how this one was resolved. Read the merge commit.' });
  const unsure = (Array.isArray(o.unsure) ? o.unsure : []).map((u) => str(u, 300)).filter(Boolean).slice(0, 6);
  if (!raw) unsure.unshift('The agent gave no account of what it did. Read the merge commit before you trust it.');
  return { conflicted, files, unsure, checks: str(o.checks, 300) || 'Not reported.' };
}

/** Stored on the run, so the person can come back to it. A plain string there is an error message instead. */
export const serializeResolution = (r: Resolution): string => JSON.stringify({ resolution: r });
export function readResolution(findings: string | undefined): Resolution | undefined {
  if (!findings?.startsWith('{"resolution":')) return undefined;
  try { return (JSON.parse(findings) as { resolution: Resolution }).resolution; } catch { return undefined; }
}
