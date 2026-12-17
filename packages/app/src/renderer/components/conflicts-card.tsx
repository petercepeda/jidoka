import { useEffect, useState } from 'react';
import { GitMerge } from 'lucide-react';
import type { How } from '@jidoka/core/resolution';
import { api } from '@/lib/api';
import { ago } from '@/lib/utils';
import type { WorkItemView } from '../../shared/api';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const HOW: Record<How, string> = { kept_both: 'Kept both', took_main: 'Took the base', took_branch: 'Took this branch', rewrote: 'Rewrote' };

/**
 * Shown when GitHub says the pull request no longer merges, and afterwards as the record of how each file was decided.
 * The status is read from GitHub each time, so it follows the branch.
 */
export function ConflictsCard({ view, refresh, onConflicting }: { view: WorkItemView; refresh: () => void; onConflicting: (b: boolean) => void }) {
  const [status, setStatus] = useState<{ mergeable: 'mergeable' | 'conflicting' | 'unknown'; state: 'open' | 'closed' | 'merged'; baseBranch: string }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const version = `${view.row.runCount}:${view.row.updatedAt}:${view.row.prVersion ?? ''}`;
  const [tick, setTick] = useState(0);
  const hasPr = !!view.prUrl;
  useEffect(() => {
    if (!hasPr) return;
    let stale = false;
    void api.prStatus(view.row.id).then((r) => { if (!stale && r.ok) setStatus(r); });
    return () => { stale = true; };
  }, [view.row.id, hasPr, version, tick]);

  const conflicting = status?.state === 'open' && status.mergeable === 'conflicting';
  const res = view.resolution;
  const settlingNow = conflicting && !!res && Date.now() - new Date(res.at).getTime() < 5 * 60_000;
  useEffect(() => { onConflicting(conflicting && !settlingNow); }, [conflicting, settlingNow, onConflicting]);
  // Right after a push GitHub keeps saying "conflicting" for a while. Within five minutes of a resolution, ask again every few seconds instead of showing a stale warning.
  useEffect(() => {
    if (!settlingNow) return;
    const t = setTimeout(() => setTick((n) => n + 1), 5000);
    return () => clearTimeout(t);
  }, [settlingNow, tick]);
  if (!conflicting && !res && !view.resolveNote) return null;

  const resolve = async () => {
    setBusy(true); setError(undefined);
    try { const r = await api.resolveConflicts(view.row.id); if (!r.ok) setError(r.error); refresh(); } finally { setBusy(false); }
  };
  const base = status?.baseBranch ?? 'the base branch';
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><GitMerge className="size-4" /> Conflicts</CardTitle>
        {settlingNow ? <Badge className="ml-auto" tone="live">Checking with GitHub…</Badge> : conflicting ? <Badge className="ml-auto" tone="bad">Conflicts with {base}</Badge> : res && <Badge className="ml-auto" tone="ok">Resolved {ago(res.at)}</Badge>}
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        {conflicting && !settlingNow && (
          <>
            <p className="text-sm text-muted-foreground">GitHub says this pull request no longer merges into {base}. Jidoka can merge the latest {base} into the branch, resolve what conflicts, run the checks and push one merge commit to this branch. It never rebases or force-pushes, and never touches {base}.</p>
            <div><Button variant="primary" size="sm" disabled={busy || !!view.active} onClick={() => void resolve()}><GitMerge className="size-4" /> {busy ? 'Starting…' : 'Resolve conflicts'}</Button></div>
          </>
        )}
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        {view.resolveNote && !view.active && <p className="text-sm text-muted-foreground">{view.resolveNote}</p>}
        {res && (
          <div className="flex flex-col gap-2">
            {res.result.clean ? <p className="text-sm">Git merged {base} in without conflicts, and the merge was pushed.</p> : (
              <ul className="flex flex-col gap-1.5">
                {res.result.files.map((f) => (
                  <li key={f.path} className="rounded-lg border border-border p-2.5 text-sm">
                    <div className="flex items-center gap-2"><code className="truncate text-xs">{f.path}</code><Badge className="ml-auto" tone={f.how === 'rewrote' ? 'warn' : 'neutral'}>{HOW[f.how]}</Badge></div>
                    {f.note && <p className="mt-1 text-muted-foreground">{f.note}</p>}
                  </li>
                ))}
              </ul>
            )}
            {res.result.unsure.length > 0 && (
              <div className="rounded-lg border border-warn/40 p-2.5 text-sm">
                <p className="font-medium">Look at these</p>
                <ul className="mt-1 list-disc pl-5 text-muted-foreground">{res.result.unsure.map((u) => <li key={u}>{u}</li>)}</ul>
              </div>
            )}
            <p className="text-xs text-muted-foreground">Checks: {res.result.checks}</p>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
