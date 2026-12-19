import { useCallback, useEffect, useMemo, useState } from 'react';
import { GitPullRequest, Inbox, ListOrdered, Settings as SettingsIcon, Sparkles } from 'lucide-react';
import type { Attention, InboxRow } from '@jidoka/core/inbox';
import { api } from '@/lib/api';
import { ATTENTION } from '@/lib/attention';
import { cn } from '@/lib/utils';
import { getPref, repoOf, setPref } from '@/lib/prefs';
import { Button } from '@/components/ui/button';
import { Detail } from '@/components/detail';
import { AddPanel } from '@/components/add-panel';
import { BacklogView } from '@/components/backlog-view';
import { InboxList } from '@/components/inbox-list';
import { SettingsView } from '@/components/settings-view';

type View = 'inbox' | 'backlog' | 'settings';
type Filter = 'all' | Attention;
const NO_ROWS: InboxRow[] = [];
const FILTERS: Filter[] = ['all', 'needs_decision', 'running', 'failed'];

export function App() {
  /** Every work item. The inbox shows the ones that are not hidden; the backlog needs to know about all of them. */
  const [items, setItems] = useState<InboxRow[] | undefined>();
  const rows = useMemo(() => items?.filter((r) => !r.hidden), [items]);
  const [error, setError] = useState<string>();
  const [filter, setFilter] = useState<Filter>('all');
  const [selected, setSelected] = useState<string>();
  const [view, setView] = useState<View>('inbox');
  /** Once visited, the backlog stays loaded behind the other pages, so coming back to it keeps your place. */
  const [backlogSeen, setBacklogSeen] = useState(false);
  const [showAdd, setShowAdd] = useState(false);
  const [addMsg, setAddMsg] = useState<string>();
  const [repoFilter, setRepoFilter] = useState<string>(getPref('repoFilter') ?? 'all');

  const load = useCallback((p: Promise<InboxRow[]>) => p.then(setItems).catch((e: unknown) => setError(e instanceof Error ? e.message : String(e))), []);
  const [stale, setStale] = useState<string>();
  useEffect(() => {
    const read = () => { void load(api.inbox()); void api.watchError().then(setStale); };
    read();
    return api.onChange(read);
  }, [load]);
  const empty = rows?.length === 0;
  const [hasRepos, setHasRepos] = useState<boolean>();
  // Read again each time the empty inbox is shown: the repositories may just have been set up.
  useEffect(() => {
    if (empty && view === 'inbox') void api.getSettings().then(({ settings }) => setHasRepos(Object.keys(settings.repos).length > 0));
  }, [empty, view]);
  useEffect(() => api.onOpenItem((id) => { setShowAdd(false); openItem(id); }), []);

  const [removed, setRemoved] = useState<{ id: string; title: string }>();
  const openAdd = () => { setShowAdd(true); setAddMsg(undefined); };
  const added = (r: { workItemId?: string; notes: string[] }) => {
    setShowAdd(false); setFilter('all'); setRepoFilter('all'); // so the item just added is not hidden by a filter
    if (r.workItemId) setSelected(r.workItemId);
    setAddMsg(r.notes.length ? r.notes.join(' ') : undefined);
    void load(api.inbox());
  };
  const openItem = (id: string) => { setView('inbox'); setFilter('all'); setRepoFilter('all'); setSelected(id); };
  const reload = useCallback(() => load(api.inbox()), [load]);
  const changeRepo = (v: string) => { setRepoFilter(v); setPref('repoFilter', v); };

  const repoList = useMemo(() => [...new Set((rows ?? []).map((r) => repoOf(r.ticketKey)).filter((x): x is string => !!x))].sort(), [rows]);
  // A remembered repository that no longer has any work must not hide everything.
  const activeRepo = repoFilter === 'all' || repoList.includes(repoFilter) ? repoFilter : 'all';
  const scoped = useMemo(() => (rows ?? []).filter((r) => activeRepo === 'all' || repoOf(r.ticketKey) === activeRepo), [rows, activeRepo]);

  const visible = useMemo(() => scoped.filter((r) => filter === 'all' || r.attention === filter), [scoped, filter]);
  const count = (f: Filter) => (f === 'all' ? scoped.length : scoped.filter((r) => r.attention === f).length);
  const current = (rows ?? []).find((r) => r.id === selected && scoped.includes(r)) ?? visible[0];

  const navButton = (v: View, label: string, Icon: typeof Inbox, extra = '') => (
    <button onClick={() => { setView(v); if (v === 'backlog') setBacklogSeen(true); }} aria-label={label} title={label} aria-current={view === v ? 'page' : undefined}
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
        {navButton('backlog', 'Backlog', ListOrdered)}
        {navButton('settings', 'Settings', SettingsIcon, 'mt-auto')}
      </nav>
      {backlogSeen && <main hidden={view !== 'backlog'} className="min-w-0 flex-1 overflow-y-auto"><BacklogView active={view === 'backlog'} inbox={items ?? NO_ROWS} reload={reload} onOpenSettings={() => setView('settings')} /></main>}
      {view === 'settings' ? <main className="min-w-0 flex-1 overflow-y-auto"><SettingsView /></main> : view === 'inbox' && <>
      <aside className="flex w-[400px] shrink-0 flex-col border-r border-border bg-card/40">
        <div className="flex items-center gap-2 px-4 pt-4">
          <span className="text-base font-semibold tracking-tight">Inbox</span>
        </div>
        <div className="px-3 pt-3">
          <Button variant="outline" size="sm" onClick={openAdd}><GitPullRequest className="size-4" /> Add an issue or pull request</Button>
          {removed && items?.some((r) => r.id === removed.id && r.hidden) && (
            <p role="status" className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
              <span className="min-w-0 flex-1 truncate" title={removed.title}>Removed “{removed.title}”</span>
              <button className="shrink-0 font-medium text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary" onClick={() => void api.setInInbox(removed.id, true).then(() => openItem(removed.id))}>Undo</button>
            </p>
          )}
          {addMsg && <p role="status" className="mt-2 text-xs text-muted-foreground">{addMsg}</p>}
          {repoList.length > 1 && (
            <select aria-label="Repository or project" value={activeRepo} onChange={(e) => changeRepo(e.target.value)} className="mt-2 h-8 w-full rounded-lg border border-border bg-muted/50 px-2 text-xs focus-visible:outline-2 focus-visible:outline-primary">
              <option value="all">{repoList.every((r) => r.includes('/')) ? 'All repositories' : 'All repositories and projects'}</option>
              {repoList.map((r) => <option key={r} value={r}>{r}</option>)}
            </select>
          )}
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
            : empty ? hasRepos !== undefined && (
              <div className="flex flex-col items-start gap-3 p-4 text-sm text-muted-foreground">
                {hasRepos ? <>
                  <p>Nothing here yet. Add a ticket to build or a pull request to review.</p>
                  <Button variant="primary" size="sm" onClick={openAdd}>Add work</Button>
                </> : <>
                  <p>Nothing here yet. Start by choosing the repositories you work on.</p>
                  <Button variant="primary" size="sm" onClick={() => setView('settings')}>Set up repositories</Button>
                </>}
              </div>
            ) : visible.length === 0 ? <p className="p-4 text-sm text-muted-foreground">Nothing matches this filter.</p>
            : <InboxList rows={visible} selectedId={current?.id} onSelect={setSelected} />}
        </div>
        {stale && <p role="status" className="border-t border-border p-3 text-xs text-muted-foreground">Some pull requests could not be read from GitHub, so what is shown about them may be out of date. <span className="break-words">{stale}</span></p>}
      </aside>
      <main className="min-w-0 flex-1 overflow-y-auto">
        {current ? <Detail row={current} onRemoved={() => setRemoved({ id: current.id, title: current.title })} /> : !empty && <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Select a work item</div>}
      </main>
      </>}
      {showAdd && <AddPanel onClose={() => setShowAdd(false)} onDone={added} onOpenItem={(id) => { setShowAdd(false); openItem(id); }} onOpenSettings={() => { setShowAdd(false); setView('settings'); }} />}
    </div>
  );
}
