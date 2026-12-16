import type { PullRequestRef, Forge, ReviewThreadDetail } from './forge.js';
import type { Draft } from './model.js';
import type { Store } from './store.js';
import { DEFAULT_DISCLOSURE, REPLIES_BLOCK } from './prompts/shared.js';
import { safeMarkdown } from './markdown-safe.js';
import { withDisclosure } from './review.js';

const FENCE = new RegExp('```' + REPLIES_BLOCK + '\\s*\\n([\\s\\S]*?)\\n```', 'g');

/** One reply to one thread. The reviewer's words are kept beside it so the person can judge the reply. */
export interface ReplyItem {
  threadId: string;
  path?: string;
  line?: number;
  commenter: string;
  /** What the reviewer said, shortened. */
  excerpt: string;
  /** The reply as it will be posted, before the byline. */
  body: string;
  /** True when the run changed code for this thread. */
  changed: boolean;
  included: boolean;
  /** How many comments the thread had when this was drafted, so a later reviewer comment makes it answerable again. */
  seen?: number;
  /** Set once the reply is posted on the pull request, so a retry never posts it twice. */
  sent?: boolean;
}
export interface ReplyDraftContent {
  prRef: PullRequestRef;
  prTitle?: string;
  branch: string;
  /** Commits the run added to the branch, counted by git. */
  pushed: number;
  replies: ReplyItem[];
  /** Things the person should know about how this draft came out. */
  problems: string[];
}

const clip = (t: string, n: number): string => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);

/** Reads the run's closing block. A thread the run skipped gets an empty, excluded reply, never an invented one. */
export function parseReplies(finalMessage: string | undefined, threads: ReviewThreadDetail[]): { replies: ReplyItem[]; problems: string[] } {
  const problems: string[] = [];
  const blocks = [...(finalMessage ?? '').matchAll(FENCE)];
  let parsed: any;
  if (!blocks.length) problems.push('The run did not return its replies, so the reply boxes are empty.');
  else { try { parsed = JSON.parse(blocks[blocks.length - 1]![1]!); } catch { problems.push('The run\'s replies were not valid JSON, so the reply boxes are empty.'); } }
  const byId = new Map<string, { reply: string; changed: boolean }>();
  for (const r of Array.isArray(parsed?.replies) ? parsed.replies : []) {
    if (r && typeof r.threadId === 'string' && typeof r.reply === 'string' && r.reply.trim()) byId.set(r.threadId, { reply: r.reply.trim(), changed: r.changed === true });
  }
  const replies = threads.map((t): ReplyItem => {
    const first = t.comments[0];
    const got = byId.get(t.id);
    return {
      threadId: t.id, ...(t.path ? { path: t.path } : {}), ...(t.line ? { line: t.line } : {}),
      commenter: first?.author ?? '', excerpt: clip((first?.body ?? '').replace(/\s+/g, ' ').trim(), 240),
      body: safeMarkdown(got?.reply ?? ''), changed: got?.changed ?? false, included: !!got, seen: t.comments.length,
    };
  });
  const missing = replies.filter((r) => !r.body).length;
  if (missing && blocks.length && !problems.length) problems.push(`The run left ${missing} thread${missing === 1 ? '' : 's'} without a reply. Write one or leave it out.`);
  return { replies, problems };
}

export const serializeReplies = (c: ReplyDraftContent): string => JSON.stringify(c);
export function deserializeReplies(body: string): ReplyDraftContent | undefined {
  try {
    const c = JSON.parse(body);
    return c && c.prRef && Array.isArray(c.replies) && typeof c.branch === 'string' ? (c as ReplyDraftContent) : undefined;
  } catch { return undefined; }
}

export interface ReplyDraftView { id: string; status: Draft['status']; createdAt: string; content?: ReplyDraftContent; unreadable?: true }
export const replyDraftViews = (drafts: Draft[]): ReplyDraftView[] =>
  drafts.filter((d) => d.kind === 'reply' && (d.status === 'draft' || d.status === 'pending_on_host' || d.status === 'submitted')).map((d) => {
    const content = deserializeReplies(d.body);
    return { id: d.id, status: d.status, createdAt: d.createdAt, ...(content ? { content } : { unreadable: true as const }) };
  });

/** Threads already answered in Jidoka, so they are not offered twice: drafted (not posted yet) or posted. A new reviewer comment makes a thread answerable again. */
export function repliedThreads(threads: ReviewThreadDetail[], drafts: Draft[]): Map<string, 'drafted' | 'posted'> {
  const out = new Map<string, 'drafted' | 'posted'>();
  for (const d of drafts) {
    if (d.kind !== 'reply' || d.status === 'discarded') continue;
    const c = deserializeReplies(d.body);
    for (const r of c?.replies ?? []) {
      if (!r.body.trim() || !(r.included || r.sent)) continue; // a thread the run skipped was not answered
      const t = threads.find((x) => x.id === r.threadId);
      if (!t) continue;
      const known = r.seen === undefined ? Infinity : r.seen + (r.sent ? 1 : 0); // our own posted reply is one more comment
      if (t.comments.length <= known) out.set(t.id, r.sent ? 'posted' : out.get(t.id) ?? 'drafted');
    }
  }
  return out;
}

export type SendRepliesResult = { ok: true; posted: number } | { ok: false; error: string };

/**
 * Posts the included replies on the pull request's threads. The person chose those threads, and the reply goes out with the
 * byline. The code was already pushed. Progress is saved after every reply, so a failure part-way never repeats the ones that went out.
 */
export async function sendReplyDraft(deps: { store: Store; forge: Pick<Forge, 'replyToThread'>; disclosure?: string }, draftId: string, edited?: ReplyDraftContent): Promise<SendRepliesResult> {
  const { store, forge } = deps;
  const draft = store.getDraft(draftId);
  if (!draft || draft.kind !== 'reply') return { ok: false, error: 'That reply draft no longer exists.' };
  if (draft.status !== 'draft') return { ok: false, error: draft.status === 'discarded' ? 'This draft is no longer open.' : 'These replies are already posted.' };
  const content = edited ?? deserializeReplies(draft.body);
  if (!content) return { ok: false, error: 'This draft could not be read.' };
  if (edited) store.updateDraftBody(draftId, serializeReplies(edited));
  const todo = content.replies.filter((r) => r.included && r.body.trim() && !r.sent);
  const already = content.replies.filter((r) => r.sent).length;
  if (!todo.length && !already) return { ok: false, error: 'There is nothing to send: no reply is included.' };
  let posted = 0;
  for (const r of todo) {
    const res = await forge.replyToThread(r.threadId, withDisclosure(safeMarkdown(r.body.trim()), deps.disclosure ?? DEFAULT_DISCLOSURE));
    if (!res.ok) {
      store.updateDraftBody(draftId, serializeReplies(content));
      return { ok: false, error: `Posted ${already + posted} of ${already + todo.length} replies. ${res.error}. Send again to post the rest; the ones already posted are not repeated.` };
    }
    r.sent = true; posted++;
    store.updateDraftBody(draftId, serializeReplies(content));
  }
  store.setDraftStatus(draftId, 'submitted');
  return { ok: true, posted: already + posted };
}

/**
 * Straight after a run files its replies, posts them, so there is no extra step. If that fails the draft stays open
 * with the reason on it, and the person can send it again.
 */
export async function autoSendReplies(deps: { store: Store; forge: Pick<Forge, 'replyToThread'>; disclosure?: string }, draftId: string): Promise<SendRepliesResult | undefined> {
  const draft = deps.store.getDraft(draftId);
  const content = draft && draft.kind === 'reply' && draft.status === 'draft' ? deserializeReplies(draft.body) : undefined;
  if (!content || !content.replies.some((r) => r.included && r.body.trim() && !r.sent)) return undefined; // nothing to post: the person writes them
  const r = await sendReplyDraft(deps, draftId);
  if (!r.ok) {
    const now = deserializeReplies(deps.store.getDraft(draftId)?.body ?? '') ?? content;
    deps.store.updateDraftBody(draftId, serializeReplies({ ...now, problems: [...now.problems.filter((p) => !p.startsWith('Could not post')), `Could not post them yet: ${r.error}`] }));
  }
  return r;
}
