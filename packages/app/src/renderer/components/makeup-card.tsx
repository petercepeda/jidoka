import { useEffect, useState } from 'react';
import type { Composition } from '@jidoka/core/composition';
import { api } from '@/lib/api';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const KIND = {
  code: { label: 'Code', fill: 'bg-primary' },
  tests: { label: 'Tests', fill: 'bg-ok' },
  config: { label: 'Config', fill: 'bg-warn' },
  docs: { label: 'Docs', fill: 'bg-muted-foreground/60' },
} as const;

/**
 * What the pull request is made of, read from GitHub each time it is shown, so it follows new commits.
 * `active` is true while the tab is in view; becoming active again reads it again.
 */
export function MakeupCard({ workItemId, active, version }: { workItemId: string; active: boolean; version: string }) {
  const [m, setM] = useState<Composition>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    if (!active) return;
    let stale = false;
    void api.prMakeup(workItemId).then((r) => { if (stale) return; if (r.ok) { setM(r.makeup); setError(undefined); } else setError(r.error); });
    return () => { stale = true; };
  }, [workItemId, active, version]);

  if (error && !m) return <p className="text-xs text-muted-foreground">Makeup not shown: {error}</p>;
  if (!m || m.slices.length === 0) return null;
  return (
    <Card>
      <CardHeader><CardTitle>Makeup of this pull request</CardTitle><span className="ml-auto text-xs tabular-nums text-muted-foreground">{m.totalLines} lines</span></CardHeader>
      <CardBody className="flex flex-col gap-3">
        <div role="img" aria-label={m.slices.map((s) => `${KIND[s.kind].label} ${s.percent}%`).join(', ')} className="flex h-2.5 overflow-hidden rounded-full bg-muted">
          {m.slices.map((s) => <div key={s.kind} className={KIND[s.kind].fill} style={{ width: `${s.percent}%` }} />)}
        </div>
        <ul className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-4">
          {m.slices.map((s) => (
            <li key={s.kind} className="flex items-center gap-2">
              <span className={`size-2.5 rounded-sm ${KIND[s.kind].fill}`} />
              <span>{KIND[s.kind].label}</span>
              <span className="ml-auto tabular-nums text-muted-foreground">{s.lines > 0 && s.percent === 0 ? '<1' : s.percent}%</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted-foreground">
          {m.slices.map((s) => `${s.files} ${KIND[s.kind].label.toLowerCase()} file${s.files === 1 ? '' : 's'} (${s.lines} lines)`).join(' · ')}
          {m.lockfileLines > 0 ? `. Lockfile changes (${m.lockfileLines} lines) are not counted.` : ''}
        </p>
      </CardBody>
    </Card>
  );
}
