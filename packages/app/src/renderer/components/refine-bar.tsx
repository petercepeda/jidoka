import { useState } from 'react';
import { PenLine } from 'lucide-react';
import { projectOfKey } from '@jidoka/core/ticket-keys';
import { api } from '@/lib/api';
import { getPref, setPref } from '@/lib/prefs';
import type { BacklogRow } from '../../shared/api';
import { Button } from './ui/button';

/** What a ticket is about: its product, else its project. The ticket page remembers the repository under the same name. */
const about = (t: BacklogRow) => t.product ?? projectOfKey(t.key) ?? '';
const prefKey = (name: string) => `buildRepo.${name}`;

/** Refines the ticked tickets. A repository is asked for once per product, and only where there is more than one. */
export function RefineBar({ chosen, hidden, onDone }: { chosen: readonly BacklogRow[]; /** Ticked, but not shown by the search or filter. */ hidden: number; onDone: () => void }) {
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const choices = new Map(chosen.flatMap((t) => (t.repos && t.repos.length > 1 ? [[about(t), t.repos] as const] : [])));
  const repoFor = (name: string, options: readonly string[]) => { const r = picked[name] ?? getPref(prefKey(name)); return r && options.includes(r) ? r : undefined; };
  const undecided = [...choices].some(([name, options]) => !repoFor(name, options));
  const none = chosen.some((t) => t.repos?.length === 0);
  const start = async () => {
    setBusy(true); setError(undefined);
    try {
      for (const [name, options] of choices) setPref(prefKey(name), repoFor(name, options)!);
      await api.refineTickets(chosen.map((t) => {
        const repo = t.repos && (t.repos.length > 1 ? repoFor(about(t), t.repos) : t.repos[0]);
        return { key: t.key, ...(repo ? { repo } : {}) };
      }));
      onDone();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  return (
    <section aria-label="Chosen tickets" className="sticky bottom-4 flex flex-col gap-3 rounded-xl border border-border bg-card p-4 shadow-lg">
      {[...choices].map(([name, options]) => (
        <label key={name} className="flex flex-wrap items-center gap-2 text-sm">
          <span>{name} tickets are about</span>
          <select value={repoFor(name, options) ?? ''} onChange={(e) => setPicked({ ...picked, [name]: e.target.value })} className="h-8 max-w-64 rounded-lg border border-border bg-muted/50 px-2 text-sm focus-visible:outline-2 focus-visible:outline-primary">
            <option value="" disabled>Choose a repository</option>
            {options.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
      ))}
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-60 flex-1 text-xs text-muted-foreground">
          {none ? 'Add a repository in Settings first, so there is code to read.' : 'An agent reads the code for each, two at a time, and proposes clearer text. The tickets change only when you confirm each one.'}
          {hidden > 0 && ` ${hidden} of them ${hidden === 1 ? 'is' : 'are'} hidden by your search or filter.`}
        </p>
        <Button variant="ghost" size="sm" onClick={onDone}>Clear</Button>
        <Button variant="primary" size="sm" disabled={busy || undecided || none} onClick={() => void start()}><PenLine className="size-4" /> Refine {chosen.length} ticket{chosen.length === 1 ? '' : 's'}</Button>
      </div>
      {error && <p role="alert" className="text-sm text-bad">{error}</p>}
    </section>
  );
}
