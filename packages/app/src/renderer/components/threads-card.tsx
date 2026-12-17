import { useCallback, useEffect, useState } from 'react';
import { MessageSquareReply, RefreshCw } from 'lucide-react';
import { api } from '@/lib/api';
import type { ThreadView, WorkItemView } from '../../shared/api';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

/** Praise needs no answer, so it starts unticked (and stays visible). Looks past a leading emoji. */
const isPraise = (t: ThreadView) => /^[^\p{L}]*praise\b/iu.test(t.comments[0]?.body ?? '');
const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n).trimEnd()}…` : t);

/** The pull request's open comment threads. Pick the ones to act on; one run fixes what is right to fix, pushes, and drafts the replies. */
export function ThreadsCard({ view, refresh, onCount }: { view: WorkItemView; refresh: () => void; onCount?: (n: number) => void }) {
  const [threads, setThreads] = useState<ThreadView[]>();
  const [error, setError] = useState<string>();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string>();
  const running = !!view.active;
  const runId = view.active?.runId;

  const load = useCallback(async () => {
    setError(undefined);
    const r = await api.listThreads(view.row.id);
    if (!r.ok) { setError(r.error); return; }
    setThreads(r.threads);
    onCount?.(r.threads.length);
    // Everything unanswered but praise is picked to start with; a thread that has gone, or been answered since, is dropped from the choice.
    const open = (t: ThreadView) => !t.replied;
    setPicked((p) => (p.size === 0 ? new Set(r.threads.filter((t) => open(t) && !isPraise(t)).map((t) => t.id)) : new Set([...p].filter((id) => r.threads.some((t) => t.id === id && open(t))))));
  }, [view.row.id, onCount]);
  // Reads on open, and again whenever a run finishes (the replies or the push may have changed what is open).
  useEffect(() => { void load(); }, [load, runId, view.replies.length, view.row.prVersion]);

  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const go = async () => {
    setBusy(true); setMsg(undefined);
    try {
      const r = await api.addressThreads(view.row.id, [...picked]);
      if (!r.ok) setMsg(r.error); else if (r.notes.length) setMsg(r.notes.join(' '));
      refresh();
    } finally { setBusy(false); }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><MessageSquareReply className="size-4" /> Review comments</CardTitle>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void load()} disabled={busy} aria-label="Refresh comments"><RefreshCw className="size-3.5" /></Button>
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        {!error && !threads && <p className="text-sm text-muted-foreground">Reading the comments…</p>}
        {threads && threads.length === 0 && <p className="text-sm text-muted-foreground">No unresolved comments on this pull request.</p>}
        {threads && threads.length > 0 && (
          <>
            <ul className="flex flex-col gap-2">
              {threads.map((t) => {
                const first = t.comments[0]!;
                const last = t.comments[t.comments.length - 1]!;
                return (
                  <li key={t.id} className={`rounded-lg border border-border p-3 ${t.replied ? 'opacity-60' : ''}`}>
                    <label className="flex items-start gap-2.5 text-sm">
                      <input type="checkbox" className="mt-1" checked={picked.has(t.id)} disabled={running || busy || !!t.replied} onChange={() => toggle(t.id)} />
                      <span className="flex min-w-0 flex-col gap-1">
                        <span className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                          {t.path && <span className="font-mono">{t.path}{t.line ? `:${t.line}` : ''}</span>}
                          {t.outdated && <Badge tone="warn">Outdated</Badge>}
                          {isPraise(t) && <Badge tone="ok">Praise</Badge>}
                          {t.replied && <Badge tone="primary">{t.replied === 'posted' ? 'Replied' : 'Reply drafted'}</Badge>}
                          <span>{first.author}{t.comments.length > 1 ? ` · ${t.comments.length} comments` : ''}</span>
                        </span>
                        <span className="whitespace-pre-wrap leading-relaxed">{clip(first.body, 400)}</span>
                        {t.comments.length > 1 && <span className="whitespace-pre-wrap text-muted-foreground">{last.author}: {clip(last.body, 200)}</span>}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            <div className="flex items-center gap-3">
              <Button variant="primary" size="sm" onClick={() => void go()} disabled={busy || running || picked.size === 0}>
                {busy ? 'Starting…' : `Address ${picked.size} comment${picked.size === 1 ? '' : 's'}`}
              </Button>
              <span className="text-xs text-muted-foreground">Fixes what is right to fix, pushes to this pull request's branch, and posts a reply on each thread.</span>
            </div>
          </>
        )}
        {msg && <p role="alert" className="text-sm text-bad">{msg}</p>}
        {view.addressNote && !running && <p className="text-sm text-muted-foreground">{view.addressNote}</p>}
      </CardBody>
    </Card>
  );
}
