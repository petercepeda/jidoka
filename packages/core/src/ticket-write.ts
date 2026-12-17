import type { Draft } from './model.js';
import { DEFAULT_DISCLOSURE } from './prompts/shared.js';
import { readRefinement, refinementText, serializeRefinement, type Refinement } from './refinement.js';
import { withDisclosure } from './review.js';
import type { Store } from './store.js';
import { alreadyWritten, keptText, sameText } from './tickets-ops.js';
import type { TicketProvider } from './tickets.js';

export interface TicketWriteDeps {
  store: Pick<Store, 'listWorkItems' | 'getWorkItem' | 'draftsForWorkItem' | 'setDraftStatus' | 'updateDraftBody'>;
  tickets: Pick<TicketProvider, 'getTicket' | 'replaceDescription' | 'asStored'>;
  disclosure?: string;
  now?: () => Date;
}

/** What an update would do, for the person to read before they agree to it (H1). */
export type TicketUpdatePreview =
  | { ok: true; key: string; tracker: 'jira' | 'github'; /** The new description, exactly as it would be sent. */ text: string; /** What stays below it, under "Original description". Empty when the ticket had none. */ original: string }
  | { ok: false; error: string; /** The ticket is not what the proposal was written from. */ changed?: true; /** It has this text already: an earlier update went through and only its answer was lost. */ already?: true };
export type TicketUpdateResult = { ok: true } | { ok: false; error: string; changed?: true };

const CHANGED = 'Someone changed this ticket after the text was proposed, so nothing was written. Refine again to work from what it says now.';

interface Found { draft: Draft; content: Refinement; key: string; tracker: 'jira' | 'github'; text: string; expect: string; /** What Jidoka last wrote to this ticket. */ replaces?: string }

function find(d: TicketWriteDeps, draftId: string): Found | { error: string } {
  for (const item of d.store.listWorkItems()) {
    const drafts = d.store.draftsForWorkItem(item.id);
    const draft = drafts.find((x) => x.id === draftId && x.kind === 'ticket_text');
    if (!draft) continue;
    const content = readRefinement(draft.body);
    if (!content || !item.ticket || draft.status === 'discarded') break;
    if (content.written) return { error: 'The ticket already has this text.' };
    // Without it nobody could tell whether the ticket has been edited since.
    if (!content.basedOn) return { error: 'Jidoka did not record what the ticket said when this was proposed, so it cannot tell whether it has changed. Refine again, or copy the text.' };
    const earlier = drafts.flatMap((x) => { const w = x.kind === 'ticket_text' ? readRefinement(x.body)?.written : undefined; return w ? [w] : []; }).sort((a, b) => a.at.localeCompare(b.at)).pop();
    return {
      draft, content, key: item.ticket.key, tracker: item.ticket.provider === 'jira' ? 'jira' : 'github',
      text: withDisclosure(refinementText(content), d.disclosure ?? DEFAULT_DISCLOSURE), expect: content.basedOn.description, ...(earlier ? { replaces: earlier.text } : {}),
    };
  }
  return { error: 'This proposal is no longer open.' };
}

function settle(d: TicketWriteDeps, f: Found): void {
  d.store.updateDraftBody(f.draft.id, serializeRefinement({ ...f.content, written: { text: f.text, at: (d.now?.() ?? new Date()).toISOString() } }));
  d.store.setDraftStatus(f.draft.id, 'submitted');
}

/** Reads the ticket now and says what an update would leave there. Writes nothing to it. */
export async function previewTicketUpdate(d: TicketWriteDeps, draftId: string): Promise<TicketUpdatePreview> {
  const f = find(d, draftId);
  if ('error' in f) return { ok: false, error: f.error };
  try {
    const t = await d.tickets.getTicket(f.key);
    if (!t) return { ok: false, error: `${f.key} was not found, or you do not have access to it.` };
    if (alreadyWritten(t.description, d.tickets.asStored(f.key, f.text))) { settle(d, f); return { ok: false, error: 'The ticket already has this text.', already: true }; }
    if (!sameText(t.description, f.expect)) return { ok: false, error: CHANGED, changed: true };
    return { ok: true, key: f.key, tracker: f.tracker, text: f.text, original: keptText(t.description, f.replaces && d.tickets.asStored(f.key, f.replaces)) };
  } catch (e) { return { ok: false, error: `Could not read ${f.key}: ${(e as Error).message}` }; }
}

/** Replaces the ticket's description with the proposal. Call only after the person agreed to the preview (H1). */
export async function updateTicket(d: TicketWriteDeps, draftId: string): Promise<TicketUpdateResult> {
  const f = find(d, draftId);
  if ('error' in f) return { ok: false, error: f.error };
  let r;
  try { r = await d.tickets.replaceDescription(f.key, f.text, { expect: f.expect, ...(f.replaces ? { replaces: f.replaces } : {}) }); }
  // The answer may have been lost after the write went through. Trying again is safe: text that is already there is left alone.
  catch (e) { return { ok: false, error: `${(e as Error).message} The ticket may or may not have been updated. Trying again is safe.` }; }
  if (!r.ok) return r.changed ? { ok: false, error: CHANGED, changed: true } : { ok: false, error: `The ticket was not updated. ${r.error}` };
  settle(d, f);
  return { ok: true };
}
