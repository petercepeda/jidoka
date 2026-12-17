import type { OutcomeReason, Run, RunKind, RunStatus } from './model.js';

/** One run as the History tab lists it. An absent figure was never recorded; it is not zero (A4). */
export interface HistoryRow {
  id: string;
  kind: RunKind;
  status: RunStatus;
  startedAt: string;
  durationMs?: number;
  costUsd?: number;
  /** Where the work landed, when that was discovered, else where it was started (A3). */
  branch?: string;
  /** Only a pull request this run recorded (C1), never one guessed from the work item. */
  prUrl?: string;
  /** Why a failed run failed: its own words when it left any, else the reason it reported (A1). */
  failure?: string;
  /** A failure the person has not looked at since it happened. */
  unopenedFailure: boolean;
}

const REASON: Record<OutcomeReason, string> = {
  success: 'The run failed.',
  turn_limit: 'It ran out of turns before it finished.',
  api_error: 'The call to the model was refused, so nothing ran.',
  error: 'It stopped on an error.',
  crashed: 'It ended without saying why. The app may have closed while it was working.',
  signalled: 'It was stopped from outside.',
  unknown: 'It ended without saying why.',
};

/**
 * How long a run took, when that is known. A run settled at startup (A4) has the time the app came back as its
 * finish time, which can be days later, and no exit code because nobody saw it exit. Its length is left out.
 */
function durationMs(run: Run): number | undefined {
  if (run.status === 'running' || !run.finishedAt) return undefined;
  if (run.exitCode === undefined && run.reason !== undefined && run.reason !== 'signalled') return undefined;
  const ms = Date.parse(run.finishedAt) - Date.parse(run.startedAt);
  return Number.isFinite(ms) && ms >= 0 ? ms : undefined;
}

/** Opening a run while it was still working does not count as having seen it fail. */
const isUnopenedFailure = (r: Run): boolean => r.status === 'failed' && (!r.openedAt || (!!r.finishedAt && r.openedAt < r.finishedAt));

/** Every run of a work item, newest first. */
export function runHistory(runs: Run[]): HistoryRow[] {
  return [...runs]
    .sort((a, b) => b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id))
    .map((r) => {
      const ms = durationMs(r);
      const branch = r.effectiveBranch ?? r.branch;
      return {
        id: r.id, kind: r.kind, status: r.status, startedAt: r.startedAt,
        ...(ms !== undefined ? { durationMs: ms } : {}),
        ...(r.usage?.costUsd !== undefined ? { costUsd: r.usage.costUsd } : {}),
        ...(branch ? { branch } : {}),
        ...(r.prUrl ? { prUrl: r.prUrl } : {}),
        ...(r.status === 'failed' ? { failure: r.findings?.trim() || REASON[r.reason ?? 'unknown'] } : {}),
        unopenedFailure: isUnopenedFailure(r),
      };
    });
}
