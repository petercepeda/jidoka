import { useEffect, useState, type HTMLAttributes } from 'react';
import { Square } from 'lucide-react';
import { api } from '@/lib/api';
import { KIND_LABEL } from '@/lib/attention';
import type { ActiveRun } from '../../shared/api';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

/** One thing the agent did, as the live card and the run history both show it. */
export function ActivityLine({ children, ...p }: HTMLAttributes<HTMLParagraphElement>) {
  return <p className="truncate text-sm text-muted-foreground" {...p}>{children}</p>;
}

/** What the agent is doing right now. Polls only while a run is live. */
export function Activity({ runId }: { runId: string }) {
  const [line, setLine] = useState<string>();
  useEffect(() => {
    let alive = true;
    const tick = () => void api.runActivity(runId).then((a) => { if (alive) setLine(a.line); });
    tick();
    const t = setInterval(tick, 2500);
    return () => { alive = false; clearInterval(t); };
  }, [runId]);
  return <ActivityLine aria-live="polite">{line ?? 'Starting…'}</ActivityLine>;
}


/** A run that is working on this item now (a review, or comments being addressed), shown above the tabs so it is seen from any of them. */
export function ActiveRunCard({ run, refresh }: { run: ActiveRun; refresh: () => void }) {
  return (
    <Card>
      <CardHeader><CardTitle>{KIND_LABEL[run.kind] ?? 'Run'}</CardTitle><Badge className="ml-auto" tone="live">running</Badge></CardHeader>
      <CardBody className="flex flex-col gap-3">
        <Activity runId={run.runId} />
        <div><Button size="sm" onClick={() => void api.stopRun(run.runId).then(refresh)}><Square className="size-3.5" /> Stop</Button></div>
      </CardBody>
    </Card>
  );
}
