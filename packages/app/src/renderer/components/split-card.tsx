import { useState } from 'react';
import { Scissors, Send } from 'lucide-react';
import { childUrl, type SplitPiece } from '@jidoka/core/split';
import { api } from '@/lib/api';
import type { RefineChanges, SplitPreview, WorkItemView } from '../../shared/api';
import { Choices, decisionsOf } from './choices';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';
import { Link } from './ui/link';

const FIELD = 'w-full rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary';

function Piece({ piece, on, url, locked, onToggle, onSave }: { piece: SplitPiece; on: boolean; url?: string; locked: boolean; onToggle: () => void; onSave: (to: { title: string; text: string }) => Promise<string | undefined> }) {
  const [edit, setEdit] = useState<{ title: string; text: string }>();
  const [error, setError] = useState<string>();
  const save = async () => { const e = await onSave(edit!); setError(e); if (!e) setEdit(undefined); };
  if (edit) {
    return (
      <li className="flex flex-col gap-2 rounded-lg border border-border p-3">
        <input aria-label="Title" value={edit.title} maxLength={250} onChange={(e) => setEdit({ ...edit, title: e.target.value })} className={FIELD} />
        <textarea aria-label="Description" rows={8} value={edit.text} onChange={(e) => setEdit({ ...edit, text: e.target.value })} className={FIELD} />
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <div className="flex gap-2">
          <Button size="sm" onClick={() => void save()}>Save</Button>
          <Button variant="ghost" size="sm" onClick={() => { setEdit(undefined); setError(undefined); }}>Cancel</Button>
        </div>
      </li>
    );
  }
  return (
    <li className="flex items-start gap-3 rounded-lg border border-border p-3 text-sm">
      {piece.done ? <span aria-hidden className="text-ok">✓</span> : <input type="checkbox" aria-label={`Create "${piece.title}"`} checked={on} disabled={locked} onChange={onToggle} className="mt-0.5 size-4 accent-primary" />}
      <details className="min-w-0 flex-1">
        <summary className="cursor-pointer break-words font-medium">{piece.title}</summary>
        <p className="mt-2 whitespace-pre-wrap break-words text-muted-foreground">{piece.text || '(no description)'}</p>
        {!piece.done && <Button className="mt-2" variant="ghost" size="sm" disabled={locked} onClick={() => setEdit({ title: piece.title, text: piece.text })}>Edit</Button>}
      </details>
      {piece.done && <span className="shrink-0 text-xs text-muted-foreground">{!piece.done.key ? 'Already on the ticket' : url ? <Link href={url}>{piece.done.key}</Link> : piece.done.key}</span>}
    </li>
  );
}

/** The proposed smaller tickets. Choosing which to create is the safety, and one confirmation shows exactly what goes out (H1). */
export function SplitCard({ view, busy, onSplit, refresh }: { view: WorkItemView; busy: boolean; onSplit: (changes: RefineChanges) => void; refresh: () => void }) {
  const s = view.split;
  const alone = s?.content.pieces.length === 1 && !s.content.basedOn?.existing.length;
  // Once some were created on purpose, the rest were left out on purpose. A single piece is the ticket itself again.
  const [off, setOff] = useState<Set<number>>(() => new Set(s && (s.taken || alone) ? s.content.pieces.keys() : []));
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState<SplitPreview & { ok: true }>();
  const [working, setWorking] = useState<'checking' | 'creating'>();
  const [failed, setFailed] = useState<string>();
  if (!s) return null;
  const { content: c } = s;
  const jira = !!view.buildRepos;
  const many = (n: number) => `${n} ${jira ? 'subtask' : 'issue'}${n === 1 ? '' : 's'}`;
  const picks = c.pieces.flatMap((p, i) => (!p.done && !off.has(i) ? [i] : []));
  const there = c.pieces.filter((p) => p.done).length;
  const left = c.pieces.some((p) => !p.done);
  const decisions = decisionsOf(c.questions, picked);
  const again = decisions.length > 0 || !!note.trim();
  const parent = { key: view.row.ticketKey ?? '', ...(view.ticket?.url ? { url: view.ticket.url } : {}) };
  const run = async (doing: 'checking' | 'creating', fn: () => Promise<string | undefined>) => {
    setWorking(doing); setFailed(undefined);
    try { setFailed(await fn()); } catch (e) { setFailed(e instanceof Error ? e.message : String(e)); } finally { setWorking(undefined); }
  };
  const look = () => run('checking', async () => {
    const p = await api.previewSplit(s.id, picks);
    if (p.ok) { setConfirm(p); return undefined; }
    refresh();
    return p.already ? undefined : p.error;
  });
  const create = () => run('creating', async () => {
    try { const r = await api.createSplit(s.id, picks); return r.ok ? undefined : r.error; }
    finally { setConfirm(undefined); refresh(); }
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle>Proposed split</CardTitle>
        {c.pieces.length > 1 && <Badge className="ml-auto" tone={there ? 'ok' : 'neutral'}>{there ? `${there} of ${c.pieces.length} on the ticket` : `into ${c.pieces.length}`}</Badge>}
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        {alone && <p className="text-sm font-medium">This looks small enough to stay one ticket.</p>}
        {c.overview && <p className="whitespace-pre-wrap break-words text-sm">{c.overview}</p>}
        {c.pieces.length > 0 && (
          <ul className="flex flex-col gap-2">
            {c.pieces.map((p, i) => {
              const url = p.done?.key ? childUrl(parent, p.done.key) : undefined;
              return (
                <Piece key={i} piece={p} on={!off.has(i)} locked={!!working} {...(url ? { url } : {})}
                  onToggle={() => { setConfirm(undefined); setOff((was) => { const next = new Set(was); if (!next.delete(i)) next.add(i); return next; }); }}
                  onSave={async (to) => { const r = await api.editPiece(s.id, i, to); if (!r.ok) return r.error; setConfirm(undefined); refresh(); return undefined; }} />
              );
            })}
          </ul>
        )}
        <Choices questions={c.questions} picked={picked} onPick={setPicked} />
        <textarea aria-label="What to change in the split" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything to split differently? (optional)" className={FIELD} />
        {confirm && !again ? (
          <section aria-label={`Create ${many(confirm.create.length)}`} className="flex flex-col gap-3 rounded-lg border border-primary/50 bg-primary/5 p-3 text-sm">
            <p className="font-medium">This creates {many(confirm.create.length)} {jira ? `under ${confirm.key} in Jira` : `for ${confirm.key} on GitHub`}:</p>
            <div tabIndex={0} role="group" aria-label="What will be created" className="flex max-h-72 flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-card p-3 focus-visible:outline-2 focus-visible:outline-primary">
              {confirm.create.map((p) => <div key={p.title}><p className="break-words font-medium">{p.title}</p><p className="mt-1 whitespace-pre-wrap break-words text-muted-foreground">{p.text}</p></div>)}
            </div>
            {confirm.changed && <p className="text-warn">Someone changed {confirm.key} after this split was proposed. Check that it still fits, or split again.</p>}
            <ul className="flex list-disc flex-col gap-1 pl-5 text-muted-foreground">
              {confirm.existing.length > 0 && <li>Skipped, because {confirm.key} already has {confirm.existing.length === 1 ? 'it' : 'them'}: {confirm.existing.join(', ')}.</li>}
              {confirm.later > 0 && <li>{confirm.later} more will be left for another click.</li>}
              {!jira && <li>Each one also says "Part of #{confirm.key.split('#')[1]}", which links it to this issue.</li>}
              <li>Everyone who can see the {jira ? 'project' : 'repository'} will see {confirm.create.length === 1 ? 'it' : 'them'}, under your name. {jira ? 'Jira' : 'GitHub'} may notify people.</li>
              <li>{confirm.key} itself stays as it is, and nobody is assigned.</li>
            </ul>
            <div className="flex gap-2">
              <Button variant="primary" size="sm" disabled={!!working} onClick={() => void create()}><Send className="size-4" /> {working === 'creating' ? 'Creating…' : `Create ${many(confirm.create.length)}`}</Button>
              <Button variant="ghost" size="sm" disabled={!!working} onClick={() => setConfirm(undefined)}>Cancel</Button>
            </div>
          </section>
        ) : (
          <div className="flex flex-wrap gap-2">
            {again
              ? <Button variant="primary" size="sm" disabled={busy || !!working} onClick={() => onSplit({ decisions, ...(note.trim() ? { note: note.trim() } : {}) })}><Scissors className="size-4" /> Split again</Button>
              : left && <Button variant="primary" size="sm" disabled={busy || !!working || !picks.length} onClick={() => void look()}><Send className="size-4" /> {picks.length ? `Create ${many(picks.length)}` : `Create ${jira ? 'subtasks' : 'issues'}`}</Button>}
            <Button variant="ghost" size="sm" disabled={!!working} onClick={() => void api.discardDraft(s.id).then(refresh)}>Dismiss</Button>
          </div>
        )}
        {failed && <p role="alert" className="text-sm text-bad">{failed}</p>}
        {left && <p className="text-xs text-muted-foreground">You see exactly what will be created before it is.</p>}
      </CardBody>
    </Card>
  );
}
