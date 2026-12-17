import type { Ticket } from '../tickets.js';
import type { AuditContext, Check, CheckResult, Dimension, DimensionScore, Thresholds, TicketAudit } from './types.js';
import { DEFAULT_THRESHOLDS, gradeOf } from './types.js';

export type Rubric = Check[];

function applies(check: Check, ticket: Ticket): boolean {
  if (check.appliesTo && !check.appliesTo.includes(ticket.type)) return false;
  if (check.notFor && check.notFor.includes(ticket.type)) return false;
  return true;
}

function dimensionScore(results: CheckResult[], dimension: Dimension, thresholds: Thresholds): DimensionScore {
  const mine = results.filter((r) => r.dimension === dimension);
  // A check that cannot decide stays out of the score (G3). Scoring it as a pass would flatter
  // a ticket nobody looked at; scoring it as a fail would blame the ticket for our blind spot.
  const decided = mine.filter((r) => r.status !== 'skipped' && r.weight > 0);
  const possible = decided.reduce((a, r) => a + r.weight, 0);
  const earned = decided.filter((r) => r.status === 'pass').reduce((a, r) => a + r.weight, 0);
  const out: DimensionScore = {
    earned, possible,
    failed: mine.filter((r) => r.status === 'fail').length,
    skipped: mine.filter((r) => r.status === 'skipped').length,
  };
  if (possible > 0) {
    out.score = Math.round((earned / possible) * 100);
    out.grade = gradeOf(out.score, thresholds);
  }
  return out;
}

/**
 * Score one ticket on two dimensions that are never blended (G1). A check that throws is reported as
 * skipped with the reason, never allowed to break the audit (G10).
 */
export function auditTicket(ticket: Ticket, rubric: Rubric, ctx: AuditContext = {}, thresholds: Thresholds = DEFAULT_THRESHOLDS): TicketAudit {
  const results: CheckResult[] = rubric.map((c) => {
    const base = { id: c.id, dimension: c.dimension, title: c.title, weight: c.weight, asks: c.asks, convention: c.convention };
    if (!applies(c, ticket)) return { ...base, status: 'skipped' as const, detail: `does not apply to ${ticket.type}` };
    try {
      const o = c.evaluate(ticket, ctx);
      return o.detail ? { ...base, status: o.status, detail: o.detail } : { ...base, status: o.status };
    } catch (e) {
      return { ...base, status: 'skipped' as const, detail: `check failed to run: ${(e as Error).message}` };
    }
  });
  return {
    key: ticket.key,
    readiness: dimensionScore(results, 'readiness', thresholds),
    hygiene: dimensionScore(results, 'hygiene', thresholds),
    results,
  };
}

/**
 * Queue order: worst readiness first, for grooming, or best first, for choosing what to build. Hygiene never affects order (G1). Tickets with no readiness
 * score (nothing could be decided) sort last: there is nothing to say about them.
 */
export function sortByReadiness<T extends { readiness: { score?: number } }>(audits: readonly T[], first: 'lowest' | 'highest' = 'lowest'): T[] {
  const last = first === 'lowest' ? Infinity : -Infinity;
  const sign = first === 'lowest' ? 1 : -1;
  // Equal scores keep the order they came in, which is the tracker's own.
  return [...audits].sort((a, b) => { const x = a.readiness.score ?? last, y = b.readiness.score ?? last; return x === y ? 0 : sign * (x - y); });
}

/** Containers are not work: every readiness question is asked of their children (G8). Filter after the search. */
export function skipContainers(tickets: Ticket[], types: Ticket['type'][] = ['epic']): { kept: Ticket[]; skipped: number } {
  const kept = tickets.filter((t) => !types.includes(t.type));
  return { kept, skipped: tickets.length - kept.length };
}
