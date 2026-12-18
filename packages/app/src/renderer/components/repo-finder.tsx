import { useEffect, useMemo, useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '@/lib/api';
import type { ClonesFound } from '../../shared/api';
import { Button } from './ui/button';

const sameFolder = (a: string, b: string) => a.replace(/[\\/]+$/, '').toLowerCase() === b.replace(/[\\/]+$/, '').toLowerCase();

/**
 * The clones of the person's GitHub repositories found under their home folder, to add with a tick each instead of typing
 * a name and a folder. Choosing is the only step: the rows it adds are then saved like any other.
 */
export function RepoFinder({ host, added, auto, onAdd }: { host: string; added: { repo: string; path: string }[]; auto: boolean; onAdd: (clones: { repo: string; path: string }[]) => void }) {
  const [found, setFound] = useState<ClonesFound>();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');

  const search = async () => {
    setBusy(true); setOpen(true); setPicked(new Set());
    try { setFound(await api.findClones(host)); } finally { setBusy(false); }
  };
  useEffect(() => { if (auto) void search(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const isAdded = (c: { repo: string; path: string }) => added.some((a) => a.repo === c.repo || sameFolder(a.path, c.path));
  const shown = useMemo(() => (found?.clones ?? []).filter((c) => !filter.trim() || `${c.repo} ${c.path}`.toLowerCase().includes(filter.trim().toLowerCase())), [found, filter]);
  const choosable = shown.filter((c) => !isAdded(c));
  const toggle = (path: string) => setPicked((s) => { const n = new Set(s); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  const add = () => {
    const chosen = (found?.clones ?? []).filter((c) => picked.has(c.path));
    // Two clones of one repository: the first ticked is the one used.
    onAdd(chosen.filter((c, i) => chosen.findIndex((x) => x.repo === c.repo) === i));
    setPicked(new Set());
  };

  if (!open) return <div><Button size="sm" onClick={() => void search()}><Search className="size-4" /> Find clones on this computer</Button></div>;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Clones of {found?.host ?? host ?? 'github.com'} repositories in your home folder</p>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
      {busy && <p className="text-sm text-muted-foreground">Looking…</p>}
      {!busy && found?.error && <p className="text-sm text-bad">{found.error}</p>}
      {!busy && found && !found.error && found.clones.length === 0 && (
        <p className="text-sm text-muted-foreground">None found. Add one below with its name and folder, or Browse to it.</p>
      )}
      {!busy && found && found.clones.length > 8 && (
        <input className="h-8 rounded-lg border border-border bg-muted/50 px-3 text-sm" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter clones" />
      )}
      {!busy && shown.length > 0 && (
        <div className="flex max-h-72 flex-col gap-1 overflow-y-auto">
          {shown.map((c) => {
            const done = isAdded(c), here = added.some((a) => sameFolder(a.path, c.path));
            return (
              <label key={c.path} className={`flex items-start gap-3 rounded-md px-2 py-1.5 text-sm ${done ? 'opacity-60' : 'cursor-pointer hover:bg-accent'}`}>
                <input type="checkbox" className="mt-0.5" disabled={done} checked={done || picked.has(c.path)} onChange={() => toggle(c.path)} />
                <span className="flex min-w-0 flex-col">
                  <span className="font-mono">{c.repo}{done && <span className="ml-2 font-sans text-xs text-muted-foreground">{here ? 'added' : 'another clone is added'}</span>}</span>
                  <span className="break-all text-xs text-muted-foreground">{c.path}</span>
                </span>
              </label>
            );
          })}
        </div>
      )}
      {!busy && found && !found.complete && <p className="text-xs text-muted-foreground">Your home folder is large, so not every folder was looked at. Add a missing one below.</p>}
      {!busy && choosable.length > 0 && (
        <div><Button size="sm" variant="primary" disabled={picked.size === 0} onClick={add}>{picked.size ? `Add ${picked.size}` : 'Tick the ones to add'}</Button></div>
      )}
    </div>
  );
}
