/**
 * The code host: pull requests, reviews, checks. Interface only; the first adapter shells out to a
 * host CLI. Every method may fail and must say so rather than guess (I1): a failed lookup returns
 * `{ kind: "unavailable" }`, which is not the same as "asked and there is nothing" (E2).
 */

export type Lookup<T> = { kind: 'found'; value: T } | { kind: 'absent' } | { kind: 'unavailable'; error?: string };

export interface PullRequestRef {
  repo: string;
  number: number;
  url: string;
}

export interface PullRequest extends PullRequestRef {
  title: string;
  body: string;
  headBranch: string;
  baseBranch: string;
  headSha: string;
  state: 'open' | 'merged' | 'closed';
  draft: boolean;
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  reviewDecision: 'approved' | 'changes_requested' | 'review_required' | null;
}

export interface ChangedFile {
  path: string;
  additions: number;
  deletions: number;
}

export interface ReviewThread {
  id: string;
  path?: string;
  resolved: boolean;
  /** ISO time of the newest comment; notifications key on this, not on a count (A6). */
  lastCommentAt: string;
  lastCommentAuthor: string;
  firstCommentAuthor: string;
}

/** A finding a check attached to a line. No author, thread or resolved state (C2). */
export interface CheckAnnotation {
  check: string;
  path: string;
  line: number;
  level: 'warning' | 'failure';
  title: string;
}

export interface CheckSummary {
  state: 'passing' | 'failing' | 'pending';
  failing: string[];
}

export interface Forge {
  findPullRequestByBranch(repo: string, branch: string): Promise<Lookup<PullRequest>>;
  searchPullRequests(repo: string, text: string): Promise<Lookup<PullRequest[]>>;
  getPullRequest(ref: PullRequestRef): Promise<Lookup<PullRequest>>;
  changedFiles(ref: PullRequestRef): Promise<Lookup<ChangedFile[]>>;
  reviewThreads(ref: PullRequestRef): Promise<Lookup<ReviewThread[]>>;
  annotations(ref: PullRequestRef): Promise<Lookup<CheckAnnotation[]>>;
  checks(ref: PullRequestRef): Promise<Lookup<CheckSummary>>;
  /** Read a file from the pull request's BASE branch, never the head (E2). */
  readFileAtBase(ref: PullRequestRef, path: string): Promise<Lookup<string>>;
  /** Creates a pending review only the person can see. Never submits (D2). */
  createPendingReview(ref: PullRequestRef, summary: string, comments: { path: string; line: number; body: string }[]): Promise<{ ok: true } | { ok: false; error: string; existingPending?: boolean }>;
}
