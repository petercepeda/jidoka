import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CircleAlert, GitPullRequest, RefreshCw, Search, X } from 'lucide-react';
import { ticketSources, type TicketSourceChoice } from '@jidoka/core/products';
import { parseJiraKey, parseJiraUrl } from '@jidoka/core/ticket-keys';
import { api } from '@/lib/api';
import { getPref, setPref } from '@/lib/prefs';
import { ago, cn } from '@/lib/utils';
import type { AddResult, Candidate } from '../../shared/api';
import { Badge } from './ui/badge';
import { Button } from './ui/button';

type Kind = 'issue' | 'pr';
const KINDS: { id: Kind; label: string }[] = [{ id: 'issue', label: 'Issues' }, { id: 'pr', label: 'Pull requests' }];
const NUMBER = /^#?(\d+)$/;
/** A pull request or issue link on any GitHub (an Enterprise one too), or owner/repo#number. Which GitHub is allowed is checked when it is added. */
const LINK = /^https:\/\/[^/\s]+\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+|^[\w.-]+\/[\w.-]+#\d+$/;

/** Pick an issue or pull request from a configured repository, or a ticket from a product or the Jira project, type its number, or paste a link. */
export function AddPanel({ onClose, onDone, onOpenItem, onOpenSettings }: {
  onClose: () => void;
  onDone: (r: Extract<AddResult, { ok: true }>) => void;
  onOpenItem: (workItemId: string) => void;
  onOpenSettings: () => void;
}) {
  const [repos, setRepos] = useState<string[]>();
  const [sources, setSources] = useState<TicketSourceChoice[]>([]);
  /** The chosen repository, or the id of the chosen ticket source. */
  const [repo, setRepo] = useState<string>();
  const [jira, setJira] = useState<{ projectKey?: string }>();
  const [tab, setTab] = useState<Kind>((getPref('addKind') as Kind) === 'pr' ? 'pr' : 'issue');
  const source = sources.find((s) => s.id === repo);
  const isProject = !!source;
  const kind: Candidate['kind'] = isProject ? 'ticket' : tab;
  const [items, setItems] = useState<Candidate[]>();
  const [more, setMore] = useState(false);
  const [error, setError] = useState<string>();
  const [loading, setLoading] = useState(false);
  const [query, setQuery] = useState('');
  const [busyKey, setBusyKey] = useState<string>();
  const [actionError, setActionError] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const seq = useRef(0);

  useEffect(() => {
    void api.getSettings().then(({ settings }) => {
      const tickets = ticketSources(settings);
      const list = [...Object.keys(settings.repos).sort(), ...tickets.map((s) => s.id)];
      setRepos(list); setSources(tickets);
      setJira(settings.jira);
      const last = getPref('addRepo');
      setRepo(last && list.includes(last) ? last : list[0]);
    });
  }, []);
  useEffect(() => { input.current?.focus(); }, [repos]);
  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [onClose]);

  const load = useCallback(() => {
    if (!repo) return;
    const mine = ++seq.current;
    setLoading(true); setError(undefined); setItems(undefined);
    void api.listCandidates(repo, kind).then((r) => {
      if (mine !== seq.current) return; // a newer choice replaced this one
      if (r.ok) { setItems(r.items); setMore(!!r.more); } else setError(r.error);
    }).finally(() => { if (mine === seq.current) setLoading(false); });
  }, [repo, kind]);
  useEffect(load, [load]);

  const q = query.trim();
  const n = NUMBER.exec(q) ? Number(NUMBER.exec(q)![1]) : undefined;
  const shown = useMemo(() => {
    if (!items) return [];
    if (!q) return items;
    if (n !== undefined) return items.filter((i) => String(i.number).startsWith(String(n)));
    const t = q.toLowerCase();
    return items.filter((i) => i.title.toLowerCase().includes(t) || !!i.key?.toLowerCase().startsWith(t) || i.labels.some((l) => l.toLowerCase().includes(t)) || (i.author ?? '').toLowerCase().includes(t));
  }, [items, q, n]);
  const exact = n !== undefined ? items?.find((i) => i.number === n) : undefined;

  // "utf-8" looks like a ticket key too, so in small letters only the configured projects' keys count.
  const typedKey = jira ? parseJiraKey(q) : undefined;
  const isLink = LINK.test(q) || !!parseJiraUrl(q) || (!!typedKey && (typedKey === q || sources.some((s) => typedKey.startsWith(`${s.project}-`))));
  const listed = items?.find((i) => i.key !== undefined && i.key === typedKey);

  const run = async (key: string, fn: () => Promise<AddResult>) => {
    setBusyKey(key); setActionError(undefined);
    try {
      const r = await fn();
      if (r.ok) onDone(r); else setActionError(r.error);
    } finally { setBusyKey(undefined); }
  };
  const add = (k: Candidate['kind'], num: number) => (k === 'ticket' ? api.addLink(`${source!.project}-${num}`) : api.addItem(repo!, k, num));
  const pick = (c: Candidate) => (c.workItemId ? onOpenItem(c.workItemId) : void run(`${c.kind}${c.number}`, () => add(c.kind, c.number)));
  const submit = () => {
    if (!q) return;
    if (listed) return pick(listed);
    if (isLink) return void run('link', () => api.addLink(q));
    if (exact) return pick(exact);
    if (n !== undefined && repo) return void run(`n${n}`, () => add(kind, n));
    if (shown.length === 1) pick(shown[0]!);
  };

  const noun = { issue: 'issue', pr: 'pull request', ticket: 'ticket' }[kind];
  return (
    <div className="fixed inset-0 z-20 flex items-start justify-center bg-black/60 p-6 pt-[8vh]" role="dialog" aria-modal="true" aria-label="Add an issue or pull request" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="flex max-h-[80vh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-border bg-card shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border px-4 py-3">
          <h2 className="text-base font-semibold">Add to your inbox</h2>
          <Button variant="ghost" size="sm" className="ml-auto" onClick={onClose} aria-label="Close"><X className="size-4" /></Button>
        </div>

        {repos && repos.length === 0 && !jira ? (
          <div className="flex flex-col items-start gap-3 p-4 text-sm text-muted-foreground">
            <p>No repositories are set up yet. Add the repositories you work on, with a local clone of each, and they will show up here.</p>
            <Button variant="primary" size="sm" onClick={onOpenSettings}>Set up repositories</Button>
            <p className="text-xs">You can also paste a link below once one is set up.</p>
          </div>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
              {repos?.length !== 0 && <select aria-label="Repository, product or project" value={repo ?? ''} onChange={(e) => { setRepo(e.target.value); setPref('addRepo', e.target.value); }} className="h-9 max-w-64 rounded-lg border border-border bg-muted/50 px-2 text-sm focus-visible:outline-2 focus-visible:outline-primary">
                {(repos ?? []).map((r) => <option key={r} value={r}>{sources.find((s) => s.id === r)?.label ?? r}</option>)}
              </select>}
              {!!repo && !isProject && <div className="flex rounded-lg border border-border p-0.5" role="tablist" aria-label="What to add">
                {KINDS.map((k) => (
                  <button key={k.id} role="tab" aria-selected={tab === k.id} onClick={() => { setTab(k.id); setPref('addKind', k.id); }} className={cn('rounded-md px-3 py-1 text-xs font-medium transition-colors', tab === k.id ? 'bg-primary/15 text-primary' : 'text-muted-foreground hover:text-foreground')}>{k.label}</button>
                ))}
              </div>}
              {repo && <Button variant="ghost" size="sm" className="ml-auto" onClick={load} disabled={loading} aria-label="Fetch again"><RefreshCw className={cn('size-4', loading && 'animate-spin')} /></Button>}
            </div>
            <div className="px-4 pt-3">
              <label className="relative block">
                <Search className="pointer-events-none absolute left-3 top-2.5 size-4 text-muted-foreground" />
                <input ref={input} value={query} onChange={(e) => { setQuery(e.target.value); setActionError(undefined); }} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit(); } }}
                  placeholder={!repo ? 'Type a Jira key, or paste a link' : 'Search, type a number, or paste a link'} aria-label={`Find a ${noun}`}
                  className="h-9 w-full rounded-lg border border-border bg-muted/50 pl-9 pr-3 text-sm focus-visible:outline-2 focus-visible:outline-primary" />
              </label>
            </div>
          </>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto p-2 pt-3">
          {isLink && !listed && (
            <button onClick={submit} className="mb-1 flex w-full items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-left text-sm hover:bg-primary/15">
              <GitPullRequest className="size-4 text-primary" /> <span className="truncate">Add <span className="font-mono">{q.replace(/^https:\/\/[^/]+\//, '')}</span></span>
              {busyKey === 'link' && <span className="ml-auto text-xs text-muted-foreground">Adding…</span>}
            </button>
          )}
          {n !== undefined && !exact && !loading && repo && (
            <button onClick={submit} className="mb-1 flex w-full items-center gap-2 rounded-lg border border-border px-3 py-2 text-left text-sm hover:bg-accent">
              Add {noun} <span className="font-mono">{source ? `${source.project}-` : `${repo}#`}{n}</span>
              {busyKey === `n${n}` && <span className="ml-auto text-xs text-muted-foreground">Adding…</span>}
            </button>
          )}
          {loading && <p className="p-3 text-sm text-muted-foreground">Fetching open {noun}s…</p>}
          {error && <p role="alert" className="flex items-start gap-2 p-3 text-sm text-bad"><CircleAlert className="mt-0.5 size-4 shrink-0" /> {error}</p>}
          {items && shown.length === 0 && !isLink && !(n !== undefined && !exact) && <p className="p-3 text-sm text-muted-foreground">{items.length === 0 ? `No open ${noun}s in ${source?.label ?? repo}.` : more ? 'Nothing matches in the first 100 open tickets. Type the number of any other.' : 'Nothing matches. Press Enter to try the text as a number or link.'}</p>}
          <ul className="flex flex-col gap-1">
            {shown.map((c) => {
              const key = `${c.kind}${c.number}`;
              return (
                <li key={key}>
                  <button onClick={() => pick(c)} disabled={busyKey !== undefined} className="flex w-full items-center gap-3 rounded-lg border border-transparent px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60">
                    <span className="min-w-12 shrink-0 font-mono text-xs text-muted-foreground">{c.key ?? `#${c.number}`}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{c.title}</span>
                      <span className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                        {c.author && <span>{c.author}</span>}{c.updatedAt && <span>· {ago(c.updatedAt)}</span>}
                        {c.draft && <Badge>Draft</Badge>}
                        {c.status && <Badge>{c.status}</Badge>}
                        {c.labels.slice(0, 3).map((l) => <Badge key={l} className="font-mono">{l}</Badge>)}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">{busyKey === key ? 'Adding…' : c.workItemId ? 'In inbox' : c.kind === 'pr' ? 'Review' : 'Add'}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        {actionError && <p role="alert" className="border-t border-border px-4 py-2 text-sm text-bad">{actionError}</p>}
      </div>
    </div>
  );
}
