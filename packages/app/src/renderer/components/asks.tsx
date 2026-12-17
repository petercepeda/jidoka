import type { AuditView } from '../../shared/api';

/** What a ticket still needs before a run could build it. */
export function Asks({ audit }: { audit: AuditView }) {
  if (audit.asks.length === 0) return audit.readiness.grade ? <p className="text-sm text-muted-foreground">Nothing missing that the checks can see.</p> : null;
  return (
    <div>
      <p className="text-sm font-medium">{audit.readiness.grade === 'ready' ? 'Could still be clearer' : 'To make this ready'}</p>
      <ul className="mt-1 flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground">
        {audit.asks.map((k) => <li key={k.title}><span className="text-foreground">{k.title}.</span> {k.asks}{k.detail ? ` (${k.detail})` : ''}</li>)}
      </ul>
    </div>
  );
}
