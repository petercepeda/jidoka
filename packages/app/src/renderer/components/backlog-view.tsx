import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, CircleAlert, RefreshCw } from 'lucide-react';
import { ticketSources } from '@jidoka/core/products';
import { sortByReadiness } from '@jidoka/core/scoring';
import { api } from '@/lib/api';
import { GRADE_TONE } from '@/lib/attention';
import { getPref, setPref } from '@/lib/prefs';
import { cn } from '@/lib/utils';
import type { BacklogRow, BacklogView as Backlog } from '../../shared/api';
import { Asks } from './asks';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Link } from './ui/link';

const select = 'h-9 max-w-64 rounded-lg border border-border bg-muted/50 px-2 text-sm focus-visible:outline-2 focus-visible:outline-primary';
type Order = 'highest' | 'lowest';

function Row({ t, workItemId, onOpen }: { t: BacklogRow; workItemId?: string; onOpen: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const add = async () => {
    setBusy(true); setError(undefined);
    // "owner/repo#12" could also be a pull request, so a GitHub issue goes by its address.
    const r = await api.addLink(t.key.includes('#') && t.url ? t.url : t.key).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
    if (!r.ok) setError(r.error);
    setBusy(false);
  };
  return (
    <Card>
      <div className="flex items-center gap-3 p-3">
        <button aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-primary">
          <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{t.title}</span>
            <span className="block truncate text-xs text-muted-foreground"><span className="font-mono">{t.key}</span>{[t.status, t.assignee].filter(Boolean).map((x) => ` · ${x}`)}</span>
          </span>
          {t.readiness.grade && t.readiness.score !== undefined ? <Badge tone={GRADE_TONE[t.readiness.grade]}>{t.readiness.label} · {t.readiness.score}</Badge> : <Badge>Not enough to score</Badge>}
        </button>
        {workItemId ? <Button size="sm" className="w-16" onClick={() => onOpen(workItemId)} aria-label={`Open ${t.key}`}>Open</Button>
          : <Button size="sm" className="w-16" disabled={busy} onClick={() => void add()} aria-label={`Add ${t.key} to your inbox`}>{busy ? 'Adding' : 'Add'}</Button>}
      </div>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-bad">{error}</p>}
      {open && (
        <div className="flex flex-col gap-2 border-t border-border px-4 py-3">
          <Asks audit={t} />
          <p className="flex gap-3 text-xs text-muted-foreground">{t.hygiene.score !== undefined && <span>Tidiness {t.hygiene.score}</span>}{t.url && <Link href={t.url}>{t.key.includes('#') ? 'Open on GitHub' : 'Open in Jira'}</Link>}</p>
        </div>
      )}
    </Card>
  );
}

/** A product's, project's or repository's open tickets, ranked by readiness. `active` is false while another page covers this one. */
export function BacklogView({ active, inInbox, onOpen, onOpenSettings }: { active: boolean; /** Ticket key to work item id. */ inInbox: ReadonlyMap<string, string>; onOpen: (id: string) => void; onOpenSettings: () => void }) {
  const [sources, setSources] = useState<{ id: string; label: string; /** Changes when the source's settings do. */ stamp: string }[]>();
  const [picked, setPicked] = useState<string | undefined>(getPref('backlogSource'));
  const [order, setOrder] = useState<Order>(getPref('backlogOrder') === 'lowest' ? 'lowest' : 'highest');
  const [data, setData] = useState<Extract<Backlog, { ok: true }>>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  // Read again each time the page is shown: a product may just have been added or changed.
  useEffect(() => {
    if (active) void api.getSettings().then(({ settings }) => setSources([
      ...ticketSources(settings).map((s) => ({ id: s.id, label: s.label, stamp: JSON.stringify([s, settings.products, settings.jira]) })),
      ...Object.keys(settings.repos).sort().map((r) => ({ id: r, label: r, stamp: r })),
    ]));
  }, [active]);
  const source = sources?.find((s) => s.id === picked) ?? sources?.[0];
  const id = source?.id, stamp = source?.stamp;

  const load = useCallback(() => {
    if (!id || !stamp) return;
    const mine = ++seq.current;
    setLoading(true); setError(undefined); setData(undefined);
    void api.listBacklog(id)
      .catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
      .then((r) => {
        if (mine !== seq.current) return; // a newer choice replaced this one
        if (r.ok) setData(r); else setError(r.error);
        setLoading(false);
      });
  }, [id, stamp]);
  useEffect(load, [load]);

  const rows = useMemo(() => sortByReadiness(data?.items ?? [], order), [data, order]);
  const count = (g: BacklogRow['readiness']['grade']) => rows.filter((r) => r.readiness.grade === g).length;
  const unscored = count(undefined);

  if (sources && !source) return (
    <div className="mx-auto flex max-w-3xl flex-col items-start gap-3 p-6 text-sm text-muted-foreground">
      <p>Add a repository or a product in Settings, and its open tickets will be listed here.</p>
      <Button variant="primary" size="sm" onClick={onOpenSettings}>Open Settings</Button>
    </div>
  );
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-6">
      <header>
        <h1 className="text-xl font-semibold">Backlog</h1>
        <p className="mt-1 text-sm text-muted-foreground">Open tickets, ranked by whether an agent could build them without stopping to ask.</p>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Product, project or repository" value={id ?? ''} onChange={(e) => { setPicked(e.target.value); setPref('backlogSource', e.target.value); }} className={select}>
          {(sources ?? []).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <select aria-label="Order" value={order} onChange={(e) => { const o = e.target.value as Order; setOrder(o); setPref('backlogOrder', o); }} className={select}>
          <option value="highest">Most ready first</option>
          <option value="lowest">Least ready first</option>
        </select>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={load} disabled={loading} aria-label="Fetch again"><RefreshCw className={cn('size-4', loading && 'animate-spin')} /></Button>
      </div>
      {loading && <p role="status" className="text-sm text-muted-foreground">Reading and scoring open tickets…</p>}
      {error && <p role="alert" className="flex items-start gap-2 text-sm text-bad"><CircleAlert className="mt-0.5 size-4 shrink-0" /> {error}</p>}
      {data && rows.length === 0 && <p className="text-sm text-muted-foreground">No open tickets here.{data.skipped > 0 && ` ${data.skipped} epic${data.skipped === 1 ? ' is' : 's are'} left out.`}</p>}
      {rows.length > 0 && data && (
        <>
          <p className="text-xs text-muted-foreground">
            {[`${count('ready')} ready`, `${count('needs_pass')} need a pass first`, `${count('not_ready')} not ready`, ...(unscored ? [`${unscored} without enough to score`] : [])].join(' · ')}
            {data.skipped > 0 && ` · ${data.skipped} epic${data.skipped === 1 ? '' : 's'} left out`}
            {data.more && `. Only the first ${data.items.length + data.skipped} open tickets were read.`}
          </p>
          <ul className="flex flex-col gap-2">
            {rows.map((t) => { const w = inInbox.get(t.key); return <li key={t.key}><Row t={t} {...(w ? { workItemId: w } : {})} onOpen={onOpen} /></li>; })}
          </ul>
        </>
      )}
    </div>
  );
}
