import { useCallback, useEffect, useMemo, useState } from 'react';
import { GitPullRequest, Inbox, Settings as SettingsIcon, Sparkles } from 'lucide-react';
import type { Attention, InboxRow } from '@jidoka/core/inbox';
import { api } from '@/lib/api';
import { ATTENTION } from '@/lib/attention';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Detail } from '@/components/detail';
import { InboxList } from '@/components/inbox-list';
import { SettingsView } from '@/components/settings-view';

type Filter = 'all' | Attention;
const FILTERS: Filter[] = ['all', 'needs_decision', 'running', 'failed'];

export function App() {
  const [rows, setRows] = useState<InboxRow[] | undefined>();
  const [error, setError] = useState<string>();
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string>();
  const [view, setView] = useState<'inbox' | 'settings'>('inbox');
  const [showStart, setShowStart] = useState(false);
  const [prText, setPrText] = useState('');
  const [starting, setStarting] = useState(false);
  const [startMsg, setStartMsg] = useState<{ ok: boolean; text: string }>();

  const load = useCallback((p: Promise<InboxRow[]>) => p.then(setRows).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))), []);
  useEffect(() => { void load(api.inbox()); return api.onChange(() => void load(api.inbox())); }, [load]);

  const startReview = async () => {
    setStarting(true); setStartMsg(undefined);
    try {
      const r = await api.startReview(prText);
      if (r.ok) { setPrText(''); setShowStart(false); setStartMsg(r.notes.length ? { ok: true, text: r.notes.join(' ') } : undefined); void load(api.inbox()); }
      else setStartMsg({ ok: false, text: r.error });
    } finally { setStarting(false); }
  };

  const visible = useMemo(() => (rows ?? []).filter((r) => filter === 'all' || r.attention === filter), [rows, filter]);
  const count = (f: Filter) => (f === 'all' ? rows?.length ?? 0 : (rows ?? []).filter((r) => r.attention === f).length);
  const current = (rows ?? []).find((r) => r.id === selected) ?? visible[0];

  const navButton = (v: 'inbox' | 'settings', label: string, Icon: typeof Inbox, extra = '') => (
    <button onClick={() => setView(v)} aria-label={label} title={label} aria-current={view === v ? 'page' : undefined}
      className={cn('flex size-10 items-center justify-center rounded-xl transition-colors', view === v ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground', extra)}>
      <Icon className="size-5" />
    </button>
  );

  return (
    <div className="flex h-full">
      <nav className="flex w-14 shrink-0 flex-col items-center gap-2 border-r border-border bg-card/60 py-3" aria-label="Main">
        <div className="flex size-8 items-center justify-center text-foreground" aria-hidden="true"><Sparkles className="size-4" /></div>
        <div aria-hidden="true" className="w-8 border-t border-border" />
        {navButton('inbox', 'Inbox', Inbox)}
        {navButton('settings', 'Settings', SettingsIcon, 'mt-auto')}
      </nav>
      {view === 'settings' ? <main className="min-w-0 flex-1 overflow-y-auto"><SettingsView /></main> : <>
      <aside className="flex w-[400px] shrink-0 flex-col border-r border-border bg-card/40">
        <div className="flex items-center gap-2 px-4 pt-4">
          <span className="text-base font-semibold tracking-tight">Inbox</span>
        </div>
        <div className="px-3 pt-3">
          {showStart ? (
            <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void startReview(); }}>
              <input autoFocus value={prText} onChange={(e) => setPrText(e.target.value)} placeholder="Pull request URL or owner/repo#123" className="h-9 rounded-lg border border-border bg-muted/50 px-3 text-sm focus-visible:outline-2 focus-visible:outline-primary" />
              <div className="flex gap-2">
                <Button type="submit" variant="primary" size="sm" disabled={starting || !prText.trim()}>{starting ? 'Starting…' : 'Start review'}</Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => { setShowStart(false); setStartMsg(undefined); }}>Cancel</Button>
                <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={() => { setShowStart(false); setView('settings'); }}>Set up repositories</Button>
              </div>
            </form>
          ) : (
            <Button variant="outline" size="sm" onClick={() => setShowStart(true)}><GitPullRequest className="size-4" /> Review a pull request</Button>
          )}
          {startMsg && <p role={startMsg.ok ? 'status' : 'alert'} className={cn('mt-2 text-xs', startMsg.ok ? 'text-muted-foreground' : 'text-bad')}>{startMsg.text}</p>}
        </div>
        <nav className="flex gap-1.5 px-3 py-3" aria-label="Filter">
          {FILTERS.map((f) => (
            <button key={f} onClick={() => setFilter(f)} className={cn('rounded-full border px-3 py-1 text-xs font-medium transition-colors', filter === f ? 'border-primary/40 bg-primary/15 text-primary' : 'border-border text-muted-foreground hover:bg-accent')}>
              {f === 'all' ? 'All' : ATTENTION[f].label} <span className="tabular-nums opacity-70">{count(f)}</span>
            </button>
          ))}
        </nav>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error ? <p className="p-4 text-sm text-bad">Could not load work: {error}</p>
            : !rows ? <p className="p-4 text-sm text-muted-foreground">Loading…</p>
            : rows.length === 0 ? (
              <div className="flex flex-col items-start gap-3 p-4 text-sm text-muted-foreground">
                <p>Nothing here yet. Work items appear as you start tickets and runs.</p>
                <Button variant="primary" size="sm" onClick={() => void load(api.loadSampleData())}>Load sample data</Button>
              </div>
            ) : visible.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Nothing matches this filter.</p>
            : <InboxList rows={visible} selectedId={current?.id} onSelect={setSelected} />}
        </div>
        {rows && rows.length > 0 && rows.every((r) => r.ticketKey?.startsWith('DEMO-')) && (
          <div className="border-t border-border p-3">
            <Button variant="ghost" size="sm" onClick={() => void load(api.resetSampleData())}>Reset sample data</Button>
          </div>
        )}
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        {current ? <Detail row={current} /> : <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Select a work item</div>}
      </main>
      </>}
    </div>
  );
}
