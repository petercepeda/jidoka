import { safeMarkdown } from './markdown-safe.js';
import type { Draft } from './model.js';
import { DEFAULT_DISCLOSURE } from './prompts/shared.js';
import type { Decision } from './refinement.js';
import { withDisclosure } from './review.js';
import { extractQuestions, type Question } from './runs.js';
import type { Store } from './store.js';
import type { TicketProvider } from './tickets.js';

/** What a spike found out (F2). The person may edit it, and what they read is what gets posted (H1). */
export interface Findings {
  text: string;
  questions: Question[];
  /** Every choice the person has made so far, in all rounds. */
  decisions: Decision[];
  /** The follow-up this round answered, if it answered one. */
  asked?: string;
  /** Set once it is on the ticket as a comment: exactly what was sent, and when. */
  posted?: { text: string; at: string };
}

/** Undefined means the run ended without saying anything, which is recorded differently from not finishing (F1). */
export function parseFindings(message: string | undefined, decisions: Decision[] = [], asked?: string): Findings | undefined {
  if (!message?.trim()) return undefined;
  const { questions, stripped } = extractQuestions(message);
  const text = stripped.trim();
  return text || questions.length ? { text, questions, decisions, ...(asked ? { asked } : {}) } : undefined;
}

const open = (f: Findings) => f.questions.map((q) => `- ${q.question} (${q.options.map((o) => o.label).join(' / ')})`);

/** The findings as a comment: the questions nobody has answered stay in, since the team is who answers them. */
export function findingsText(f: Findings): string {
  return safeMarkdown([f.text, ...(f.questions.length ? [['**Open questions**', '', ...open(f)].join('\n')] : [])].filter(Boolean).join('\n\n'));
}

/** The findings as the next round reads them, word for word (F4). */
export const findingsForRun = (f: Findings): string => [f.text, ...(f.questions.length ? [['Questions left open:', ...open(f)].join('\n')] : [])].filter(Boolean).join('\n\n');

export function readFindings(body: string): Findings | undefined {
  try { const f = JSON.parse(body) as Findings; return typeof f.text === 'string' && Array.isArray(f.questions) ? f : undefined; } catch { return undefined; }
}

export interface FindingsView { id: string; /** Posted or copied, so it no longer waits for the person. */ taken: boolean; createdAt: string; content: Findings }

/** The newest findings the person has not dismissed. */
export function findingsView(drafts: Draft[]): FindingsView | undefined {
  const d = drafts.filter((x) => x.kind === 'note' && x.status !== 'discarded').sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)).pop();
  const content = d && readFindings(d.body);
  return d && content ? { id: d.id, taken: d.status === 'submitted', createdAt: d.createdAt, content } : undefined;
}

export interface CommentDeps {
  store: Pick<Store, 'listWorkItems' | 'draftsForWorkItem' | 'setDraftStatus' | 'updateDraftBody'>;
  tickets: Pick<TicketProvider, 'getTicket' | 'hasComment' | 'addComment'>;
  disclosure?: string;
  now?: () => Date;
}

/** What posting would put on the ticket, for the person to read before they agree to it (H1). */
export type CommentPreview =
  | { ok: true; key: string; tracker: 'jira' | 'github'; /** The comment, exactly as it would be sent. */ text: string }
  | { ok: false; error: string; /** It is on the ticket already: an earlier post went through and only its answer was lost. */ already?: true };
export type CommentResult = { ok: true } | { ok: false; error: string };

interface Found { draft: Draft; content: Findings; key: string; tracker: 'jira' | 'github'; text: string }

function find(d: Pick<CommentDeps, 'store' | 'disclosure'>, draftId: string): Found | { error: string } {
  for (const item of d.store.listWorkItems()) {
    const draft = d.store.draftsForWorkItem(item.id).find((x) => x.id === draftId && x.kind === 'note' && x.status !== 'discarded');
    const content = draft && readFindings(draft.body);
    if (!draft || !content || !item.ticket) continue;
    if (content.posted) return { error: 'These findings are on the ticket already.' };
    return { draft, content, key: item.ticket.key, tracker: item.ticket.provider === 'jira' ? 'jira' : 'github', text: withDisclosure(findingsText(content), d.disclosure ?? DEFAULT_DISCLOSURE) };
  }
  return { error: 'These findings are no longer open.' };
}

function settle(d: CommentDeps, f: Found): void {
  d.store.updateDraftBody(f.draft.id, JSON.stringify({ ...f.content, posted: { text: f.text, at: (d.now?.() ?? new Date()).toISOString() } }));
  d.store.setDraftStatus(f.draft.id, 'submitted');
}

/** Changes the findings before they are posted. Posting sends what they say then (H1). */
export function editFindings(d: Pick<CommentDeps, 'store'>, draftId: string, text: string): { ok: true } | { ok: false; error: string } {
  const f = find(d, draftId);
  if ('error' in f) return { ok: false, error: f.error };
  if (posting.has(draftId)) return { ok: false, error: 'These are being posted now.' };
  if (!text.trim()) return { ok: false, error: 'There is nothing left to post. Dismiss them instead.' };
  d.store.updateDraftBody(f.draft.id, JSON.stringify({ ...f.content, text: text.trim() }));
  return { ok: true };
}

/** Reads the ticket now and says exactly what posting would add. Writes nothing to it. */
export async function previewComment(d: CommentDeps, draftId: string): Promise<CommentPreview> {
  const f = find(d, draftId);
  if ('error' in f) return { ok: false, error: f.error };
  try {
    const t = await d.tickets.getTicket(f.key);
    if (!t) return { ok: false, error: `${f.key} was not found, or you do not have access to it.` };
    if (await d.tickets.hasComment(f.key, f.text)) { settle(d, f); return { ok: false, error: 'The ticket has these findings already.', already: true }; }
    return { ok: true, key: f.key, tracker: f.tracker, text: f.text };
  } catch (e) { return { ok: false, error: `Could not read ${f.key}: ${(e as Error).message}` }; }
}

/** A second click while the first is still posting would find nothing there yet and post twice. */
const posting = new Set<string>();

/** Posts the findings as a comment on the ticket. Call only after the person agreed to the preview (H1). */
export async function postComment(d: CommentDeps, draftId: string): Promise<CommentResult> {
  const f = find(d, draftId);
  if ('error' in f) return { ok: false, error: f.error };
  if (posting.has(draftId)) return { ok: false, error: 'These are being posted already.' };
  posting.add(draftId);
  try {
    // A post whose answer was lost is there already. Looking first is what makes trying again safe.
    try { if (await d.tickets.hasComment(f.key, f.text)) { settle(d, f); return { ok: true }; } }
    catch (e) { return { ok: false, error: `Nothing was posted, because the comments on ${f.key} could not be read: ${(e as Error).message}` }; }
    let r;
    try { r = await d.tickets.addComment(f.key, f.text); }
    catch (e) { return { ok: false, error: `${(e as Error).message} The comment may or may not have been posted. Trying again is safe.` }; }
    if (!r.ok) return { ok: false, error: `Nothing was posted. ${r.error}` };
    settle(d, f);
    return { ok: true };
  } finally { posting.delete(draftId); }
}
