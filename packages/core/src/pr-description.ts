import { renderComposition } from './composition.js';

/**
 * The description of a pull request a build run opens. The agent writes the prose (what and why, what it
 * ran); software supplies what can be counted (files, lines, commits), so those numbers are never guessed (E1).
 */

export interface PrFacts {
  commits: string[];
  files: { path: string; additions: number; deletions: number }[];
}

export interface AgentPr {
  summary: string;
  changes: string[];
  testing: string[];
  notes: string[];
}

export const PR_BLOCK = 'jidoka-pr';
const FENCE = new RegExp('```' + PR_BLOCK + '\\s*\\n([\\s\\S]*?)\\n```', 'g');

/** Written by the agent, and rendered on a shared page: a stray "@name" would notify a real person. */
const defuse = (t: string) => t.replace(/@(?=[\w-])/g, '@​');
const one = (t: string, n: number) => { const s = defuse(t.replace(/\s+/g, ' ').trim()); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };
const list = (v: unknown, max: number, len: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '').slice(0, max).map((x) => one(x, len)) : []);

/** The last description block in the agent's closing message. Anything unreadable is "none", never a half-parse. */
export function parseAgentPr(message: string | undefined): AgentPr | undefined {
  if (!message) return undefined;
  const blocks = [...message.matchAll(FENCE)];
  const raw = blocks[blocks.length - 1]?.[1];
  if (!raw) return undefined;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const summary = typeof o.summary === 'string' ? one(o.summary, 700) : '';
    if (!summary) return undefined;
    return { summary, changes: list(o.changes, 6, 220), testing: list(o.testing, 6, 220), notes: list(o.notes, 5, 260) };
  } catch { return undefined; }
}

/** What the pull request answers: a GitHub issue, which merging closes, or a ticket kept elsewhere, which it can only link to. */
export type PrTicket = { number: number } | { key: string; url?: string };

export const prDisclosure = (from: number | string) =>
  `_Written by an AI agent from ${typeof from === 'number' ? `issue #${from}` : `ticket ${from}`} and opened as a draft. A person reviews it before it is merged._`;

const bullets = (items: string[]) => items.map((i) => `- ${i}`).join('\n');

function countLine(files: PrFacts['files']): string | undefined {
  if (!files.length) return undefined;
  const add = files.reduce((n, f) => n + f.additions, 0);
  const del = files.reduce((n, f) => n + f.deletions, 0);
  const shown = files.slice(0, 8).map((f) => `\`${f.path}\``).join(', ');
  const more = files.length > 8 ? ` and ${files.length - 8} more` : '';
  return `_${files.length} file${files.length === 1 ? '' : 's'} changed (+${add} −${del}): ${shown}${more}_`;
}

export function renderPrBody(i: PrTicket & { title: string; agent?: AgentPr; facts?: PrFacts }): string {
  const name = 'number' in i ? `#${i.number}` : i.key;
  // "Closes" means something to GitHub only for its own issues. Written about any other ticket it would promise what nobody does.
  const link = 'number' in i ? `Closes #${i.number}` : `Ticket: ${i.url ? `[${i.key}](${i.url})` : i.key}`;
  const a = i.agent;
  const changes = a?.changes.length ? a.changes : (i.facts?.commits ?? []).slice(0, 6).map((c) => one(c, 200));
  const counts = i.facts ? countLine(i.facts.files) : undefined;
  const makeup = i.facts ? renderComposition(i.facts.files) : '';
  const testing = a?.testing.length ? bullets(a.testing) : 'Not reported. Nothing here says the checks were run, so run them before marking this ready.';
  return [
    `## Summary\n\n${a?.summary ?? `Implements ${name}: ${one(i.title, 200)}.`}\n\n${link}`,
    (changes.length || counts || makeup) && `## Changes\n\n${[changes.length ? bullets(changes) : '', makeup, counts ?? ''].filter(Boolean).join('\n\n')}`,
    `## Testing\n\n${testing}`,
    a?.notes.length ? `## Notes\n\n${bullets(a.notes)}` : '',
    `---\n\n${prDisclosure('number' in i ? i.number : i.key)}`,
  ].filter(Boolean).join('\n\n');
}
