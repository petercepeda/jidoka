// Core domain types. Plain data, no behaviour that touches the outside world.

export type RunKind =
  | 'implement'
  | 'spike'
  | 'refine'
  | 'decompose'
  | 'review'
  | 'reply'
  | 'fix_checks'
  | 'address_comments'
  | 'resolve_conflicts';

export const RUN_KINDS: readonly RunKind[] = [
  'implement', 'spike', 'refine', 'decompose', 'review', 'reply', 'fix_checks', 'address_comments', 'resolve_conflicts',
];

/** Kinds whose deliverable is text: they change no code and open no pull request (F1). */
export const PROSE_KINDS: readonly RunKind[] = ['spike', 'refine', 'decompose'];

/**
 * Kinds that must never adopt a pull request by ticket key (C1). A spike carries a
 * ticket key and never has a pull request of its own; without this exclusion it would
 * adopt the implementation's and count someone else's checks and comments.
 */
export const NO_PR_DISCOVERY_KINDS: readonly RunKind[] = ['spike', 'refine', 'decompose', 'review', 'reply'];

export type RunStatus = 'running' | 'complete' | 'blocked' | 'failed' | 'stopped';

/** Why a run ended, as reported by the run itself (A1). */
export type OutcomeReason =
  | 'success'
  | 'turn_limit'
  | 'api_error'
  | 'error'
  | 'crashed'
  | 'signalled'
  | 'unknown';

export interface Outcome {
  status: RunStatus;
  reason: OutcomeReason;
  /** HTTP-ish status code when the reason is api_error. */
  apiStatus?: number;
  /** A run that hit its budget can be resumed; one that could not start cannot be retried usefully. */
  resumable: boolean;
}

export interface Usage {
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  turns?: number;
}

export interface TicketRef {
  /** Provider id, e.g. "jira" or "github". */
  provider: string;
  key: string;
  url?: string;
}

/** Where a plan-first work item stands (B3). Recorded, never inferred from a prompt. */
export type PlanState = 'none' | 'awaiting_approval' | 'approved';

export interface WorkItem {
  id: string;
  title: string;
  ticket?: TicketRef;
  planState: PlanState;
  createdAt: string;
  /** Not in the inbox: only looked at so far, or removed by the person. Everything about it is kept, and a run brings it back. */
  hidden?: true;
}

export interface Run {
  id: string;
  workItemId: string;
  kind: RunKind;
  status: RunStatus;
  reason?: OutcomeReason;
  startedAt: string;
  finishedAt?: string;
  exitCode?: number;
  /** Repository and branch the run was started on. */
  repo?: string;
  branch?: string;
  /** Repository and branch the work actually landed on, discovered after the run (A3). */
  effectiveRepo?: string;
  effectiveBranch?: string;
  checkoutPath?: string;
  usage?: Usage;
  /** Prose sessions: the final message, kept verbatim (F1). */
  findings?: string;
  /** Set whenever the run finished, even with an empty answer, so "empty" differs from "still running". */
  findingsCapturedAt?: string;
  /** What the run was told, kept so a resume knows why it exists (F4). */
  brief?: string;
  /** The pull request a build run opened. Recorded, not discovered by guessing (C1). */
  prUrl?: string;
  /** When the person last opened this run in the history. */
  openedAt?: string;
}

export type DraftKind = 'review' | 'reply' | 'ticket_text' | 'subtasks' | 'note';
/**
 * 'pending_on_host' means a pending review now exists on the code host. It is still the person's to
 * submit there (D2): the tool never submits, approves or requests changes.
 * For 'ticket_text', 'submitted' means the person copied the text or had it written to the ticket.
 */
export type DraftStatus = 'draft' | 'pending_on_host' | 'submitted' | 'discarded';

/** Anything an agent proposes that will carry a person's name or change a shared system. */
export interface Draft {
  id: string;
  workItemId: string;
  runId?: string;
  kind: DraftKind;
  body: string;
  status: DraftStatus;
  createdAt: string;
}

/** Key used to group runs into one logical task: the place the work actually is (A2, A3). */
export function groupKey(run: Pick<Run, 'repo' | 'branch' | 'effectiveRepo' | 'effectiveBranch' | 'workItemId'>): string {
  const repo = run.effectiveRepo ?? run.repo ?? '';
  const branch = run.effectiveBranch ?? run.branch ?? '';
  if (!repo && !branch) return `item:${run.workItemId}`;
  return `${repo}#${branch}`;
}

let counter = 0;
/** Sortable, collision-resistant enough for a single-user local store. */
export function newId(prefix: string, now: Date = new Date()): string {
  counter = (counter + 1) % 1_000_000;
  const t = now.getTime().toString(36).padStart(9, '0');
  const c = counter.toString(36).padStart(4, '0');
  const r = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${t}${c}${r}`;
}
