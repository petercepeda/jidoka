import { useEffect, useState } from 'react';
import { ListChecks, Wrench } from 'lucide-react';
import { api } from '@/lib/api';
import type { ChecksView, WorkItemView } from '../../shared/api';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Link } from './ui/link';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const RESULT: Record<string, string> = { timed_out: 'timed out', cancelled: 'cancelled', startup_failure: 'could not start', action_required: 'needs someone to act' };

/**
 * Shown when checks on the pull request fail, and afterwards as the record of what was done about each. The state is
 * read from GitHub each time, so "passing" is always GitHub's word and never the agent's.
 */
export function ChecksCard({ view, refresh, onFailing }: { view: WorkItemView; refresh: () => void; onFailing: (b: boolean) => void }) {
  const [checks, setChecks] = useState<ChecksView>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [tick, setTick] = useState(0);
  const version = `${view.row.runCount}:${view.row.updatedAt}:${view.row.prVersion ?? ''}`;
  useEffect(() => {
    let stale = false;
    void api.prChecks(view.row.id).then((r) => { if (!stale) setChecks(r); });
    return () => { stale = true; };
  }, [view.row.id, version, tick]);

  const now = checks?.ok && checks.open ? checks : undefined;
  const done = view.fixes;
  // For a moment after a push GitHub still answers for the commit before it, or lists no checks at all.
  const settling = !!now && !!done && done.result.commits > 0 && Date.now() - new Date(done.at).getTime() < 60_000 && (now.state === 'failing' || now.total === 0);
  const pending = settling || now?.state === 'pending';
  const failing = now?.state === 'failing' && !settling;
  useEffect(() => { onFailing(failing); }, [failing, onFailing]);
  useEffect(() => {
    const again = () => setTick((n) => n + 1);
    window.addEventListener('focus', again);
    const t = pending ? setTimeout(again, 15_000) : undefined;
    return () => { window.removeEventListener('focus', again); clearTimeout(t); };
  }, [pending, tick]);

  const unread = checks && !checks.ok ? checks.error : undefined;
  if (!failing && !done && !view.fixNote && !unread) return null;

  const fix = async () => {
    setBusy(true); setError(undefined);
    try { const r = await api.fixChecks(view.row.id); if (!r.ok) setError(r.error); refresh(); } finally { setBusy(false); }
  };
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><ListChecks className="size-4" /> Checks</CardTitle>
        {failing ? <Badge className="ml-auto" tone="bad">{now.failing.length} failing</Badge>
          : pending ? <Badge className="ml-auto" tone="live">Running on GitHub…</Badge>
          : now && now.total > 0 && <Badge className="ml-auto" tone="ok">Passing</Badge>}
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        {unread && <p className="text-sm text-muted-foreground">{unread}</p>}
        {failing && (
          <>
            <ul className="flex flex-col gap-1 text-sm">
              {now.failing.map((f, i) => (
                <li key={i} className="flex items-center gap-2">
                  {f.url ? <Link href={f.url}>{f.name}</Link> : <span>{f.name}</span>}
                  {RESULT[f.result] && <span className="text-xs text-muted-foreground">{RESULT[f.result]}</span>}
                </li>
              ))}
            </ul>
            <div><Button variant="primary" size="sm" disabled={busy || !!view.active} onClick={() => void fix()}><Wrench className="size-4" /> {busy ? 'Starting…' : done ? 'Try again' : now.failing.length === 1 ? 'Fix this check' : 'Fix these checks'}</Button></div>
            <p className="text-xs text-muted-foreground">Reads why each one failed, fixes the cause and pushes to this branch. It is told never to weaken a check to make it pass, and any test or settings file it changes is listed here for you.</p>
          </>
        )}
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        {view.fixNote && !view.active && <p className="text-sm text-muted-foreground">{view.fixNote}</p>}
        {done && !view.active && (
          <div className="flex flex-col gap-2">
            <p className="text-sm font-medium">{done.result.commits ? `Last fix: ${done.result.commits} commit${done.result.commits === 1 ? '' : 's'} pushed` : 'Last fix: nothing was changed'}</p>
            <ul className="flex flex-col gap-1.5">
              {done.result.checks.map((c) => (
                <li key={c.check} className="rounded-lg border border-border p-2.5 text-sm">
                  <div className="flex items-center gap-2"><span className="truncate">{c.check}</span><Badge className="ml-auto" tone={c.changed ? 'neutral' : 'warn'}>{c.changed ? 'Changed code' : 'Left as it is'}</Badge></div>
                  {c.note && <p className="mt-1 text-muted-foreground">{c.note}</p>}
                </li>
              ))}
            </ul>
            {!!done.result.checkFiles?.length && (
              <div className="rounded-lg border border-warn/40 p-2.5 text-sm">
                <p className="font-medium">It also changed tests or settings</p>
                <p className="mt-1 break-words text-muted-foreground">Make sure they still check the same thing: <span className="font-mono text-xs">{done.result.checkFiles.join(', ')}</span></p>
              </div>
            )}
            {done.result.commits > 0 && !done.result.checkFiles && <p className="text-xs text-muted-foreground">The changed files could not be listed, so look at the commits for changed tests.</p>}
            <p className="text-xs text-muted-foreground">Ran before pushing: {done.result.ran}</p>
          </div>
        )}
      </CardBody>
    </Card>
  );
}
