import { classify } from './composition.js';

/** What a fix-checks run did about each failing check (C4). What was pushed is counted by git; the causes are the agent's account. */
export const FIXES_BLOCK = 'jidoka-fixes';
const FENCE = new RegExp('```' + FIXES_BLOCK + '\\s*\\n([\\s\\S]*?)\\n```', 'g');

export interface FixedCheck { check: string; changed: boolean; note: string }
export interface FixReport {
  checks: FixedCheck[];
  /** What the agent says it ran, and what happened. */
  ran: string;
  commits: number;
  /** Tests and settings among the pushed files, counted from git. A check can be made to pass by changing what it asserts. Absent when git could not say. */
  checkFiles?: string[];
}

const str = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');

/**
 * The agent's account, matched to the checks GitHub said were failing: one it did not mention is still listed. "Changed"
 * needs a pushed commit, so an agent that says it fixed something when nothing was pushed is not believed.
 */
export function parseFixes(message: string | undefined, failing: string[], pushed: { commits: number; files?: string[] }): FixReport {
  const blocks = message ? [...message.matchAll(FENCE)] : [];
  const raw = blocks[blocks.length - 1]?.[1];
  let o: Record<string, unknown> = {};
  if (raw) { try { o = (JSON.parse(raw) ?? {}) as Record<string, unknown>; } catch { /* treated as no account */ } }
  const said = new Map<string, FixedCheck>();
  for (const c of Array.isArray(o.checks) ? o.checks : []) {
    const check = str(c?.check, 200);
    if (check) said.set(check, { check, changed: c?.changed === true && pushed.commits > 0, note: str(c?.note, 400) });
  }
  return {
    checks: [...new Set(failing)].map((f) => said.get(str(f, 200)) ?? { check: f, changed: false, note: 'The agent did not say what it found. See the run in History.' }),
    ran: str(o.ran, 300) || 'Not reported.',
    commits: pushed.commits,
    ...(pushed.files ? { checkFiles: pushed.files.filter((p) => ['tests', 'config'].includes(classify(p))) } : {}),
  };
}

/** Stored on the run. A plain string there is a message instead. */
export const serializeFixes = (r: FixReport): string => JSON.stringify({ fixes: r });
export function readFixes(findings: string | undefined): FixReport | undefined {
  if (!findings?.startsWith('{"fixes":')) return undefined;
  try { return (JSON.parse(findings) as { fixes: FixReport }).fixes; } catch { return undefined; }
}

/**
 * The part of a check's log that shows the failure. A job's log often ends in pages of cleanup, so it is cut just after
 * the last line the host marked as an error, and the lines leading up to that are kept. With no mark, the end is kept.
 */
export function failureExcerpt(log: string, max = 12_000): string {
  const lines = log.split(/\r?\n/).map((l) => l
    .replace(/^[^\t]*\t[^\t]*\t/, '').replace(/^\uFEFF?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, '')
    .replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').trimEnd());
  let end = lines.length;
  for (let i = lines.length - 1; i >= 0; i--) if (lines[i]!.startsWith('##[error]')) { end = i + 1; break; }
  const text = lines.slice(0, end).join('\n').trim();
  return text.length > max ? `(earlier lines left out)\n${text.slice(-max)}` : text;
}
