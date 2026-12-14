import type { Ticket, TicketType } from '../tickets.js';

export type Dimension = 'readiness' | 'hygiene';
export type CheckStatus = 'pass' | 'fail' | 'skipped';
export type Grade = 'ready' | 'needs_pass' | 'not_ready';

export interface CheckOutcome {
  status: CheckStatus;
  /** Why, in a few words, for the person reading the result. */
  detail?: string;
}

/** What the audit may learn about code on disk. Optional: absent means "not checked" (G3). */
export interface PathResolution {
  /** Named paths that resolve nowhere. */
  missing: string[];
  /** Named paths that resolve only in a repository other than the primary one (G9). */
  onlyElsewhere: string[];
}

export interface AuditContext {
  resolvePaths?: (paths: string[]) => PathResolution | undefined;
}

export interface Check {
  id: string;
  dimension: Dimension;
  title: string;
  /** What to add when this fails. Written to the ticket's owner. */
  asks: string;
  /** The established practice this comes from (G4). Required: a check justified only by "it happened to us once" is a check to delete. */
  convention: string;
  weight: number;
  /** Issue types this is asked of. Use for a question only one type is asked. */
  appliesTo?: TicketType[];
  /** Issue types this is not asked of. Use for a question every type is asked except one. */
  notFor?: TicketType[];
  /** Optional local evidence, labelled as local wherever shown. Never the sole justification. */
  evidence?: string;
  evaluate(ticket: Ticket, ctx: AuditContext): CheckOutcome;
}

export interface CheckResult {
  id: string;
  dimension: Dimension;
  title: string;
  status: CheckStatus;
  weight: number;
  detail?: string;
  asks: string;
  convention: string;
}

export interface DimensionScore {
  /** 0-100 over checks that were decided; undefined when nothing could be decided. */
  score?: number;
  grade?: Grade;
  earned: number;
  possible: number;
  failed: number;
  skipped: number;
}

export interface TicketAudit {
  key: string;
  readiness: DimensionScore;
  hygiene: DimensionScore;
  results: CheckResult[];
}

export interface Thresholds {
  ready: number;
  needsPass: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { ready: 85, needsPass: 60 };

/**
 * Two vocabularies for the same three tiers (G1). "Not ready" is right for a gap that blocks a run and
 * wrong for a ticket that is merely ungroomed; one vocabulary made a healthy ticket read like a bug.
 */
export const GRADE_LABELS: Record<Dimension, Record<Grade, string>> = {
  readiness: { ready: 'Ready for a run', needs_pass: 'Needs a pass first', not_ready: 'Not ready' },
  hygiene: { ready: 'Well formed', needs_pass: 'Mostly well formed', not_ready: 'Ungroomed' },
};

export function gradeOf(score: number, t: Thresholds = DEFAULT_THRESHOLDS): Grade {
  if (score >= t.ready) return 'ready';
  if (score >= t.needsPass) return 'needs_pass';
  return 'not_ready';
}
