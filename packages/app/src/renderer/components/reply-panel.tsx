import { useState } from 'react';
import { MessageSquareReply } from 'lucide-react';
import type { ReplyDraftContent, ReplyDraftView, SendRepliesResult } from '@jidoka/core/replies';
import { cn } from '@/lib/utils';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const area = 'w-full resize-y rounded-lg border border-border bg-muted/50 px-3 py-2 text-sm leading-relaxed focus-visible:outline-2 focus-visible:outline-primary';

/** One reply per thread the run worked on. The code is already pushed, and the replies are posted as soon as the run finishes. This card is the record, and the way to send them again if posting failed. */
export function ReplyPanel({ view, onSend, onDiscard }: { view: ReplyDraftView; onSend: (c: ReplyDraftContent) => Promise<SendRepliesResult>; onDiscard: () => void }) {
  const [content, setContent] = useState<ReplyDraftContent | undefined>(view.content);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<SendRepliesResult>();
  const sent = view.status === 'submitted' || view.status === 'pending_on_host' || result?.ok === true;
  const legacyPending = view.status === 'pending_on_host';
  if (!content) return <Card><CardBody className="text-sm text-bad">This draft could not be read.</CardBody></Card>;
  const set = (i: number, patch: Partial<ReplyDraftContent['replies'][number]>) => setContent({ ...content, replies: content.replies.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  const count = content.replies.filter((r) => r.included && r.body.trim() && !r.sent).length;
  const send = async () => { setBusy(true); try { setResult(await onSend(content)); } finally { setBusy(false); } };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2"><MessageSquareReply className="size-4" /> Replies{content.prTitle ? ` · ${content.prTitle}` : ''}</CardTitle>
        <span className="ml-auto text-xs text-muted-foreground">{content.pushed > 0 ? `${content.pushed} commit${content.pushed === 1 ? '' : 's'} pushed to ${content.branch}` : 'No code changed'}</span>
      </CardHeader>
      <CardBody className="flex flex-col gap-3">
        {content.problems.map((p, i) => <p key={i} className="text-sm text-warn">{p}</p>)}
        <ul className="flex flex-col gap-2">
          {content.replies.map((r, i) => (
            <li key={r.threadId} className={cn('rounded-lg border border-border p-3', !r.included && 'opacity-50')}>
              <div className="mb-2 flex items-center gap-2 text-xs text-muted-foreground">
                <Badge tone={r.changed ? 'ok' : 'neutral'} title={r.changed ? undefined : 'This run pushed no commit for this thread. If the reply cites a commit, the fix was made earlier.'}>{r.changed ? 'Changed code' : 'No new code'}</Badge>
                {r.sent && <Badge tone="primary">{legacyPending ? 'In your pending review' : 'Posted'}</Badge>}
                <span className="truncate font-mono">{r.path}{r.line ? `:${r.line}` : ''}</span>
                <label className="ml-auto flex items-center gap-1.5"><input type="checkbox" checked={r.included} disabled={sent || r.sent} onChange={(e) => set(i, { included: e.target.checked })} /> Include</label>
              </div>
              <p className="mb-2 border-l-2 border-border pl-2 text-xs text-muted-foreground">{r.commenter ? `${r.commenter}: ` : ''}{r.excerpt}</p>
              <textarea className={area} rows={2} value={r.body} disabled={sent || r.sent} placeholder="Write a reply, or leave this one out." onChange={(e) => set(i, { body: e.target.value })} />
            </li>
          ))}
        </ul>
        <div className="flex flex-col gap-2 border-t border-border pt-3">
          {!sent && <p className="text-xs text-muted-foreground">{count} repl{count === 1 ? 'y' : 'ies'} will be posted on their threads with a byline. Resolving the threads is yours.</p>}
          {result && !result.ok && <p role="alert" className="text-sm text-bad">{result.error}</p>}
          {sent ? (
            <div className="flex items-center gap-3">
              <p className="text-sm text-ok">{legacyPending ? 'These are in your pending review. ' : 'Posted on the pull request. '}<a href={content.prRef.url} target="_blank" rel="noreferrer" className="text-primary hover:underline">Open it on GitHub</a>{legacyPending ? ' to submit them.' : '.'}</p>
              <Button variant="ghost" size="sm" className="ml-auto" onClick={onDiscard}>Dismiss</Button>
            </div>
          ) : (
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => void send()} disabled={busy || count === 0}>{busy ? 'Posting…' : 'Post replies'}</Button>
              <Button variant="ghost" onClick={onDiscard} disabled={busy}>Discard draft</Button>
            </div>
          )}
        </div>
      </CardBody>
    </Card>
  );
}
