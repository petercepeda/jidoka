import type { Forge, PullRequestRef } from './forge.js';
import type { Draft } from './model.js';
import type { Store } from './store.js';
import type { Level, RiskGrade } from './risk/grade.js';
import { safeMarkdown } from './markdown-safe.js';
import { DEFAULT_DISCLOSURE, LABELS, LABEL_CAPS, LABEL_EMOJI, type Label } from './prompts/shared.js';

export interface ReviewComment {
  path: string;
  line: number;
  /** The label that sets the comment's register (D3). Null when the run forgot one: shown, never invented. */
  label: Label | null;
  body: string;
  /** The person can leave a comment out without deleting it. */
  included: boolean;
  /** The line is not in the pull request's diff, so GitHub would refuse it. Left out and cannot be ticked. */
  offDiff?: boolean;
}

export interface RiskSnapshot {
  grade: Level;
  likelihood: Level;
  impact: Level;
  reasons: string[];
  listSource: string;
  /** Counted by software, shown beside the grade so it can be checked. */
  facts?: { filesChanged: number; linesChanged: number; testFilesChanged: number; sourceFilesChanged: number };
}

export const riskSnapshot = (r: RiskGrade): RiskSnapshot => ({
  grade: r.grade, likelihood: r.likelihood, impact: r.impact, reasons: r.reasons, listSource: r.listSource,
  facts: { filesChanged: r.facts.filesChanged, linesChanged: r.facts.linesChanged, testFilesChanged: r.facts.testFilesChanged, sourceFilesChanged: r.facts.sourceFilesChanged },
});

/** One main area of the change, not one file (a short list a reviewer can hold in their head). */
export interface OverviewPart { title: string; summary: string; files: string[]; lookFirst: boolean }

/** A plain explanation of the pull request for the reviewer. Visible in the app only (D5). */
export interface PrOverview {
  whatChanged: string;
  parts: OverviewPart[];
  /** What the run inferred rather than read in the code. */
  unsure: string[];
  checkByHand: string[];
}

/** What a review draft holds. Stored as the draft's body. */
export interface ReviewDraftContent {
  prRef?: PullRequestRef;
  prTitle?: string;
  /** The run's free-text notes, kept as the fallback when no structured overview came back. Never sent to the host (D5). */
  briefing: string;
  /** Structured overview for the reviewer. Never sent to the host (D5). */
  overview?: PrOverview;
  summary: string;
  comments: ReviewComment[];
  risk?: RiskSnapshot;
}

const FENCE = /```jidoka-review\s*\n([\s\S]*?)\n```/;
const LABEL_RE = new RegExp(`^\\s*\\**\\s*(${LABELS.join('|')})\\b\\**\\s*[:\\-—]?\\s*`, 'i');

export function commentLabel(body: string): Label | null {
  const m = LABEL_RE.exec(body);
  return m ? (LABELS.find((l) => l.toLowerCase() === m[1]!.toLowerCase()) ?? null) : null;
}

/** Sentences of explanation: code blocks and suggested changes are the fix, outside the cap (D3). */
export function explanationSentences(body: string): number {
  const text = body.replace(/```[\s\S]*?```/g, ' ').replace(LABEL_RE, '');
  return text.split(/[.!?]+(?:\s|$)/).filter((s) => /[\p{L}\p{N}]/u.test(s)).length;
}

export function parseReviewDraft(finalMessage: string, extra: { prRef?: PullRequestRef; prTitle?: string; risk?: RiskSnapshot } = {}): { content: ReviewDraftContent; problems: string[] } {
  const problems: string[] = [];
  const m = FENCE.exec(finalMessage);
  const briefing = finalMessage.replace(FENCE, '').replace(/\n{3,}/g, '\n\n').trim();
  const content: ReviewDraftContent = { ...extra, briefing, summary: '', comments: [] };
  if (!m) return { content, problems: ['The run did not return a review block, so there are no draft comments.'] };
  let parsed: any;
  try { parsed = JSON.parse(m[1]!); } catch { return { content, problems: ['The review block was not valid JSON, so there are no draft comments.'] }; }
  content.summary = typeof parsed?.summary === 'string' ? safeMarkdown(parsed.summary.trim()) : '';
  const overview = readOverview(parsed?.overview);
  if (overview) content.overview = overview;
  else problems.push('The run did not return a usable overview, so the app shows its free-text notes instead.');
  for (const c of Array.isArray(parsed?.comments) ? parsed.comments : []) {
    if (!c || typeof c.path !== 'string' || !c.path.trim() || !Number.isInteger(c.line) || c.line < 1 || typeof c.body !== 'string' || !c.body.trim()) {
      problems.push('A comment was skipped because it lacked a file, a line or text.');
      continue;
    }
    const label = commentLabel(c.body);
    const where = `${c.path}:${c.line}`;
    if (!label) problems.push(`The comment on ${where} has no label, so its tone is unset.`);
    else if (explanationSentences(c.body) > LABEL_CAPS[label]) problems.push(`The ${label} on ${where} runs longer than ${LABEL_CAPS[label]} sentence${LABEL_CAPS[label] === 1 ? '' : 's'}.`);
    content.comments.push({ path: c.path.trim(), line: c.line, label, body: safeMarkdown(c.body.trim()), included: true });
  }
  return { content, problems };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : []);

function readOverview(o: any): PrOverview | undefined {
  if (!o || typeof o.whatChanged !== 'string' || !o.whatChanged.trim() || !Array.isArray(o.parts)) return undefined;
  const parts: OverviewPart[] = [];
  for (const p of o.parts.slice(0, 6)) {
    if (!p || typeof p.title !== 'string' || !p.title.trim() || typeof p.summary !== 'string') continue;
    parts.push({ title: p.title.trim(), summary: p.summary.trim(), files: strings(p.files), lookFirst: p.lookFirst === true });
  }
  return parts.length ? { whatChanged: o.whatChanged.trim(), parts, unsure: strings(o.unsure), checkByHand: strings(o.checkByHand) } : undefined;
}

export const serializeReview = (c: ReviewDraftContent): string => JSON.stringify(c);

export function deserializeReview(body: string): ReviewDraftContent | undefined {
  try {
    const c = JSON.parse(body);
    if (!c || typeof c.briefing !== 'string' || typeof c.summary !== 'string' || !Array.isArray(c.comments)) return undefined;
    return c as ReviewDraftContent;
  } catch { return undefined; }
}

/** The line older drafts stored in their summary; stripped so it never doubles the current byline. */
const LEGACY_DISCLOSURE = '_Drafted by an AI agent on behalf of the reviewer._';

/** The disclosure is one fixed literal, appended once, however the summary was edited (D1). */
export function withDisclosure(summary: string, line = DEFAULT_DISCLOSURE): string {
  const stripped = [line, LEGACY_DISCLOSURE].reduce((t, l) => t.split(l).join(''), summary).trim();
  return stripped ? `${stripped}\n\n${line}` : line;
}

/** "1 ⚠️ Issue, 2 💡 Suggestions": counted from the comments that will be sent, so edits and exclusions stay true. */
export function countsLine(comments: { label: Label | null; included: boolean; body: string }[]): string {
  const n = new Map<Label, number>();
  for (const c of comments) if (c.included && c.body.trim() && c.label) n.set(c.label, (n.get(c.label) ?? 0) + 1);
  return LABELS.filter((l) => n.get(l)).map((l) => { const k = n.get(l)!; return `${k} ${LABEL_EMOJI[l]} ${l}${k === 1 ? '' : 's'}`; }).join(', ');
}

/** One line of risk, from the counted grade. It says where to look; it does not approve or block. */
export function riskLine(r: RiskSnapshot | undefined): string {
  if (!r) return '';
  const f = r.facts;
  const counts = f ? ` · ${f.filesChanged} file${f.filesChanged === 1 ? '' : 's'}, ${f.linesChanged} line${f.linesChanged === 1 ? '' : 's'}, ${f.testFilesChanged} test file${f.testFilesChanged === 1 ? '' : 's'}` : '';
  const why = r.reasons.length ? `\n${r.reasons.map((x) => `- ${x}`).join('\n')}` : '';
  return `**Merge risk: ${r.grade}** (likelihood ${r.likelihood}, impact ${r.impact})${counts}${why}`;
}

/** The posted comment opens with its label's emoji; the stored text stays plain. */
export function emojiComment(body: string): string {
  const b = body.trim();
  const l = commentLabel(b);
  return l && !b.startsWith(LABEL_EMOJI[l]) ? `${LABEL_EMOJI[l]} ${b}` : b;
}

/** Exactly what would go to the host: assessment, counts, risk and the byline, and only the included comments. No briefing (D5). */
export function toPendingReview(c: ReviewDraftContent, disclosure = DEFAULT_DISCLOSURE) {
  const counts = countsLine(c.comments);
  const parts = [safeMarkdown(c.summary.split(disclosure).join('').split(LEGACY_DISCLOSURE).join('').trim()), counts, riskLine(c.risk)].filter(Boolean);
  return {
    summary: withDisclosure(parts.join('\n\n'), disclosure),
    comments: c.comments.filter((x) => x.included && !x.offDiff && x.body.trim()).map((x) => ({ path: x.path, line: x.line, body: emojiComment(safeMarkdown(x.body.trim())) })),
  };
}

export type SendReviewResult = { ok: true } | { ok: false; error: string; existingPending?: boolean };

/**
 * Creates the pending review on the host. It never submits (D2). The person's edits are saved first so a
 * failed send loses nothing, and the draft only moves on once the host confirms a pending review exists.
 */
export async function sendReviewDraft(deps: { store: Store; forge: Pick<Forge, 'createPendingReview'>; disclosure?: string }, draftId: string, edited?: ReviewDraftContent, opts: { replace?: boolean } = {}): Promise<SendReviewResult> {
  const draft = deps.store.getDraft(draftId);
  if (!draft || draft.kind !== 'review') return { ok: false, error: 'That review draft no longer exists.' };
  if (draft.status !== 'draft') return { ok: false, error: draft.status === 'pending_on_host' ? 'A pending review was already created from this draft.' : 'This draft is no longer open.' };
  const content = edited ?? deserializeReview(draft.body);
  if (!content) return { ok: false, error: 'This draft could not be read.' };
  if (edited) deps.store.updateDraftBody(draftId, serializeReview(edited));
  if (!content.prRef) return { ok: false, error: 'No pull request is linked to this draft.' };
  const out = toPendingReview(content, deps.disclosure);
  if (out.comments.length === 0 && !content.summary.trim()) return { ok: false, error: 'There is nothing to send: no summary and no included comments.' };
  const r = await deps.forge.createPendingReview(content.prRef, out.summary, out.comments, opts);
  if (!r.ok) return r;
  // The review that was replaced on the host is gone, so its draft is no longer "pending there".
  if (opts.replace) for (const d of deps.store.draftsForWorkItem(draft.workItemId)) if (d.id !== draftId && d.kind === 'review' && d.status === 'pending_on_host') deps.store.setDraftStatus(d.id, 'discarded');
  deps.store.setDraftStatus(draftId, 'pending_on_host');
  return { ok: true };
}

export interface ReviewDraftView { id: string; status: Draft['status']; createdAt: string; content?: ReviewDraftContent; unreadable?: true }
export const reviewDraftViews = (drafts: Draft[]): ReviewDraftView[] =>
  drafts.filter((d) => d.kind === 'review' && (d.status === 'draft' || d.status === 'pending_on_host')).map((d) => {
    const content = deserializeReview(d.body);
    return { id: d.id, status: d.status, createdAt: d.createdAt, ...(content ? { content } : { unreadable: true as const }) };
  });

export const labelCap = (l: Label): number => LABEL_CAPS[l];
export type { Label };
