import { Eye } from 'lucide-react';
import type { ReviewDraftContent } from '@jidoka/core/review';
import { Badge } from './ui/badge';

const GRADE_TONE = { low: 'ok', medium: 'warn', high: 'bad' } as const;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
const Mini = ({ title, items }: { title: string; items: string[] }) => items.length === 0 ? null : (
  <div className="min-w-0 flex-1">
    <h4 className="text-xs font-medium text-muted-foreground">{title}</h4>
    <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm">{items.map((i) => <li key={i}>{i}</li>)}</ul>
  </div>
);

/** A short, plain overview of the pull request for the reviewer: what changed, the main parts, and the merge risk. */
export function PrOverview({ content }: { content: ReviewDraftContent }) {
  const { overview, risk } = content;
  const commentsIn = (files: string[]) => content.comments.filter((c) => files.includes(c.path)).length;
  return (
    <section className="rounded-lg border border-border bg-muted/40 p-4" aria-label="Overview">
      <div className="mb-3 flex items-center gap-1.5 text-xs text-muted-foreground"><Eye className="size-3.5" /> Overview. Only you see this; it is never sent.</div>

      {overview ? (
        <div className="flex flex-col gap-4">
          <p className="text-sm leading-relaxed">{overview.whatChanged}</p>
          <div>
            <h4 className="mb-2 text-xs font-medium text-muted-foreground">Main parts</h4>
            <ol className="flex flex-col gap-2">
              {overview.parts.map((p, i) => {
                const n = commentsIn(p.files);
                return (
                  <li key={p.title} className="rounded-lg border border-border bg-card p-3">
                    <div className="flex items-center gap-2">
                      <span className="flex size-5 items-center justify-center rounded-full bg-accent text-[11px] tabular-nums text-muted-foreground">{i + 1}</span>
                      <span className="text-sm font-medium">{p.title}</span>
                      {p.lookFirst && <Badge tone="primary">Look here first</Badge>}
                      {n > 0 && <span className="ml-auto text-xs text-muted-foreground">{plural(n, 'comment')}</span>}
                    </div>
                    <p className="mt-1.5 text-sm text-muted-foreground">{p.summary}</p>
                    {p.files.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{p.files.map((f) => <code key={f} className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{f}</code>)}</div>}
                  </li>
                );
              })}
            </ol>
          </div>
        </div>
      ) : (
        <p className="whitespace-pre-wrap text-sm leading-relaxed">{content.briefing}</p>
      )}

      {risk && (
        <div className="mt-4 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-xs font-medium text-muted-foreground">Merge risk</h4>
            <Badge tone={GRADE_TONE[risk.grade]}>{risk.grade}</Badge>
            <span className="text-xs text-muted-foreground">likelihood {risk.likelihood}, impact {risk.impact}</span>
            {risk.facts && <span className="ml-auto text-xs text-muted-foreground">{plural(risk.facts.filesChanged, 'file')} · {plural(risk.facts.linesChanged, 'line')} · {plural(risk.facts.testFilesChanged, 'test file')}</span>}
          </div>
          <ul className="mt-2 list-disc space-y-0.5 pl-4 text-sm">{risk.reasons.length ? risk.reasons.map((r) => <li key={r}>{r}</li>) : <li>Nothing stood out.</li>}</ul>
          <p className="mt-2 text-xs text-muted-foreground">Sensitive-path list: {risk.listSource}. This says where to look first; it does not approve or block anything.</p>
        </div>
      )}

      {overview && (overview.unsure.length > 0 || overview.checkByHand.length > 0) && (
        <div className="mt-4 flex flex-col gap-4 border-t border-border pt-3 sm:flex-row">
          <Mini title="Not sure about" items={overview.unsure} />
          <Mini title="Check by hand" items={overview.checkByHand} />
        </div>
      )}
    </section>
  );
}
