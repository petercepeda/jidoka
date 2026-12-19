import { useState } from 'react';
import type { AskView, AuditView } from '../../shared/api';

/** One check the ticket failed: what to add, and the practice behind it for whoever asks (G4). */
function Ask({ ask }: { ask: AskView }) {
  const [why, setWhy] = useState(false);
  return (
    <li>
      <span className="text-foreground">{ask.title}.</span> {ask.asks}{ask.detail ? ` (${ask.detail})` : ''}{' '}
      <button aria-expanded={why} aria-label={`Why: ${ask.title}`} onClick={() => setWhy(!why)} className="rounded text-xs text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary">Why?</button>
      {why && <span className="block text-xs">{ask.why}</span>}
    </li>
  );
}

const list = 'mt-1 flex list-disc flex-col gap-1 pl-5 text-sm text-muted-foreground';

/** What a ticket still needs before a run could build it, the files it names, and what would only tidy it. */
export function Asks({ audit }: { audit: AuditView }) {
  const { asks, gaps, files, filesUnchecked, readiness, hygiene } = audit;
  return (
    <div className="flex flex-col gap-3">
      {asks.length > 0 ? (
        <div>
          <p className="text-sm font-medium">{readiness.grade === 'ready' ? 'Could still be clearer' : 'To make this ready'}</p>
          <ul className={list}>{asks.map((k) => <Ask key={k.title} ask={k} />)}</ul>
        </div>
      ) : readiness.grade && <p className="text-sm text-muted-foreground">Nothing missing that the checks can see.</p>}
      {files && (
        <div>
          <p className="text-sm font-medium">Files it names</p>
          <ul className="mt-1 flex flex-col gap-0.5 text-sm text-muted-foreground">
            {files.map((f) => (
              <li key={f.path} className="break-words">
                <span className="break-all font-mono text-xs text-foreground">{f.path}</span>{' '}
                <span className={f.state === 'missing' || f.state === 'elsewhere' ? 'text-bad' : undefined}>
                  {f.state === 'missing' ? 'not found' : f.state === 'new' ? 'new, this ticket creates it' : f.state === 'elsewhere' ? `only in ${f.repo}` : `found in ${f.repo}`}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {filesUnchecked && <p className="text-sm text-muted-foreground">The files it names were not looked up, because {filesUnchecked}.</p>}
      {hygiene.score !== undefined && (gaps.length === 0 ? <p className="text-xs text-muted-foreground">Tidiness {hygiene.score}</p> : (
        <details className="text-sm">
          <summary className="cursor-pointer text-xs text-muted-foreground">Tidiness {hygiene.score}: {gaps.length} {gaps.length === 1 ? 'gap' : 'gaps'}, none of which stops a build</summary>
          <ul className={list}>{gaps.map((k) => <Ask key={k.title} ask={k} />)}</ul>
        </details>
      ))}
    </div>
  );
}
