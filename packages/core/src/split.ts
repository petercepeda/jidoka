import { safeMarkdown } from './markdown-safe.js';
import type { Draft } from './model.js';
import { DEFAULT_DISCLOSURE } from './prompts/shared.js';
import type { Decision } from './refinement.js';
import { withDisclosure } from './review.js';
import { extractQuestions, type Question } from './runs.js';
import type { Store } from './store.js';
import { createSubtasks, planSubtasks, sameText, sameTitle } from './tickets-ops.js';
import type { TicketProvider } from './tickets.js';

/** One smaller ticket cut from a bigger one. */
export interface SplitPiece {
  title: string;
  text: string;
  /** Set once the tracker has it. Without a key it was found there already, so nothing was created for it. */
  done?: { at: string; key?: string };
}
export interface Split {
  /** Why it was cut here and in what order to take the pieces. For the person only: it is never sent anywhere. */
  overview: string;
  pieces: SplitPiece[];
  questions: Question[];
  /** Every choice the person has made so far, in all rounds. */
  decisions: Decision[];
  /** What the ticket said, and which children it already had, when this was proposed. */
  basedOn?: { description: string; existing: string[] };
}

/** Jira refuses a longer title, and neither tracker takes one with a line break in it. */
const TITLE_MAX = 250;
const cleanTitle = (t: string) => t.replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX).trim();

/**
 * The split in a run's closing message (F6): each level-three heading is a title and what sits under it is its text.
 * Headings inside a code block are code. A bigger heading ends the piece above it, so a closing remark to the reader is
 * not created as part of the last ticket. Undefined means the run ended without saying anything (F1).
 */
export function parseSplit(message: string | undefined, decisions: Decision[] = []): Split | undefined {
  if (!message?.trim()) return undefined;
  const { questions, stripped } = extractQuestions(message);
  const overview: string[] = [], found: { title: string; lines: string[] }[] = [];
  let into = overview, fence: string | undefined;
  for (const l of stripped.replace(/\r\n/g, '\n').split('\n')) {
    const mark = /^\s*(`{3,}|~{3,})(.*)$/.exec(l);
    if (mark && !fence) fence = mark[1]!;
    else if (mark && fence && mark[1]![0] === fence[0] && mark[1]!.length >= fence.length && !mark[2]!.trim()) fence = undefined;
    const h = fence || mark ? undefined : /^(#{1,3})\s+(.*?)\s*#*\s*$/.exec(l);
    const title = h?.[1] === '###' ? cleanTitle(h[2]!.replace(/^\*\*(.*)\*\*$/, '$1')) : '';
    if (title) { found.push({ title, lines: [] }); into = found[found.length - 1]!.lines; continue; }
    if (h && h[1] !== '###') into = overview;
    into.push(l);
  }
  const pieces: SplitPiece[] = [];
  for (const f of found) {
    // Titles tell the pieces apart when a retry skips what exists (H3), so two of the same would lose one of them.
    let title = f.title;
    for (let n = 2; pieces.some((p) => sameTitle(p.title, title)); n++) title = `${f.title.slice(0, TITLE_MAX - 5)} (${n})`;
    pieces.push({ title, text: f.lines.join('\n').trim() });
  }
  const split = { overview: overview.join('\n').trim(), pieces, questions, decisions };
  return split.overview || pieces.length || questions.length ? split : undefined;
}

/** Where a created ticket is, worked out from its parent's address, since both are on the same tracker. */
export function childUrl(parent: { key: string; url?: string }, key: string): string | undefined {
  const tail = (k: string) => k.slice(k.indexOf('#') + 1), from = tail(parent.key);
  return parent.url?.endsWith(`/${from}`) ? parent.url.slice(0, -from.length) + tail(key) : undefined;
}

/** The split as the next round reads it (F4). Pieces the tracker already has are left out: the run is told of those apart. */
export function splitForRun(s: Split): string {
  return [
    ...(s.overview ? [s.overview] : []),
    ...s.pieces.filter((p) => !p.done).map((p) => `### ${p.title}\n\n${p.text}`.trim()),
    ...(s.questions.length ? [['Questions left open:', ...s.questions.map((q) => `- ${q.question} (${q.options.map((o) => o.label).join(' / ')})`)].join('\n')] : []),
  ].join('\n\n');
}

export function readSplit(body: string): Split | undefined {
  try { const s = JSON.parse(body) as Split; return Array.isArray(s.pieces) ? s : undefined; } catch { return undefined; }
}

export interface SplitView { id: string; /** The person has created what they wanted from it, so it no longer waits for them. */ taken: boolean; createdAt: string; content: Split }

/** The newest split the person has not dismissed. */
export function splitView(drafts: Draft[]): SplitView | undefined {
  const d = drafts.filter((x) => x.kind === 'subtasks' && x.status !== 'discarded').sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).pop();
  const content = d && readSplit(d.body);
  return d && content ? { id: d.id, taken: d.status === 'submitted', createdAt: d.createdAt, content } : undefined;
}

export interface SplitDeps {
  store: Pick<Store, 'listWorkItems' | 'draftsForWorkItem' | 'setDraftStatus' | 'updateDraftBody'>;
  tickets: Pick<TicketProvider, 'getTicket' | 'listSubtaskTitles' | 'whyNoSubtasks' | 'createSubtask'>;
  disclosure?: string;
  now?: () => Date;
}

/** What creating the chosen pieces would do, for the person to read before they agree to it (H1, H3). */
export type SplitPreview =
  | { ok: true; key: string; tracker: 'jira' | 'github'; /** Each ticket exactly as it would be sent. */ create: { title: string; text: string }[]; /** Chosen, but the ticket has them already. */ existing: string[]; /** Chosen, but over the limit for one click. */ later: number; /** The ticket was edited after it was split. */ changed: boolean }
  | { ok: false; error: string; /** Every chosen piece is there already, so there is nothing to agree to. */ already?: true };
export type SplitResult = { ok: true; created: number } | { ok: false; error: string; created: number };

interface Found { draft: Draft; content: Split; key: string; tracker: 'jira' | 'github' }

function find(d: SplitDeps, draftId: string): Found | undefined {
  for (const item of d.store.listWorkItems()) {
    const draft = d.store.draftsForWorkItem(item.id).find((x) => x.id === draftId && x.kind === 'subtasks' && x.status !== 'discarded');
    const content = draft && readSplit(draft.body);
    if (draft && content && item.ticket) return { draft, content, key: item.ticket.key, tracker: item.ticket.provider === 'jira' ? 'jira' : 'github' };
  }
  return undefined;
}
const GONE = 'This split is no longer open.';

const save = (d: SplitDeps, f: Found) => d.store.updateDraftBody(f.draft.id, JSON.stringify(f.content));
function settle(d: SplitDeps, f: Found, title: string, key?: string): void {
  const p = f.content.pieces.find((x) => sameTitle(x.title, title));
  if (p) p.done = { at: (d.now?.() ?? new Date()).toISOString(), ...(key ? { key } : {}) };
  save(d, f);
}
const chosen = (d: SplitDeps, f: Found, picks: number[]) => f.content.pieces
  .filter((p, i) => picks.includes(i) && !p.done)
  .map((p) => ({ title: p.title, markdown: withDisclosure(safeMarkdown(p.text), d.disclosure ?? DEFAULT_DISCLOSURE) }));

/** Changes one piece before it is created. What is created is what the draft says then (H3). */
export function editPiece(d: Pick<SplitDeps, 'store'>, draftId: string, index: number, to: { title: string; text: string }): { ok: true } | { ok: false; error: string } {
  const deps = d as SplitDeps;
  const f = find(deps, draftId), p = f?.content.pieces[index];
  if (!f || !p) return { ok: false, error: GONE };
  if (creating.has(draftId)) return { ok: false, error: 'These are being created now.' };
  if (p.done) return { ok: false, error: 'This one is already on the ticket. Change it there.' };
  const title = cleanTitle(to.title);
  if (!title) return { ok: false, error: 'Give it a title.' };
  if (f.content.pieces.some((x, i) => i !== index && sameTitle(x.title, title))) return { ok: false, error: 'Another one here already has that title.' };
  p.title = title;
  p.text = to.text.trim();
  save(deps, f);
  return { ok: true };
}

/** Asks the tracker what is there now and says what creating these pieces would add. Creates nothing. */
export async function previewSplit(d: SplitDeps, draftId: string, picks: number[]): Promise<SplitPreview> {
  const f = find(d, draftId);
  if (!f) return { ok: false, error: GONE };
  const items = chosen(d, f, picks);
  if (!items.length) return { ok: false, error: 'Choose at least one to create.' };
  try {
    const t = await d.tickets.getTicket(f.key);
    if (!t) return { ok: false, error: `${f.key} was not found, or you do not have access to it.` };
    const no = await d.tickets.whyNoSubtasks(f.key);
    if (no) return { ok: false, error: no };
    const plan = planSubtasks(await d.tickets.listSubtaskTitles(f.key), items);
    for (const title of plan.skipped) settle(d, f, title);
    if (!plan.toCreate.length) {
      d.store.setDraftStatus(f.draft.id, 'submitted');
      return { ok: false, error: `${f.key} already has ${items.length === 1 ? 'this one' : 'all of these'}.`, already: true };
    }
    return {
      ok: true, key: f.key, tracker: f.tracker, create: plan.toCreate.map((i) => ({ title: i.title, text: i.markdown })), existing: plan.skipped, later: plan.deferred.length,
      changed: !!f.content.basedOn && !sameText(f.content.basedOn.description, t.description),
    };
  } catch (e) { return { ok: false, error: `Could not read ${f.key}: ${(e as Error).message}` }; }
}

/** A second click while the first is still creating would find nothing there yet and make everything twice. */
const creating = new Set<string>();

/** Creates the chosen pieces under the ticket, one at a time (H3). Call only after the person agreed to the preview (H1). */
export async function createSplit(d: SplitDeps, draftId: string, picks: number[]): Promise<SplitResult> {
  const f = find(d, draftId);
  if (!f) return { ok: false, error: GONE, created: 0 };
  if (creating.has(draftId)) return { ok: false, error: 'These are already being created.', created: 0 };
  creating.add(draftId);
  try {
    let out;
    // Each one is recorded as soon as it exists, so the app closing partway forgets none of them.
    try { out = await createSubtasks(d.tickets, f.key, chosen(d, f, picks), undefined, (title, id) => settle(d, f, title, id)); }
    catch (e) { return { ok: false, error: `Nothing was created, because what ${f.key} already has could not be read: ${(e as Error).message}`, created: 0 }; }
    for (const title of out.skipped) settle(d, f, title);
    const created = out.created.length;
    if (out.failed) {
      const { title, error, unsure } = out.failed;
      return {
        ok: false, created,
        error: `${created ? `${created} created, then it stopped. ` : ''}${unsure ? `"${title}" may or may not have been created: ${error}` : `"${title}" was not created: ${error}`} Trying again is safe: what ${f.key} already has is skipped.`,
      };
    }
    if (!out.deferred.length) d.store.setDraftStatus(f.draft.id, 'submitted');
    return { ok: true, created };
  } finally { creating.delete(draftId); }
}
