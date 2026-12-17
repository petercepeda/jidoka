import { useMemo, useState } from 'react';
import { ExternalLink, GitPullRequest } from 'lucide-react';
import { commentLabel, explanationSentences, labelCap, toPendingReview, type Label, type ReviewDraftContent, type ReviewDraftView, type SendReviewResult } from '@jidoka/core/review';
import { cn } from '@/lib/utils';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';
import { PrOverview } from './pr-overview';

const LABEL_TONE: Record<Label, 'bad' | 'warn' | 'primary' | 'neutral' | 'ok'> = { Blocker: 'bad', Issue: 'warn', Question: 'primary', Suggestion: 'neutral', Nit: 'neutral', Praise: 'ok' };
const area = 'w-full resize-y rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm leading-relaxed focus-visible:outline-2 focus-visible:outline-primary';

export function ReviewPanel({ view, onSend, onDiscard }: { view: ReviewDraftView; onSend: (c: ReviewDraftContent, replace?: boolean) => Promise<SendReviewResult>; onDiscard: () => void }) {
  const [content, setContent] = useState<ReviewDraftContent | undefined>(view.content);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SendReviewResult>();
  const sent = view.status === 'pending_on_host' || result?.ok === true;
  const preview = useMemo(() => (content ? toPendingReview(content) : undefined), [content]);

  if (!content || !preview) return <Card><CardBody className="text-sm text-bad">This draft could not be read.</CardBody></Card>;
  const set = (patch: Partial<ReviewDraftContent>) => setContent({ ...content, ...patch });
  const setComment = (i: number, patch: Partial<ReviewDraftContent['comments'][number]>) =>
    set({ comments: content.comments.map((c, j) => (j === i ? { ...c, ...patch, ...(patch.body !== undefined ? { label: commentLabel(patch.body) } : {}) } : c)) });

  const send = async (replace?: boolean) => { setBusy(true); try { setResult(await onSend(content, replace)); } finally { setBusy(false); } };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><GitPullRequest className="size-4" /> Review draft{content.prTitle ? ` · ${content.prTitle}` : ''}</CardTitle>
        {content.prRef && <a href={content.prRef.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-xs text-primary hover:underline">#{content.prRef.number} <ExternalLink className="size-3" /></a>}
      </CardHeader>
      <CardBody className="flex flex-col gap-4">
        <PrOverview content={content} />

        <label className="flex flex-col gap-1.5 text-xs text-muted-foreground">Summary
          <textarea className={area} rows={3} value={content.summary} disabled={sent} onChange={(e) => set({ summary: e.target.value })} />
        </label>

        <ul className="flex flex-col gap-2">
          {content.comments.map((c, i) => {
            const label = c.label;
            const over = label ? explanationSentences(c.body) > labelCap(label) : false;
            return (
              <li key={`${c.path}:${c.line}:${i}`} className={cn('rounded-lg border border-border p-3', !c.included && 'opacity-50')} title={c.offDiff ? 'This line is not part of the pull request, so GitHub would refuse the comment.' : undefined}>
                <div className="mb-2 flex items-center gap-2 text-xs">
                  {label ? <Badge tone={LABEL_TONE[label]}>{label}</Badge> : <Badge tone="warn">No label</Badge>}
                  {c.offDiff && <Badge tone="warn">Not in the diff</Badge>}
                  {over && label && <Badge tone="warn">Longer than {labelCap(label)} sentence{labelCap(label) === 1 ? '' : 's'}</Badge>}
                  <span className="truncate font-mono text-muted-foreground">{c.path}:{c.line}</span>
                  <label className="ml-auto flex items-center gap-1.5 text-muted-foreground"><input type="checkbox" checked={c.included} disabled={sent || !!c.offDiff} onChange={(e) => setComment(i, { included: e.target.checked })} /> Include</label>
                </div>
                <textarea className={area} rows={2} value={c.body} disabled={sent} onChange={(e) => setComment(i, { body: e.target.value })} />
              </li>
            );
          })}
        </ul>

        <div className="flex flex-col gap-2 border-t border-border pt-3">
          <p className="text-xs text-muted-foreground">{preview.comments.length} of {content.comments.length} comments will be sent, with your summary, the counts, the merge risk and a byline saying Jidoka posted it for you. Nothing is submitted: you choose Approve, Comment or Request changes on GitHub.</p>
          {result && !result.ok && !result.existingPending && <p role="alert" className="text-sm text-bad">{result.error}</p>}
          {result && !result.ok && result.existingPending && (
            <div role="alert" className="flex flex-col gap-2 rounded-lg border border-warn/40 p-3 text-sm">
              <p>You already have a pending review on this pull request. Replacing it deletes it on GitHub, including any comments you added there yourself.</p>
              <div><Button size="sm" variant="primary" onClick={() => void send(true)} disabled={busy}>{busy ? 'Replacing…' : 'Replace my pending review'}</Button></div>
            </div>
          )}
          {sent ? (
            <p className="text-sm text-ok">Pending review created. Open the pull request on GitHub to look it over and submit it.</p>
          ) : (
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => void send()} disabled={busy}>{busy ? 'Creating…' : 'Create pending review on GitHub'}</Button>
              <Button variant="ghost" onClick={onDiscard} disabled={busy}>Discard draft</Button>
            </div>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
