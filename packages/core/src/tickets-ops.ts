import type { TicketProvider } from './tickets.js';

export interface SubtaskItem { title: string; markdown: string }
export interface SubtaskPlan { toCreate: SubtaskItem[]; skipped: string[]; deferred: SubtaskItem[] }
export interface SubtaskOutcome { created: string[]; skipped: string[]; deferred: string[]; failed?: { title: string; error: string; /** The answer was lost, so it may exist all the same. */ unsure?: true } }

const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
export const sameTitle = (a: string, b: string): boolean => norm(a) === norm(b);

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
export async function createSubtasks(provider: Pick<TicketProvider, 'listSubtaskTitles' | 'createSubtask'>, parentKey: string, items: SubtaskItem[], cap = 10, onCreated?: (title: string, id?: string) => void): Promise<SubtaskOutcome> {
  const plan = planSubtasks(await provider.listSubtaskTitles(parentKey), items, cap);
  const out: SubtaskOutcome = { created: [], skipped: plan.skipped, deferred: plan.deferred.map((d) => d.title) };
  for (const it of plan.toCreate) {
    let r;
    try { r = await provider.createSubtask(parentKey, it.title, it.markdown); }
    catch (e) { out.failed = { title: it.title, error: (e as Error).message, unsure: true }; break; }
    if (!r.ok) { out.failed = { title: it.title, error: r.error }; break; }
    out.created.push(it.title);
    onCreated?.(it.title, r.id);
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

const plain = (t: string) => t.replace(/\r\n/g, '\n').replace(/[ \t]+$/gm, '').trim();
/** Whether two readings of a description say the same. Line endings and trailing spaces are the tracker's, not an edit. */
export const sameText = (a: string, b: string): boolean => plain(a) === plain(b);

/**
 * What a new description must keep of the current one (H2). When everything above "Original description" is still
 * exactly what Jidoka last wrote, only the original below it is kept, so updating twice does not nest one original in
 * another. If anyone has touched that text since, all of it is theirs to keep.
 */
export function keptText(current: string, replaces?: string): string {
  const now = plain(current);
  if (!replaces) return now;
  const ours = plain(replaces), mark = `\n\n## ${ORIGINAL_HEADING}\n\n`;
  return now === ours ? '' : now.startsWith(ours + mark) ? now.slice((ours + mark).length) : now;
}
/** Whether the description already starts with this text, as it does when a write went through but its answer was lost. */
export const alreadyWritten = (current: string, text: string): boolean => {
  const now = plain(current), t = plain(text);
  return now === t || now.startsWith(`${t}\n\n## ${ORIGINAL_HEADING}\n\n`);
};
