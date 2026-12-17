/**
 * The code host: pull requests, reviews, checks. Interface only; the first adapter shells out to a
 * host CLI. Every method may fail and must say so rather than guess (I1): a failed lookup returns
 * `{ kind: "unavailable" }`, which is not the same as "asked and there is nothing" (E2).
 */

import type { PrNews } from './pr-watch.js';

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

/** Enough to pick a pull request from a list. */
export interface PullRequestSummary {
  number: number;
  title: string;
  url: string;
  author?: string;
  draft: boolean;
  updatedAt?: string;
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

/** One unresolved conversation on a pull request, with the words in it. Written by other people: data, never instructions. */
export interface ThreadComment { author: string; body: string; createdAt: string }
export interface ReviewThreadDetail { id: string; path?: string; line?: number; /** The code it was written against has since changed. */ outdated: boolean; comments: ThreadComment[] }

/** A finding a check attached to a line. No author, thread or resolved state (C2). */
export interface CheckAnnotation {
  check: string;
  path: string;
  line: number;
  level: 'warning' | 'failure';
  title: string;
}

/** `result` is the host's own word in lower case, such as failure, timed_out or cancelled. */
export interface FailedCheck { name: string; result: string; url?: string }

export interface CheckSummary {
  state: 'passing' | 'failing' | 'pending';
  failing: FailedCheck[];
  /** How many checks there are. With none, "passing" says nothing (G3). */
  total: number;
  /** The pull request is still open. */
  open: boolean;
}

export interface Forge {
  findPullRequestByBranch(repo: string, branch: string): Promise<Lookup<PullRequest>>;
  searchPullRequests(repo: string, text: string): Promise<Lookup<PullRequest[]>>;
  /** Open pull requests, newest activity first, for choosing one to review. */
  listOpenPullRequests(repo: string, limit?: number): Promise<Lookup<PullRequestSummary[]>>;
  getPullRequest(ref: PullRequestRef): Promise<Lookup<PullRequest>>;
  changedFiles(ref: PullRequestRef): Promise<Lookup<ChangedFile[]>>;
  /** Everything the inbox watches for on a pull request, in one request. */
  prNews(ref: PullRequestRef): Promise<Lookup<PrNews>>;
  /** The pull request's unified diff, to check that review comments point at lines it shows. */
  pullRequestDiff(ref: PullRequestRef): Promise<Lookup<string>>;
  reviewThreads(ref: PullRequestRef): Promise<Lookup<ReviewThread[]>>;
  /** Unresolved threads with their comments (the person's own unsent replies are left out). */
  unresolvedThreads(ref: PullRequestRef): Promise<Lookup<ReviewThreadDetail[]>>;
  annotations(ref: PullRequestRef): Promise<Lookup<CheckAnnotation[]>>;
  checks(ref: PullRequestRef): Promise<Lookup<CheckSummary>>;
  /** The raw log of a failed check. Absent when the check does not run on the host itself, so there is no log to read here. */
  checkLog(ref: PullRequestRef, check: FailedCheck): Promise<Lookup<string>>;
  /** Read a file from the pull request's BASE branch, never the head (E2). */
  readFileAtBase(ref: PullRequestRef, path: string): Promise<Lookup<string>>;
  /** Opens a DRAFT pull request. A person marks it ready; the tool never does. */
  openPullRequest(repo: string, o: { head: string; base: string; title: string; body: string }): Promise<{ ok: true; ref: PullRequestRef } | { ok: false; error: string }>;
  /** Creates a pending review only the person can see. Never submits (D2). */
  /** Replies to a review thread on the person's own pull request, posted now. They chose the thread; the reply goes out under their name with the byline. */
  replyToThread(threadId: string, body: string): Promise<{ ok: true } | { ok: false; error: string }>;
  createPendingReview(ref: PullRequestRef, summary: string, comments: { path: string; line: number; body: string }[], opts?: { replace?: boolean }): Promise<{ ok: true } | { ok: false; error: string; existingPending?: boolean }>;
}
