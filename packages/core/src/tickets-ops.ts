import type { TicketProvider } from './tickets.js';

export interface SubtaskItem { title: string; markdown: string }
export interface SubtaskPlan { toCreate: SubtaskItem[]; skipped: string[]; deferred: SubtaskItem[] }
export interface SubtaskOutcome { created: string[]; skipped: string[]; deferred: string[]; failed?: { title: string; error: string } }

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();

/** What would be created, skipped (already exists) or held back by the cap, for the review step (H1, H3). */
export function planSubtasks(existing: string[], items: SubtaskItem[], cap = 10): SubtaskPlan {
  const have = new Set(existing.map(norm));
  const toCreate: SubtaskItem[] = [], skipped: string[] = [], deferred: SubtaskItem[] = [];
  for (const it of items) {
    const k = norm(it.title);
    if (!k || have.has(k)) { skipped.push(it.title); continue; }
    have.add(k); // a duplicate within the list counts once
    (toCreate.length < cap ? toCreate : deferred).push(it);
  }
  return { toCreate, skipped, deferred };
}

/** One at a time; stops at the first failure and reports exactly what exists; never deletes (H3). */
export async function createSubtasks(provider: TicketProvider, parentKey: string, items: SubtaskItem[], cap = 10): Promise<SubtaskOutcome> {
  const plan = planSubtasks(await provider.listSubtaskTitles(parentKey), items, cap);
  const out: SubtaskOutcome = { created: [], skipped: plan.skipped, deferred: plan.deferred.map((d) => d.title) };
  for (const it of plan.toCreate) {
    const r = await provider.createSubtask(parentKey, it.title, it.markdown);
    if (!r.ok) { out.failed = { title: it.title, error: r.error }; break; }
    out.created.push(it.title);
  }
  return out;
}

/** Overwrites keep what they overwrite (H2): the proposal's own title and bare "Summary" heading are dropped. */
export function stripProposalHeadings(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  while (lines.length && !lines[0]!.trim()) lines.shift();
  if (lines[0] && /^#\s+/.test(lines[0])) lines.shift();
  while (lines.length && !lines[0]!.trim()) lines.shift();
  if (lines[0] && /^#{1,6}\s+summary\s*$/i.test(lines[0])) lines.shift();
  return lines.join('\n').trim();
}
export const ORIGINAL_HEADING = 'Original description';
