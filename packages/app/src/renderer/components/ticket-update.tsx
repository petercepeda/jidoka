import { useState } from 'react';
import { Send } from 'lucide-react';
import { api } from '@/lib/api';
import type { TicketUpdatePreview } from '../../shared/api';
import { Button } from './ui/button';

/**
 * The one step between a proposal and the ticket (H1): it shows the exact text, what is kept and who sees it, and
 * nothing is sent until the person agrees to that.
 */
export function TicketUpdate({ draftId, preview, onCancel, onDone, onFailed }: { draftId: string; preview: TicketUpdatePreview & { ok: true }; onCancel: () => void; onDone: () => void; onFailed: (error: string, changed: boolean) => void }) {
  const [sending, setSending] = useState(false);
  const send = async () => {
    setSending(true);
    try { const r = await api.updateTicket(draftId); if (r.ok) onDone(); else onFailed(r.error, !!r.changed); }
    catch (e) { onFailed(e instanceof Error ? e.message : String(e), false); }
    finally { setSending(false); }
  };
  const jira = preview.tracker === 'jira';
  return (
    <section aria-label={`Update ${preview.key}`} className="flex flex-col gap-3 rounded-lg border border-primary/50 bg-primary/5 p-3 text-sm">
      <p className="font-medium">This replaces the description of {preview.key} {jira ? 'in Jira' : 'on GitHub'}:</p>
      <pre tabIndex={0} aria-label="The new description" className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-3 font-sans text-sm focus-visible:outline-2 focus-visible:outline-primary">{preview.text}{preview.original && <span className="text-muted-foreground">{`\n\n## Original description\n\n${preview.original}`}</span>}</pre>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
        <li>{preview.original ? 'The current text stays on the ticket, under "Original description".' : 'There is no description to keep.'}</li>
        <li>Everyone who can see {jira ? 'the ticket' : 'the issue'} will see it, under your name.{jira && ' Jira may email the people watching it.'}</li>
        <li>The title and everything else stay as they are.</li>
      </ul>
      <div className="flex gap-2">
        <Button variant="primary" size="sm" disabled={sending} onClick={() => void send()}><Send className="size-4" /> {sending ? 'Updating…' : `Update ${preview.key}`}</Button>
        <Button variant="ghost" size="sm" disabled={sending} onClick={onCancel}>Cancel</Button>
      </div>
    </section>
  );
}
