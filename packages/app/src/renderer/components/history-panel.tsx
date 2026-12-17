import { useEffect, useState } from 'react';
import { ChevronRight } from 'lucide-react';
import type { HistoryRow } from '@jidoka/core/history';
import { api } from '@/lib/api';
import { KIND_LABEL, RUN_TONE } from '@/lib/attention';
import { ago, duration, usd } from '@/lib/utils';
import type { RunLogView } from '../../shared/api';
import { ActivityLine } from './active-run';
import { Badge } from './ui/badge';
import { Card } from './ui/card';
import { Link } from './ui/link';

/** One run's log, read when its row is opened and not before. A run that is still working is read again as it goes. */
function RunLog({ run, onOpened }: { run: HistoryRow; onOpened: () => void }) {
  const [log, setLog] = useState<RunLogView>();
  useEffect(() => {
    let alive = true;
    const read = () => api.openRun(run.id)
      .catch((e: unknown): RunLogView => ({ kind: 'unavailable', error: e instanceof Error ? e.message : String(e) }))
      .then((l) => { if (alive) setLog(l); });
    void read().then(() => { if (alive && run.status === 'failed') onOpened(); });
    if (run.status !== 'running') return () => { alive = false; };
    const t = setInterval(() => void read(), 2500);
    return () => { alive = false; clearInterval(t); };
  }, [run.id, run.status, onOpened]);

  return (
    <div className="flex flex-col gap-2 border-t border-border px-4 py-3">
      {run.failure && <p className="whitespace-pre-wrap break-words text-sm text-bad">{run.failure}</p>}
      {!log && <p className="text-sm text-muted-foreground">Reading the log…</p>}
      {log?.kind === 'absent' && <p className="text-sm text-muted-foreground">No log was kept for this run.</p>}
      {log?.kind === 'unavailable' && <p role="alert" className="text-sm text-bad">Could not read the log{log.error ? `: ${log.error}` : '.'}</p>}
      {log?.kind === 'found' && (
        <>
          {log.truncated && <p className="text-xs text-muted-foreground">This log is long, so only the end of it is shown.</p>}
          {log.lines.length === 0 ? <p className="text-sm text-muted-foreground">The log has no steps to show.</p> : (
            <ol tabIndex={0} aria-label="Run log" className="flex max-h-96 flex-col gap-1 overflow-y-auto focus-visible:outline-2 focus-visible:outline-primary">
              {log.lines.map((l, i) => <li key={i}><ActivityLine>{l}</ActivityLine></li>)}
            </ol>
          )}
        </>
      )}
    </div>
  );
}

/** Every run made on this work item, newest first. */
export function HistoryPanel({ runs, onOpened }: { runs: HistoryRow[]; onOpened: () => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setOpen((o) => { const n = new Set(o); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  if (runs.length === 0) return <p className="text-sm text-muted-foreground">No runs yet.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {runs.map((r) => {
        const isOpen = open.has(r.id);
        const facts = [ago(r.startedAt), ...(r.status === 'running' ? [] : [r.durationMs === undefined ? 'length not recorded' : `took ${duration(r.durationMs)}`]), usd(r.costUsd)];
        return (
          <li key={r.id}>
            <Card>
              <div className="flex flex-col gap-1 p-3 lg:flex-row lg:items-center lg:gap-3">
                <button aria-expanded={isOpen} onClick={() => toggle(r.id)} className="flex flex-wrap items-center gap-x-2.5 gap-y-1 rounded-lg lg:flex-1 text-left text-sm focus-visible:outline-2 focus-visible:outline-primary">
                  <ChevronRight className={`size-4 shrink-0 text-muted-foreground transition-transform ${isOpen ? 'rotate-90' : ''}`} />
                  <span className="whitespace-nowrap font-medium">{KIND_LABEL[r.kind] ?? r.kind}</span>
                  <Badge tone={RUN_TONE[r.status]}>{r.status}</Badge>
                  {r.unopenedFailure && <span role="img" aria-label="not opened yet" className="size-2 shrink-0 rounded-full bg-primary" />}
                  <span title={new Date(r.startedAt).toLocaleString()} className="w-full pl-6.5 text-xs tabular-nums lg:ml-auto lg:w-auto lg:pl-0 text-muted-foreground">{facts.join(' · ')}</span>
                </button>
                {r.prUrl ? <span className="shrink-0 pl-6.5 text-xs lg:pl-0"><Link href={r.prUrl}>{r.prUrl.replace(/^https:\/\/github\.com\/(.+)\/pull\/(\d+)$/, '$1#$2')}</Link></span>
                  : r.branch && <span title={r.branch} className="truncate pl-6.5 font-mono lg:max-w-48 lg:pl-0 text-xs text-muted-foreground">{r.branch}</span>}
              </div>
              {isOpen && <RunLog run={r} onOpened={onOpened} />}
            </Card>
          </li>
        );
      })}
    </ul>
  );
}
