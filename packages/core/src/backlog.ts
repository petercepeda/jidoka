import type { InboxRow } from './inbox.js';
import { sortByReadiness } from './scoring/audit.js';
import type { Grade } from './scoring/types.js';

/** What to do next with a ticket, which is how the backlog is grouped. */
export type BacklogGroup = 'waiting' | 'running' | 'ready' | 'needs_work' | 'under_way';
export const BACKLOG_GROUPS: readonly BacklogGroup[] = ['waiting', 'running', 'ready', 'needs_work', 'under_way'];

type Listed = { key: string; readiness: { score?: number; grade?: Grade } };

function groupOf(t: Listed, row: InboxRow | undefined, queued: boolean): BacklogGroup {
  if (queued) return 'running';
  switch (row?.attention) {
    case 'needs_decision': case 'failed': if (!row.hidden) return 'waiting'; break; // removed from the inbox, it no longer waits for anyone
    case 'running': return 'running';
    case 'done': return 'under_way';
  }
  // Looked at, refined or set aside, but not built: how ready the ticket is decides, as if it had never been opened.
  return t.readiness.grade === 'ready' ? 'ready' : 'needs_work';
}

/**
 * Groups open tickets by what to do next. What Jidoka already did comes from the inbox, so both pages agree.
 * `queued` are the tickets a batch will get to. Within the groups that still need building, the most ready come first (G1), so the ones nearly there are at the top.
 */
export function groupBacklog<T extends Listed>(tickets: readonly T[], inbox: readonly InboxRow[], queued: readonly string[] = []): { group: BacklogGroup; tickets: T[] }[] {
  const rows = new Map(inbox.flatMap((r, i) => (r.ticketKey ? [[r.ticketKey, { r, i }] as const] : [])));
  // What is running comes before what is queued, and a queue keeps its own order.
  const place = (t: T) => { const q = queued.indexOf(t.key); return q < 0 ? rows.get(t.key)?.i ?? 0 : inbox.length + q; };
  return BACKLOG_GROUPS.map((group) => {
    const mine = tickets.filter((t) => groupOf(t, rows.get(t.key)?.r, queued.includes(t.key)) === group);
    // The others are in the inbox, or queued, and keep that order.
    return { group, tickets: group === 'ready' || group === 'needs_work' ? sortByReadiness(mine, 'highest') : mine.sort((a, b) => place(a) - place(b)) };
  }).filter((g) => g.tickets.length > 0);
}

/** Tickets holding every word searched for, in the key, title, person or product. */
export function searchTickets<T extends { key: string; title: string; assignee?: string; product?: string }>(tickets: readonly T[], text: string): T[] {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return tickets.filter((t) => {
    const all = [t.key, t.title, t.assignee, t.product].filter(Boolean).join(' ').toLowerCase();
    return words.every((w) => all.includes(w));
  });
}

export type SourceResult<T> = { label: string; items: T[]; skipped: string[]; more: boolean } | { label: string; error: string };

/** Joins the lists of several sources. A ticket two of them hold is counted once, and a source that failed is named, never taken as empty. */
export function joinSources<T extends { key: string }>(results: readonly SourceResult<T>[]): { items: T[]; skipped: number; more: string[]; failed: { label: string; error: string }[] } {
  const items = new Map<string, T>();
  const skipped = new Set<string>();
  const more: string[] = [], failed: { label: string; error: string }[] = [];
  for (const r of results) {
    if ('error' in r) { failed.push(r); continue; }
    for (const t of r.items) if (!items.has(t.key)) items.set(t.key, t);
    for (const k of r.skipped) skipped.add(k);
    if (r.more) more.push(r.label);
  }
  return { items: [...items.values()], skipped: skipped.size, more, failed };
}
