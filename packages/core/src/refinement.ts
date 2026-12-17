import { safeMarkdown } from './markdown-safe.js';
import type { Draft } from './model.js';
import { extractQuestions, type Question } from './runs.js';

/** Better text for a ticket, proposed by a refine run. Every line says where it comes from (F5). */
export const REFINEMENT_BLOCK = 'jidoka-ticket';
const FENCE = new RegExp('```' + REFINEMENT_BLOCK + '\\s*\\n([\\s\\S]*?)(?:\\n```|$)');

export type LineSource = 'stated' | 'derived' | 'convention' | 'decided';
export interface ProposedLine {
  text: string;
  /** Absent when the agent did not say, which is shown rather than filled in. */
  from?: LineSource;
  /** For a derived line: the file or commit it rests on. */
  where?: string;
}
/** A choice the person made about an open question, carried into the next round. */
export interface Decision { question: string; choice: string }

export interface Refinement {
  /** A clearer title, when the one it has would mislead. */
  title?: string;
  sections: { heading: string; lines: ProposedLine[] }[];
  /** What only the ticket's owner can answer. Left visible: an invented requirement gets built. */
  open: string[];
  /** Open questions with concrete answers to choose from (F7). */
  questions: Question[];
  /** Every choice the person has made so far, in all rounds. */
  decisions: Decision[];
  /** What the ticket said when this was proposed. An update is refused once it says something else. */
  basedOn?: { description: string };
  /** Set once the text was written to the ticket: exactly what was sent, and when. */
  written?: { text: string; at: string };
}

const SOURCES: readonly string[] = ['stated', 'derived', 'convention', 'decided'];
const str = (v: unknown, n: number) => (typeof v === 'string' ? v.trim().slice(0, n) : '');
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const obj = (v: unknown) => (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;

function line(v: unknown): ProposedLine | undefined {
  const o = typeof v === 'string' ? { text: v } : obj(v);
  // A bullet of its own would become a bullet inside a bullet when the list is put together.
  const text = str(o.text, 4000).replace(/^[-*]\s+/, '');
  if (!text) return undefined;
  const from = str(o.from, 20).toLowerCase();
  const where = str(o.where, 300);
  return { text, ...(SOURCES.includes(from) ? { from: from as LineSource } : {}), ...(where ? { where } : {}) };
}

/**
 * The proposal in a run's closing message. Text that is not in the agreed shape is kept as it is, with no source
 * claimed for it. Undefined means the run ended without proposing anything, which is an answer too (F1).
 */
export function parseRefinement(message: string | undefined, decisions: Decision[] = []): Refinement | undefined {
  if (!message?.trim()) return undefined;
  const { questions, stripped } = extractQuestions(message);
  const raw = FENCE.exec(stripped)?.[1];
  let o: Record<string, unknown> = {};
  if (raw !== undefined) try { o = obj(JSON.parse(raw)); } catch { /* kept as it is, below */ }
  const sections = arr(o.sections).map((s) => ({ heading: str(obj(s).heading, 120).replace(/^#+\s*/, ''), lines: arr(obj(s).lines).map(line).filter((l) => l !== undefined) })).filter((s) => s.lines.length);
  const title = str(o.title, 250).replace(/\s+/g, ' ');
  const rest = { open: arr(o.open).map((q) => str(q, 500)).filter(Boolean), questions, decisions };
  if (sections.length) return { ...(title ? { title } : {}), sections, ...rest };
  const text = (raw ?? stripped).trim();
  return text ? { sections: [{ heading: '', lines: [{ text }] }], ...rest } : undefined;
}

/** The proposal as ticket text, ready to paste: no sources, and every question nobody has answered still in it. */
export function refinementText(r: Refinement): string {
  const list = (items: string[]) => (items.length === 1 ? items[0]! : items.map((t) => `- ${t.replace(/\n/g, '\n  ')}`).join('\n'));
  const open = [...r.open, ...r.questions.map((q) => `${q.question} (${q.options.map((o) => o.label).join(' / ')})`)];
  return safeMarkdown([
    ...r.sections.map((s) => `${s.heading ? `## ${s.heading}\n\n` : ''}${list(s.lines.map((l) => l.text))}`),
    ...(open.length ? [`## Open questions\n\n${open.map((q) => `- ${q}`).join('\n')}`] : []),
  ].join('\n\n'));
}

/** The proposal as the next round reads it, sources included, so it does not have to work them out again (F4). */
export function refinementWithSources(r: Refinement): string {
  return [
    ...(r.title ? [`Title: ${r.title}`] : []),
    ...r.sections.map((s) => [`## ${s.heading}`, ...s.lines.map((l) => `- ${l.text} [${l.from ?? 'no source given'}${l.where ? `: ${l.where}` : ''}]`)].join('\n')),
    ...(r.open.length || r.questions.length ? [['## Open questions', ...r.open.map((q) => `- ${q}`), ...r.questions.map((q) => `- ${q.question} (${q.options.map((o) => o.label).join(' / ')})`)].join('\n')] : []),
  ].join('\n\n');
}

export const serializeRefinement = (r: Refinement): string => JSON.stringify(r);
export function readRefinement(body: string): Refinement | undefined {
  try { const r = JSON.parse(body) as Refinement; return Array.isArray(r.sections) ? r : undefined; } catch { return undefined; }
}

export interface RefinementView { id: string; /** The person has copied it or updated the ticket with it, so it no longer waits for them. */ taken: boolean; createdAt: string; content: Refinement }

/** The newest proposal the person has not dismissed. */
export function refinementView(drafts: Draft[]): RefinementView | undefined {
  const d = drafts.filter((x) => x.kind === 'ticket_text' && x.status !== 'discarded').sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).pop();
  const content = d && readRefinement(d.body);
  return d && content ? { id: d.id, taken: d.status === 'submitted', createdAt: d.createdAt, content } : undefined;
}
