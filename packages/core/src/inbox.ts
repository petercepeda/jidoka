import { readPlan } from './plan.js';
import { prNeeds, type PrWatch } from './pr-watch.js';
import type { Draft, Run, RunKind, RunStatus, Usage, WorkItem } from './model.js';

/** What the inbox needs a person to do, most urgent first. */
export type Attention = 'needs_decision' | 'failed' | 'running' | 'idle' | 'done';
const RANK: Record<Attention, number> = { needs_decision: 0, failed: 1, running: 2, idle: 3, done: 4 };

export interface RunPoint {
  id: string;
  kind: RunKind;
  status: RunStatus;
  startedAt: string;
  /** Absent means "never recorded", not zero (A4): charts show a gap. */
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
}

export interface InboxRow {
  id: string;
  title: string;
  ticketKey?: string;
  attention: Attention;
  /** One line saying why this row is where it is. */
  reason: string;
  planState: WorkItem['planState'];
  runCount: number;
  newestRun?: { id: string; kind: RunKind; status: RunStatus; startedAt: string };
  usage?: Omit<Usage, 'turns'>;
  series: RunPoint[];
  pendingDrafts: number;
  /** Kept, but not in the inbox. The backlog still needs to know what was done. */
  hidden?: true;
  /** Changes whenever the pull request was seen to change, so whatever is showing it knows to read it again. */
  prVersion?: string;
  updatedAt: string;
}

export interface InboxInput { workItems: WorkItem[]; runs: Run[]; drafts: Draft[]; /** The last look at each pull request. */ prs?: PrWatch[] }

const PROPOSING: readonly RunKind[] = ['refine', 'decompose', 'spike'];
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

function decide(item: WorkItem, all: Run[], drafts: Draft[], pr: PrWatch | undefined): { attention: Attention; reason: string } {
  const pending = drafts.length;
  // Better text for a ticket, a way to split it or an answer about it is not work on it, so such a run leaves the ticket where it was.
  const runs = all.filter((r) => !PROPOSING.includes(r.kind) || r.status !== 'complete');
  const newest = runs[runs.length - 1];
  if (runs.some((r) => r.status === 'running')) return { attention: 'running', reason: 'A run is working now' };
  // Over, whatever is left lying about it.
  if (pr?.state === 'merged') return { attention: 'done', reason: 'Merged' };
  if (pr?.state === 'closed') return { attention: 'done', reason: 'The pull request was closed without merging' };
  if (pending > 0 && drafts.every((d) => d.kind === 'ticket_text')) return { attention: 'needs_decision', reason: 'Proposed ticket text is ready to read' };
  if (pending > 0 && drafts.every((d) => d.kind === 'note')) return { attention: 'needs_decision', reason: 'Findings are ready to read' };
  if (pending > 0 && drafts.every((d) => d.kind === 'subtasks')) return { attention: 'needs_decision', reason: 'A proposed split is ready to read' };
  if (pending > 0) return { attention: 'needs_decision', reason: `${plural(pending, 'draft')} waiting for you` };
  if (item.planState === 'awaiting_approval') return { attention: 'needs_decision', reason: 'Plan is waiting for your approval' };
  if (newest?.status === 'blocked' && readPlan(newest.findings)) {
    return item.planState === 'approved' ? { attention: 'needs_decision', reason: 'You approved the plan, but the build has not started' } : { attention: 'idle', reason: 'You dismissed the plan' };
  }
  if (newest?.status === 'blocked') return { attention: 'needs_decision', reason: 'The last run stopped to ask you something' };
  if (newest?.status === 'failed') return { attention: 'failed', reason: `The last run failed${newest.reason && newest.reason !== 'error' ? ` (${newest.reason.replace(/_/g, ' ')})` : ''}` };
  const needs = pr ? prNeeds(pr) : [];
  if (needs.length) return { attention: 'needs_decision', reason: needs.join(' · ') };
  if (newest?.status === 'stopped') return { attention: 'idle', reason: 'You stopped the last run' };
  if (!newest) return { attention: 'idle', reason: !all.length ? 'No runs yet' : all.every((r) => r.kind === 'refine') ? 'Refined, not built yet' : 'Not built yet' };
  return { attention: 'done', reason: 'Nothing waiting' };
}

/** Builds inbox rows from stored facts. Pure: the same data always gives the same inbox. */
export function buildInbox(input: InboxInput): InboxRow[] {
  const rows = input.workItems.map((item): InboxRow => {
    const runs = input.runs.filter((r) => r.workItemId === item.id).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
    const waiting = input.drafts.filter((d) => d.workItemId === item.id && d.status === 'draft');
    const pr = input.prs?.find((p) => p.workItemId === item.id);
    const { attention, reason } = decide(item, runs, waiting, pr);
    const newest = runs[runs.length - 1];
    let usage: Omit<Usage, 'turns'> | undefined;
    for (const r of runs) {
      const u = r.usage;
      if (!u) continue;
      usage ??= {};
      if (u.costUsd !== undefined) usage.costUsd = (usage.costUsd ?? 0) + u.costUsd;
      if (u.tokensIn !== undefined) usage.tokensIn = (usage.tokensIn ?? 0) + u.tokensIn;
      if (u.tokensOut !== undefined) usage.tokensOut = (usage.tokensOut ?? 0) + u.tokensOut;
    }
    return {
      id: item.id, title: item.title, ...(item.ticket ? { ticketKey: item.ticket.key } : {}),
      attention, reason, planState: item.planState, runCount: runs.length,
      ...(newest ? { newestRun: { id: newest.id, kind: newest.kind, status: newest.status, startedAt: newest.startedAt } } : {}),
      ...(usage ? { usage } : {}),
      series: runs.map((r) => ({ id: r.id, kind: r.kind, status: r.status, startedAt: r.startedAt, ...(r.usage?.costUsd !== undefined ? { costUsd: r.usage.costUsd } : {}), ...(r.usage?.tokensIn !== undefined ? { tokensIn: r.usage.tokensIn } : {}), ...(r.usage?.tokensOut !== undefined ? { tokensOut: r.usage.tokensOut } : {}) })),
      pendingDrafts: waiting.length,
      ...(item.hidden ? { hidden: true as const } : {}),
      ...(pr ? { prVersion: JSON.stringify(pr) } : {}),
      updatedAt: newest?.startedAt ?? item.createdAt,
    };
  });
  return rows.sort((a, b) => RANK[a.attention] - RANK[b.attention] || b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));
}
