import { useEffect, useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { api } from '@/lib/api';
import type { ClonesFound } from '../../shared/api';
import { Button } from './ui/button';

/** Found folders start with ~, while a typed or browsed one may be written out in full. */
const plain = (p: string, home: string) => p.trim().replace(/^~(?=$|[\\/])/, home).replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();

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

  const seq = useRef(0);

  const search = async () => {
    const mine = ++seq.current;
    setBusy(true); setPicked(new Set());
    try { const r = await api.findClones(host); if (mine === seq.current) setFound(r); } finally { if (mine === seq.current) setBusy(false); }
  };
  useEffect(() => { if (auto) setOpen(true); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // The list is always for the host in the field above: typing another one looks again, once the typing stops.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => void search(), found ? 400 : 0);
    return () => clearTimeout(t);
  }, [open, host]); // eslint-disable-line react-hooks/exhaustive-deps

  const sameFolder = (a: string, b: string) => !!a.trim() && plain(a, found?.home ?? '~') === plain(b, found?.home ?? '~');
  const isAdded = (c: { repo: string; path: string }) => added.some((a) => a.repo.trim().toLowerCase() === c.repo.toLowerCase() || sameFolder(a.path, c.path));
  const shown = useMemo(() => (found?.clones ?? []).filter((c) => !filter.trim() || `${c.repo} ${c.path}`.toLowerCase().includes(filter.trim().toLowerCase())).sort((a, b) => a.repo.localeCompare(b.repo) || a.path.localeCompare(b.path)), [found, filter]);
  const choosable = shown.filter((c) => !isAdded(c));
  const toggle = (path: string) => setPicked((s) => { const n = new Set(s); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  const add = () => {
    const chosen = (found?.clones ?? []).filter((c) => picked.has(c.path));
    // Two clones of one repository: the first ticked is the one used.
    onAdd(chosen.filter((c, i) => chosen.findIndex((x) => x.repo === c.repo) === i));
    setPicked(new Set());
  };

  if (!open) return <div><Button size="sm" onClick={() => setOpen(true)}><Search className="size-4" /> Find clones on this computer</Button></div>;
  return (
    <div className="flex flex-col gap-2 rounded-lg border border-border p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-medium">Your clones of {(busy ? host.trim() : found?.host) || 'github.com'} repositories</p>
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>Close</Button>
      </div>
      {busy && <p className="text-sm text-muted-foreground">Looking…</p>}
      {!busy && found?.error && <p className="text-sm text-bad">{found.error}</p>}
      {!busy && found && !found.error && found.clones.length === 0 && (
        <p className="text-sm text-muted-foreground">None found. Add one below with its name and folder, or Browse to it.</p>
      )}
      {!busy && found && found.clones.length > 0 && (
        <input className="h-8 rounded-lg border border-border bg-muted/50 px-3 text-sm" placeholder="Search by name or folder" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Search clones" />
      )}
      {!busy && !!found?.clones.length && !shown.length && <p className="text-sm text-muted-foreground">No clone matches that. Only repositories already cloned to this computer are listed.</p>}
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
