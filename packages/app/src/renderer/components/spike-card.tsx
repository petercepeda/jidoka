import { useState } from 'react';
import { ClipboardCopy, MessageSquare, Search, Send } from 'lucide-react';
import { api } from '@/lib/api';
import { ago } from '@/lib/utils';
import type { CommentPreview, RefineChanges, WorkItemView } from '../../shared/api';
import { Choices, decisionsOf } from './choices';
import { Button } from './ui/button';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const FIELD = 'w-full rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary';

/** What a spike found. The person can edit it, ask more, or post it as a comment after one confirmation (H1). */
export function SpikeCard({ view, busy, onAsk, refresh }: { view: WorkItemView; busy: boolean; onAsk: (changes: RefineChanges) => void; refresh: () => void }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [edit, setEdit] = useState<string>();
  const [confirm, setConfirm] = useState<CommentPreview & { ok: true }>();
  const [working, setWorking] = useState<'checking' | 'posting'>();
  const [copied, setCopied] = useState<'yes' | 'failed'>();
  const [failed, setFailed] = useState<string>();
  const f = view.findings;
  if (!f) return null;
  const { content: c } = f;
  const key = view.row.ticketKey ?? 'the ticket';
  const jira = !!view.buildRepos;
  const decisions = decisionsOf(c.questions, picked);
  const again = decisions.length > 0 || !!note.trim();
  const run = async (doing: 'checking' | 'posting', fn: () => Promise<string | undefined>) => {
    setWorking(doing); setFailed(undefined);
    try { setFailed(await fn()); } catch (e) { setFailed(e instanceof Error ? e.message : String(e)); } finally { setWorking(undefined); }
  };
  const look = () => run('checking', async () => {
    const p = await api.previewComment(f.id);
    if (p.ok) { setConfirm(p); return undefined; }
    refresh();
    return p.already ? undefined : p.error;
  });
  const post = () => run('posting', async () => {
    try { const r = await api.postComment(f.id); return r.ok ? undefined : r.error; }
    finally { setConfirm(undefined); refresh(); }
  });
  const save = () => run('checking', async () => {
    const r = await api.editFindings(f.id, edit ?? '');
    if (!r.ok) return r.error;
    setEdit(undefined); setConfirm(undefined); refresh();
    return undefined;
  });
  const copy = async () => { try { await api.copyFindings(f.id); setCopied('yes'); } catch { setCopied('failed'); } refresh(); };
  return (
    <Card>
      <CardHeader><CardTitle>Findings</CardTitle></CardHeader>
      <CardBody className="flex flex-col gap-4">
        {c.asked && <p className="text-sm text-muted-foreground">You asked: {c.asked}</p>}
        {edit !== undefined ? (
          <div className="flex flex-col gap-2">
            <textarea aria-label="The findings" rows={16} value={edit} onChange={(e) => setEdit(e.target.value)} className={FIELD} />
            <div className="flex gap-2">
              <Button size="sm" disabled={!!working} onClick={() => void save()}>Save</Button>
              <Button variant="ghost" size="sm" onClick={() => setEdit(undefined)}>Cancel</Button>
            </div>
          </div>
        ) : (
          c.text && <p className="whitespace-pre-wrap break-words text-sm">{c.text}</p>
        )}
        {c.posted && <p role="status" className="text-sm text-ok">✓ Posted to {key} {ago(c.posted.at)}.</p>}
        <Choices questions={c.questions} picked={picked} onPick={setPicked} />
        <textarea aria-label="A follow-up question" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Ask a follow-up (optional)" className={FIELD} />
        {confirm && !again && edit === undefined ? (
          <section aria-label={`Comment on ${confirm.key}`} className="flex flex-col gap-3 rounded-lg border border-primary/50 bg-primary/5 p-3 text-sm">
            <p className="font-medium">This adds a comment to {confirm.key} {jira ? 'in Jira' : 'on GitHub'}:</p>
            <pre tabIndex={0} aria-label="The comment" className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-card p-3 font-sans text-sm focus-visible:outline-2 focus-visible:outline-primary">{confirm.text}</pre>
            <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
              <li>Everyone who can see {jira ? 'the ticket' : 'the issue'} will see it, under your name. {jira ? 'Jira may email the people watching it.' : 'GitHub notifies the people subscribed to it.'}</li>
              <li>The ticket itself stays as it is.</li>
            </ul>
            <div className="flex gap-2">
              <Button variant="primary" size="sm" disabled={!!working} onClick={() => void post()}><Send className="size-4" /> {working === 'posting' ? 'Posting…' : `Post to ${confirm.key}`}</Button>
              <Button variant="ghost" size="sm" disabled={!!working} onClick={() => setConfirm(undefined)}>Cancel</Button>
            </div>
          </section>
        ) : (
          <div className="flex flex-wrap gap-2">
            {again
              ? <Button variant="primary" size="sm" disabled={busy || !!working} onClick={() => onAsk({ decisions, ...(note.trim() ? { note: note.trim() } : {}) })}><Search className="size-4" /> Ask again</Button>
              : !c.posted && <Button variant="primary" size="sm" disabled={busy || !!working || edit !== undefined} onClick={() => void look()}><MessageSquare className="size-4" /> Post to {key}</Button>}
            {!c.posted && edit === undefined && <Button size="sm" disabled={!!working} onClick={() => setEdit(c.text)}>Edit</Button>}
            <Button size="sm" onClick={() => void copy()}><ClipboardCopy className="size-4" /> {copied === 'yes' ? 'Copied' : 'Copy text'}</Button>
            <Button variant="ghost" size="sm" disabled={!!working} onClick={() => void api.discardDraft(f.id).then(refresh)}>Dismiss</Button>
          </div>
        )}
        {failed && <p role="alert" className="text-sm text-bad">{failed}</p>}
        {copied === 'failed' && <p role="alert" className="text-sm text-bad">The text could not be copied. Try again.</p>}
        {!c.posted && <p className="text-xs text-muted-foreground">Nobody else sees these until you post them. You see exactly what will be posted before it is.</p>}
      </CardBody>
    </Card>
  );
}
