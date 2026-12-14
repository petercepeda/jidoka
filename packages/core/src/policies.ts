import type { RunKind } from './model.js';
import { NO_PR_DISCOVERY_KINDS } from './model.js';

/**
 * Small pure decisions that encode product policy. Kept free of I/O so each has a test that names
 * the hazard it exists for.
 */

// ---------------------------------------------------------------- A5: automatic fixing of failing checks

export interface AutoFixInput {
  enabled: boolean;
  /** Check state at the previous sweep, and now. */
  previous: 'passing' | 'failing' | 'pending' | null;
  current: 'passing' | 'failing' | 'pending' | null;
  draft: boolean;
  /** Head commit now, and the one an automatic attempt was last made against. */
  headSha: string;
  lastAutoFixSha?: string;
  /** Whether a run is already live on the branch. */
  liveRunOnBranch: boolean;
}

/**
 * Whether to start an automatic fix. Off by default; when on, only on the way into failure, once per
 * pull request, never onto a live run, never on a draft. Manual buttons are not subject to this:
 * a person asks each time.
 */
export function shouldAutoFix(i: AutoFixInput): { start: boolean; why: string } {
  if (!i.enabled) return { start: false, why: 'disabled' };
  if (i.current !== 'failing') return { start: false, why: 'not failing' };
  if (i.previous === 'failing') return { start: false, why: 'already failing at the last sweep' };
  if (i.draft) return { start: false, why: 'draft' };
  if (i.liveRunOnBranch) return { start: false, why: 'a run is live on this branch' };
  if (i.lastAutoFixSha !== undefined) return { start: false, why: 'already attempted once for this pull request' };
  return { start: true, why: 'newly failing' };
}

// ---------------------------------------------------------------- B2: moving a branch before continuing

export interface BranchSyncInput {
  /** Commits the local branch has that the remote does not, and the reverse. */
  ahead: number;
  behind: number;
  /** Some checkout holds the branch. */
  heldByCheckout: boolean;
}

export type BranchSyncAction = 'fast_forward' | 'leave' | 'leave_and_warn' | 'skip';

/** What to do with a local branch before a continuation checks it out. Never picks a side silently. */
export function branchSyncAction(i: BranchSyncInput): BranchSyncAction {
  if (i.heldByCheckout) return 'skip';              // moving a ref under a working tree makes every file look changed
  if (i.ahead > 0 && i.behind > 0) return 'leave_and_warn'; // diverged: either side loses someone's commits
  if (i.ahead > 0) return 'leave';                  // unpushed work is the ordinary state; moving it throws it away
  if (i.behind > 0) return 'fast_forward';
  return 'leave';
}

// ---------------------------------------------------------------- C1: which pull request is a task's

export interface PrCandidate {
  title: string;
  body: string;
  headBranch: string;
}

/** Escape for use inside a RegExp. */
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Does a searched-up pull request actually name this ticket? A search hit is not evidence: the host's
 * search can match a number inside an unrelated pull request. The key must appear in the title, body or
 * branch on token boundaries, so "APP-38" cannot claim the work of "APP-381".
 */
export function namesTicket(pr: PrCandidate, key: string): boolean {
  const re = new RegExp(`(^|[^A-Za-z0-9])${esc(key)}(?![A-Za-z0-9])`, 'i');
  return re.test(pr.title) || re.test(pr.body) || re.test(pr.headBranch);
}

/** Kinds that never produce a pull request must not be allowed to adopt one by key. */
export function mayDiscoverPullRequest(kind: RunKind): boolean {
  return !NO_PR_DISCOVERY_KINDS.includes(kind);
}

// ---------------------------------------------------------------- A6: notifying once per transition

export interface FeedbackSnapshot {
  unresolvedCount: number;
  /** Newest comment time among unresolved threads, ISO. */
  newestCommentAt?: string;
}

/**
 * Notify about review comments only when something NEW arrived. Keyed on the newest comment's time,
 * not the count: resolving one thread while another is opened leaves the count unchanged.
 */
export function newReviewComment(prev: FeedbackSnapshot | undefined, now: FeedbackSnapshot): boolean {
  if (now.unresolvedCount === 0 || !now.newestCommentAt) return false;
  if (!prev?.newestCommentAt) return true;
  return now.newestCommentAt > prev.newestCommentAt;
}

// ---------------------------------------------------------------- B3: answering a question is not approving a plan

/**
 * What an answered question means for a work item. Plan-first runs return forks; picking options asks
 * for a REVISED PLAN, not for code. Anywhere else, answering means carry on.
 */
export function afterAnswer(planState: 'none' | 'awaiting_approval' | 'approved'): 'ask_for_revised_plan' | 'continue' {
  return planState === 'awaiting_approval' ? 'ask_for_revised_plan' : 'continue';
}
