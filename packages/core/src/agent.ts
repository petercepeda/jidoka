import type { Outcome, RunKind } from './model.js';
import { PROSE_KINDS } from './model.js';
import type { StreamEvent } from './runs.js';

export type PermissionMode = 'plan' | 'default' | 'acceptEdits' | 'bypassPermissions';
const STRENGTH: PermissionMode[] = ['plan', 'default', 'acceptEdits', 'bypassPermissions'];

/**
 * Never silently run weaker than asked (A7). If policy forbids the mode an unattended run needs, fall
 * back to the next weaker allowed mode and SAY SO; otherwise the run refuses every edit and ends
 * "complete" having changed nothing. When nothing is allowed the caller must not start the run.
 */
export function resolvePermissionMode(wanted: PermissionMode, allowed: readonly PermissionMode[]): { mode: PermissionMode; note?: string } | { refused: string } {
  if (allowed.includes(wanted)) return { mode: wanted };
  for (let i = STRENGTH.indexOf(wanted) - 1; i >= 0; i--) {
    const m = STRENGTH[i]!;
    if (allowed.includes(m)) return { mode: m, note: `Policy does not allow "${wanted}"; running in "${m}" instead, so edits may be refused.` };
  }
  return { refused: `Policy allows none of the modes this run needs (wanted "${wanted}").` };
}

/** Prose runs read and change nothing (F1): the editing tools are withheld rather than merely discouraged. */
export const PROSE_DISALLOWED_TOOLS = ['Edit', 'Write', 'NotebookEdit'] as const;
export const isProse = (k: RunKind) => PROSE_KINDS.includes(k);
/** Kinds that must not edit files: prose runs, and reviews and replies, which read code and write only text. */
export const READ_ONLY_KINDS: readonly RunKind[] = [...PROSE_KINDS, 'review', 'reply'];
export const isReadOnly = (k: RunKind) => READ_ONLY_KINDS.includes(k);

export interface AgentStart {
  runId: string;
  workItemId: string;
  kind: RunKind;
  prompt: string;
  cwd: string;
  permissionMode: PermissionMode;
  model?: string;
  maxTurns?: number;
  /** Continue an earlier session; a continuation is still a new run on the same branch (A2). */
  resumeSessionId?: string;
  /** Where the raw event stream is persisted, one JSON event per line (A1). */
  streamPath: string;
  onEvent?: (e: StreamEvent) => void;
}

export interface AgentResult {
  outcome: Outcome;
  exitCode?: number;
  signalled: boolean;
  events: StreamEvent[];
  /** The closing message; for prose runs this is the deliverable (F1). Empty string means "finished empty". */
  finalMessage?: string;
  sessionId?: string;
  /** Where the run actually worked, from its own transcript (A3). */
  effectiveCwd?: string;
  /** Set when the program could not be started at all. Distinct from a run that started and failed. */
  startError?: string;
}

export interface AgentHandle {
  done: Promise<AgentResult>;
  stop(): void;
}

/** The launcher is behind this interface so the vendor is replaceable and testable (architecture decision 3). */
export interface AgentRunner {
  start(s: AgentStart): AgentHandle;
}

/** The directory and session the run itself reported. Seeded-prompt (user) events are never evidence (A1). */
export function transcriptFacts(events: StreamEvent[]): { sessionId?: string; cwd?: string } {
  let sessionId: string | undefined, cwd: string | undefined;
  for (const e of events) {
    if (e.type !== 'system' || e.raw.subtype !== 'init') continue;
    if (typeof e.raw.session_id === 'string') sessionId = e.raw.session_id;
    if (typeof e.raw.cwd === 'string') cwd = e.raw.cwd;
  }
  return { ...(sessionId ? { sessionId } : {}), ...(cwd ? { cwd } : {}) };
}

/** Refuses a duplicate concurrent run for the same work item and kind (A5). */
export class RunGuard {
  private readonly active = new Set<string>();
  tryAcquire(workItemId: string, kind: RunKind): boolean {
    const k = `${workItemId}\u0000${kind}`;
    if (this.active.has(k)) return false;
    this.active.add(k);
    return true;
  }
  release(workItemId: string, kind: RunKind): void { this.active.delete(`${workItemId}\u0000${kind}`); }
}
