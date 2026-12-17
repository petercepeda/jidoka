import { useState } from 'react';
import { ClipboardCopy, PenLine, Send } from 'lucide-react';
import type { LineSource, ProposedLine } from '@jidoka/core/refinement';
import { GRADE_TONE } from '@/lib/attention';
import { api } from '@/lib/api';
import type { RefineChanges, TicketUpdatePreview, WorkItemView } from '../../shared/api';
import { TicketUpdate } from './ticket-update';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const SOURCE: Record<LineSource, string> = { stated: 'from the ticket', derived: 'from the code', convention: 'suggested', decided: 'you decided' };

function Source({ line }: { line: ProposedLine }) {
  // A suggestion, or a line with no source, is what to read most closely: nothing in the ticket or the code says it.
  const weak = !line.from || line.from === 'convention';
  return <span className={`text-xs ${weak ? 'text-warn' : 'text-muted-foreground'}`}>{line.from ? SOURCE[line.from] : 'no source given'}{line.where && <>: <span className="break-all font-mono">{line.where}</span></>}</span>;
}

/** The proposed ticket text, with where each line comes from, and the choices it leaves to the person. */
export function RefineCard({ view, busy, onRefine, refresh }: { view: WorkItemView; busy: boolean; onRefine: (changes: RefineChanges) => void; refresh: () => void }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [note, setNote] = useState('');
  const [copied, setCopied] = useState<'yes' | 'failed'>();
  const [confirm, setConfirm] = useState<TicketUpdatePreview & { ok: true }>();
  const [checking, setChecking] = useState(false);
  const [failed, setFailed] = useState<{ error: string; changed: boolean }>();
  const r = view.refinement;
  if (!r) return null;
  const { content: c } = r;
  const decisions = c.questions.flatMap((q) => (picked[q.question] ? [{ question: q.question, choice: picked[q.question]! }] : []));
  const changes = decisions.length > 0 || !!note.trim();
  const copy = async () => { try { await api.copyRefinement(r.id); setCopied('yes'); } catch { setCopied('failed'); } refresh(); };
  const review = async () => {
    setChecking(true); setFailed(undefined);
    try { const p = await api.previewTicketUpdate(r.id); if (p.ok) setConfirm(p); else if (p.already) refresh(); else setFailed({ error: p.error, changed: !!p.changed }); }
    catch (e) { setFailed({ error: e instanceof Error ? e.message : String(e), changed: false }); }
    finally { setChecking(false); }
  };
  // With something to change, or a ticket that changed under it, this text is not the one to write.
  const again = changes || !!failed?.changed;
  const before = view.ticket?.audit?.readiness.score;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Proposed text</CardTitle>
        {r.readiness?.grade && r.readiness.score !== undefined && (
          <Badge className="ml-auto" tone={GRADE_TONE[r.readiness.grade]}>{r.readiness.label} · {before !== undefined ? `${Math.round(before)} → ` : ''}{Math.round(r.readiness.score)}</Badge>
        )}
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        {c.title && <p className="text-sm"><span className="text-muted-foreground">Suggested title:</span> <span className="font-medium">{c.title}</span></p>}
        {c.sections.map((s, i) => (
          <section key={i} className="text-sm">
            {s.heading && <h3 className="font-medium">{s.heading}</h3>}
            <ul className="mt-1 flex flex-col gap-2">
              {s.lines.map((l, n) => <li key={n}><p className="whitespace-pre-wrap break-words">{l.text}</p><Source line={l} /></li>)}
            </ul>
          </section>
        ))}
        {c.open.length > 0 && (
          <section className="text-sm">
            <h3 className="font-medium">Open questions</h3>
            <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">{c.open.map((q, i) => <li key={i} className="break-words">{q}</li>)}</ul>
          </section>
        )}
        {c.questions.map((q) => (
          <fieldset key={q.question} className="text-sm">
            <legend className="font-medium">{q.question}</legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {q.options.map((o) => {
                const on = picked[q.question] === o.label;
                return (
                  <button key={o.label} type="button" aria-pressed={on} onClick={() => setPicked(({ [q.question]: was, ...rest }) => (was === o.label ? rest : { ...rest, [q.question]: o.label }))}
                    className={`max-w-full rounded-lg border px-3 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-primary ${on ? 'border-primary bg-primary/10' : 'border-border hover:bg-accent'}`}>
                    {o.label}{o.recommended && <span className="text-xs text-muted-foreground"> · recommended</span>}
                    {o.detail && <span className="block text-xs text-muted-foreground">{o.detail}</span>}
                  </button>
                );
              })}
            </div>
          </fieldset>
        ))}
        <textarea aria-label="What to change in the proposed text" rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Anything to change? (optional)"
          className="w-full rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary" />
        {confirm && !again ? (
          <TicketUpdate draftId={r.id} preview={confirm} onCancel={() => setConfirm(undefined)} onDone={refresh} onFailed={(error, changed) => { setConfirm(undefined); setFailed({ error, changed }); }} />
        ) : (
        <div className="flex flex-wrap gap-2">
          {!again && <Button variant="primary" size="sm" disabled={busy || checking} onClick={() => void review()}><Send className="size-4" /> Update the ticket</Button>}
          {again && <Button variant="primary" size="sm" disabled={busy} onClick={() => onRefine({ decisions, ...(note.trim() ? { note: note.trim() } : {}) })}><PenLine className="size-4" /> Refine again</Button>}
          <Button size="sm" onClick={() => void copy()}><ClipboardCopy className="size-4" /> {copied === 'yes' ? 'Copied' : 'Copy text'}</Button>
          <Button variant="ghost" size="sm" onClick={() => void api.discardDraft(r.id).then(refresh)}>Dismiss</Button>
        </div>
        )}
        {failed && <p role="alert" className="text-sm text-bad">{failed.error}</p>}
        {copied === 'failed' && <p role="alert" className="text-sm text-bad">The text could not be copied. Try again.</p>}
        <p className="text-xs text-muted-foreground">A build reads the ticket, not this, so update the ticket first. The sources are left out and the open questions stay in. You see exactly what will be written before it is.</p>
      </CardBody>
    </Card>
  );
}
