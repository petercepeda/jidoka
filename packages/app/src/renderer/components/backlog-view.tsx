import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, CircleAlert, RefreshCw } from 'lucide-react';
import { groupBacklog, searchTickets, type BacklogGroup } from '@jidoka/core/backlog';
import type { InboxRow } from '@jidoka/core/inbox';
import { ticketSources } from '@jidoka/core/products';
import { api } from '@/lib/api';
import { ATTENTION, GRADE_TONE } from '@/lib/attention';
import { getPref, setPref } from '@/lib/prefs';
import { cn } from '@/lib/utils';
import { EVERYTHING, type BacklogRow, type BacklogView as Backlog } from '../../shared/api';
import { Asks } from './asks';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card } from './ui/card';
import { Link } from './ui/link';

const field = 'h-9 rounded-lg border border-border bg-muted/50 px-2 text-sm focus-visible:outline-2 focus-visible:outline-primary';
const GROUP: Record<BacklogGroup, string> = { waiting: 'Waiting for you', running: 'Working now', ready: 'Ready to build', needs_work: 'Needs work first', under_way: 'Already under way' };
const ANYONE = '', NOBODY = ':nobody';

function Row({ t, group, item, onOpen }: { t: BacklogRow; group: BacklogGroup; item?: InboxRow; onOpen: (id: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const show = async () => {
    setBusy(true); setError(undefined);
    try {
      // "owner/repo#12" could also be a pull request, so a GitHub issue goes by its address.
      const r = item ? { ok: true as const, workItemId: item.id } : await api.addLink(t.key.includes('#') && t.url ? t.url : t.key);
      if (!r.ok) setError(r.error); else if (r.workItemId) await onOpen(r.workItemId);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const building = group === 'ready' || group === 'needs_work';
  // Where Jidoka left it, when it has done something with the ticket.
  const left = item && item.runCount > 0 ? item.reason : undefined;
  return (
    <li className="border-t border-border">
      <div className="flex items-center gap-3 px-3 py-2.5">
        <button aria-expanded={open} onClick={() => setOpen(!open)} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-primary">
          <ChevronRight className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-90')} />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">{t.title}</span>
            <span className="block truncate text-xs text-muted-foreground"><span className="font-mono">{t.key}</span>{[t.product, t.type, t.status, t.assignee].filter(Boolean).map((x) => ` · ${x}`)}</span>
            {building && !open && (left ?? t.asks[0]) && <span className="block truncate text-xs text-muted-foreground">{left ?? `${t.asks[0]!.asks}${t.asks.length > 1 ? ` And ${t.asks.length - 1} more.` : ''}`}</span>}
          </span>
        </button>
        {!building && item ? <Badge tone={ATTENTION[item.attention].tone} className="max-w-64 shrink-0"><span className="truncate" title={item.reason}>{item.reason}</span></Badge>
          : t.readiness.grade && t.readiness.score !== undefined ? <Badge tone={GRADE_TONE[t.readiness.grade]}>{t.readiness.label} · {t.readiness.score}</Badge> : <Badge>Not enough to score</Badge>}
        <Button size="sm" className="w-16" disabled={busy} onClick={() => void show()} aria-label={`Open ${t.key}`}>Open</Button>
      </div>
      {error && <p role="alert" className="px-4 pb-3 text-sm text-bad">{error}</p>}
      {open && (
        <div className="flex flex-col gap-3 px-4 pb-4 pl-[38px]">
          {left && building && <p className="text-sm text-muted-foreground">{left}.</p>}
          <Asks audit={t} />
          {t.url && <p className="text-xs"><Link href={t.url}>{t.key.includes('#') ? 'Open on GitHub' : 'Open in Jira'}</Link></p>}
        </div>
      )}
    </li>
  );
}

/** Open tickets, grouped by what to do with them next. `active` is false while another page covers this one. */
export function BacklogView({ active, inbox, onOpen, onOpenSettings }: { active: boolean; inbox: readonly InboxRow[]; onOpen: (id: string) => Promise<void>; onOpenSettings: () => void }) {
  const [sources, setSources] = useState<{ id: string; label: string; /** Changes when the source's settings do. */ stamp: string }[]>();
  const [picked, setPicked] = useState<string | undefined>(getPref('backlogSource'));
  const [search, setSearch] = useState('');
  const [person, setPerson] = useState(getPref('backlogPerson') ?? ANYONE);
  const [data, setData] = useState<Extract<Backlog, { ok: true }> & { of: string }>();
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const seq = useRef(0);

  // Read again each time the page is shown: a product may just have been added or changed.
  useEffect(() => {
    if (active) void api.getSettings().then(({ settings }) => {
      const tracker = ticketSources(settings).map((s) => ({ id: s.id, label: s.label, stamp: JSON.stringify([s, settings.products, settings.jira]) }));
      const repos = Object.keys(settings.repos).sort().map((r) => ({ id: r, label: r, stamp: r }));
      const all = tracker.length ? tracker : repos;
      const label = tracker.length ? (settings.products?.length ? 'Every product' : 'Every project') : 'Every repository';
      setSources([...(all.length > 1 ? [{ id: EVERYTHING, label, stamp: JSON.stringify(all) }] : []), ...tracker, ...repos]);
    });
  }, [active]);
  const source = sources?.find((s) => s.id === picked) ?? sources?.[0];
  const id = source?.id, stamp = source?.stamp;

  const load = useCallback(() => {
    if (!id || !stamp) return;
    const mine = ++seq.current;
    setLoading(true); setError(undefined);
    setData((d) => (d?.of === id ? d : undefined)); // fetching the same list again keeps it, and your place in it, on screen
    void api.listBacklog(id)
      .catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }))
      .then((r) => {
        if (mine !== seq.current) return; // a newer choice replaced this one
        if (r.ok) setData({ ...r, of: id }); else { setError(r.error); setData(undefined); }
        setLoading(false);
      });
  }, [id, stamp]);
  useEffect(load, [load]);

  const items = data?.items;
  const people = useMemo(() => [...new Set((items ?? []).flatMap((t) => t.assignee ?? []))].sort((a, b) => a.localeCompare(b)), [items]);
  // A remembered person with nothing here must not hide everything.
  const who = person === NOBODY || people.includes(person) ? person : ANYONE;
  const shown = useMemo(() => searchTickets(items ?? [], search).filter((t) => who === ANYONE || (who === NOBODY ? !t.assignee : t.assignee === who)), [items, search, who]);
  const groups = useMemo(() => groupBacklog(shown, inbox), [shown, inbox]);
  const byKey = useMemo(() => new Map(inbox.flatMap((r) => (r.ticketKey ? [[r.ticketKey, r] as const] : []))), [inbox]);

  if (sources && !source) return (
    <div className="mx-auto flex max-w-3xl flex-col items-start gap-3 p-6 text-sm text-muted-foreground">
      <p>Add a repository or a product in Settings, and its open tickets will be listed here.</p>
      <Button variant="primary" size="sm" onClick={onOpenSettings}>Open Settings</Button>
    </div>
  );
  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4 p-6">
      <header>
        <h1 className="text-xl font-semibold">Backlog</h1>
        <p className="mt-1 text-sm text-muted-foreground">Open tickets, grouped by what to do next. The ones an agent could build without stopping to ask are ready.</p>
      </header>
      <div className="flex flex-wrap items-center gap-2">
        <select aria-label="Product, project or repository" value={id ?? ''} onChange={(e) => { setPicked(e.target.value); setPref('backlogSource', e.target.value); }} className={cn(field, 'max-w-64')}>
          {(sources ?? []).map((s) => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        <input type="search" aria-label="Search tickets" placeholder="Search key, title or person" value={search} onChange={(e) => setSearch(e.target.value)} className={cn(field, 'min-w-40 flex-1 px-3')} />
        <select aria-label="Assigned to" value={who} onChange={(e) => { setPerson(e.target.value); setPref('backlogPerson', e.target.value); }} className={cn(field, 'max-w-48')}>
          <option value={ANYONE}>Anyone</option>
          <option value={NOBODY}>Unassigned</option>
          {people.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        <Button variant="ghost" size="sm" onClick={load} disabled={loading} aria-label="Fetch again"><RefreshCw className={cn('size-4', loading && 'animate-spin')} /></Button>
      </div>
      {loading && !data && <p role="status" className="text-sm text-muted-foreground">Reading and scoring open tickets…</p>}
      {error && <p role="alert" className="flex items-start gap-2 text-sm text-bad"><CircleAlert className="mt-0.5 size-4 shrink-0" /> {error}</p>}
      {data?.failed.map((f) => <p key={f.label} role="alert" className="flex items-start gap-2 text-sm text-bad"><CircleAlert className="mt-0.5 size-4 shrink-0" /> <span className="min-w-0 break-words">{f.label} could not be read, so its tickets are missing here. {f.error}</span></p>)}
      {data && shown.length === 0 && <p className="text-sm text-muted-foreground">{data.items.length ? 'No open ticket matches.' : data.failed.length ? 'No open tickets in the rest.' : 'No open tickets here.'}</p>}
      {groups.map(({ group, tickets }) => (
        <Card key={group} className="overflow-hidden">
          <section aria-label={GROUP[group]}>
            <h2 className="bg-muted/50 px-4 py-2 text-sm font-medium">{GROUP[group]} <span className="tabular-nums text-muted-foreground">{tickets.length}</span></h2>
            <ul>{tickets.map((t) => { const item = byKey.get(t.key); return <Row key={t.key} t={t} group={group} {...(item ? { item } : {})} onOpen={onOpen} />; })}</ul>
          </section>
        </Card>
      ))}
      {data && (data.skipped > 0 || data.more.length > 0) && (
        <p className="text-xs text-muted-foreground">
          {data.skipped > 0 && `${data.skipped} epic${data.skipped === 1 ? ' is' : 's are'} left out. `}
          {data.more.length > 0 && `Only the first 100 open tickets were read from ${data.more.join(', ')}.`}
        </p>
      )}
    </div>
  );
}
