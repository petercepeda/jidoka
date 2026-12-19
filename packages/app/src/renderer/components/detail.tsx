import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { InboxRow } from '@jidoka/core/inbox';
import { InboxIcon, X } from 'lucide-react';
import { ATTENTION, KIND_LABEL, RUN_COLOR, RUN_TONE } from '@/lib/attention';
import { ago, compact, usd } from '@/lib/utils';
import { api } from '@/lib/api';
import type { WorkItemView } from '../../shared/api';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { ReviewPanel } from './review-panel';
import { ReplyPanel } from './reply-panel';
import { ThreadsCard } from './threads-card';
import { ActiveRunCard } from './active-run';
import { HistoryPanel } from './history-panel';
import { TicketPanel } from './ticket-panel';
import { MakeupCard } from './makeup-card';
import { ConflictsCard } from './conflicts-card';
import { ChecksCard } from './checks-card';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

const Stat = ({ label, value, hint, small }: { label: string; value: string; hint?: string; small?: boolean }) => (
  <Card>
    <CardBody>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 whitespace-nowrap font-semibold tabular-nums ${small ? 'text-lg' : 'text-2xl'}`}>{value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </CardBody>
  </Card>
);

type Tab = 'overview' | 'review' | 'comments' | 'history';

export function Detail({ row, onRemoved }: { row: InboxRow; onRemoved?: () => void }) {
  const [moveError, setMoveError] = useState<string>();
  useEffect(() => { setMoveError(undefined); }, [row.id, row.attention]);
  /** Reversible and nothing is lost, so it does not ask first. */
  const move = async (on: boolean) => { const r = await api.setInInbox(row.id, on); if (!r.ok) setMoveError(r.error); else if (!on) onRemoved?.(); };
  const a = ATTENTION[row.attention];
  const data = row.series.map((r, i) => ({ name: `${i + 1}. ${KIND_LABEL[r.kind] ?? r.kind}`, cost: r.costUsd, status: r.status }));
  const [view, setView] = useState<WorkItemView>();
  const refresh = useCallback(() => api.workItem(row.id).then(setView), [row.id]);
  useEffect(() => { void refresh(); }, [refresh, row.updatedAt, row.pendingDrafts, row.runCount, row.attention, row.prVersion]);
  useEffect(() => { setView(undefined); }, [row.id]);
  const [tab, setTab] = useState<Tab>('overview');
  const [openThreads, setOpenThreads] = useState<number>();
  const [conflicting, setConflicting] = useState(false);
  const [checksFailing, setChecksFailing] = useState(false);
  useEffect(() => { setTab('overview'); setOpenThreads(undefined); setConflicting(false); setChecksFailing(false); }, [row.id]);
  const showReview = !!view && (!!view.prUrl || view.reviews.length > 0);
  // A dot means Jidoka is waiting on you. Counts are counted, not guessed.
  const failedBuild = view?.builds[0]?.status === 'failed' || (!!view?.builds[0]?.note && !view.builds[0].prUrl && view.builds[0].status === 'complete');
  const tabs: { id: Tab; label: string; dot?: boolean; count?: number }[] = [
    { id: 'overview', label: 'Overview', dot: failedBuild || conflicting || checksFailing || (!!view?.refinement && !view.refinement.taken) || (!!view?.split && !view.split.taken) || (!!view?.findings && !view.findings.taken) },
    ...(showReview ? [{ id: 'review' as const, label: 'Review', dot: !!view?.reviews.some((r) => r.status === 'draft') }] : []),
    ...(view?.prUrl ? [{ id: 'comments' as const, label: 'Comments', dot: !!view.replies.some((r) => r.status === 'draft') || !!view.addressNote, ...(openThreads !== undefined ? { count: openThreads } : {}) }] : []),
    { id: 'history', label: 'History', dot: !!view?.history.some((r) => r.unopenedFailure) },
  ];
  const unrecorded = row.series.filter((r) => r.costUsd === undefined).length;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-6">
      <header>
        <div className="flex items-center gap-2">
          {row.ticketKey && <Badge className="font-mono">{row.ticketKey}</Badge>}
          {!(row.hidden && row.runCount === 0) && <Badge tone={a.tone}>{a.label}</Badge>}
          {row.hidden ? <Button variant="ghost" size="sm" className="ml-auto" onClick={() => void move(true)}><InboxIcon className="size-4" /> Add to inbox</Button>
            : row.attention !== 'running' && <Button variant="ghost" size="sm" className="ml-auto" title="Keeps its history. Starting something on it brings it back." onClick={() => void move(false)}><X className="size-4" /> Remove from inbox</Button>}
        </div>
        <h1 className="mt-2 text-xl font-semibold">{row.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{row.hidden ? `${row.runCount > 0 ? `${row.reason}. ` : ''}Not in your inbox. Starting something here adds it.` : row.reason}</p>
        {moveError && <p role="alert" className="mt-1 text-sm text-bad">{moveError}</p>}
      </header>

      {view?.active && view.active.kind !== 'implement' && <ActiveRunCard run={view.active} refresh={() => void refresh()} />}

      <nav role="tablist" aria-label="Work item" className="flex gap-1 border-b border-border">
        {tabs.map((t) => (
          <button key={t.id} role="tab" id={`tab-${t.id}`} aria-selected={tab === t.id} aria-controls={`panel-${t.id}`} onClick={() => setTab(t.id)}
            className={`relative -mb-px flex items-center gap-1.5 border-b-2 px-3 py-2 text-sm focus-visible:outline-2 focus-visible:outline-primary ${tab === t.id ? 'border-primary font-medium text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
            {t.label}
            {t.count !== undefined && t.count > 0 && <span className="rounded-full bg-muted px-1.5 text-xs tabular-nums text-muted-foreground">{t.count}</span>}
            {t.dot && <span role="img" aria-label="needs your attention" className="size-2 rounded-full bg-primary" />}
          </button>
        ))}
      </nav>

      {/* Every panel stays mounted, so the comments are read in the background and the tab can show how many are open. */}
      <div role="tabpanel" id="panel-overview" aria-labelledby="tab-overview" hidden={tab !== 'overview'} className={`flex-col gap-4 ${tab === 'overview' ? 'flex' : 'hidden'}`}>
        {view && <TicketPanel view={view} refresh={() => void refresh()} />}
        {view?.prUrl && <ConflictsCard view={view} refresh={() => void refresh()} onConflicting={setConflicting} />}
        {view?.prUrl && <ChecksCard key={row.id} view={view} refresh={() => void refresh()} onFailing={setChecksFailing} />}

      {row.runCount > 0 && <>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          <Stat label="Spent" value={usd(row.usage?.costUsd)} hint={row.usage ? undefined : 'not recorded'} />
          <Stat small label="Tokens in / out" value={`${compact(row.usage?.tokensIn)} / ${compact(row.usage?.tokensOut)}`} />
          <Stat label="Runs" value={String(row.runCount)} />
          <Stat label="Drafts waiting" value={String(row.pendingDrafts)} />
        </div>

      <Card>
        <CardHeader><CardTitle>Cost per run</CardTitle></CardHeader>
        <CardBody className="h-52">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -12 }}>
                <CartesianGrid vertical={false} stroke="var(--border)" />
                <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} />
                <YAxis tickLine={false} axisLine={false} tick={{ fill: 'var(--muted-foreground)', fontSize: 11 }} tickFormatter={(v: number) => `$${v}`} />
                <Tooltip cursor={{ fill: 'var(--accent)' }} contentStyle={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 8, fontSize: 12 }} formatter={(v) => [usd(typeof v === 'number' ? v : undefined), 'Cost']} />
                <Bar dataKey="cost" radius={[4, 4, 0, 0]} isAnimationActive={false}>
                  {data.map((d, i) => <Cell key={i} fill={RUN_COLOR[d.status]} />)}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
        </CardBody>
        {unrecorded > 0 && <p className="px-4 pb-3 text-xs text-muted-foreground">{unrecorded} run{unrecorded === 1 ? '' : 's'} with no recorded cost are left blank, not counted as zero.</p>}
      </Card>

      <Card>
        <CardHeader><CardTitle>Runs</CardTitle></CardHeader>
        <CardBody>
          <ol className="flex flex-col gap-2">
            {[...row.series].reverse().map((r) => (
              <li key={r.id} className="flex items-center gap-3 text-sm">
                <span className="size-2 rounded-full" style={{ background: RUN_COLOR[r.status] }} />
                <span className="w-32 font-medium">{KIND_LABEL[r.kind] ?? r.kind}</span>
                <Badge tone={RUN_TONE[r.status]}>{r.status}</Badge>
                <span className="ml-auto text-xs text-muted-foreground">{usd(r.costUsd)} · {ago(r.startedAt)}</span>
              </li>
            ))}
          </ol>
        </CardBody>
      </Card>
      </>}
      </div>

      {showReview && (
        <div role="tabpanel" id="panel-review" aria-labelledby="tab-review" hidden={tab !== 'review'} className={`flex-col gap-4 ${tab === 'review' ? 'flex' : 'hidden'}`}>
          {view?.prUrl && <MakeupCard workItemId={row.id} active={tab === 'review'} version={`${row.runCount}:${row.updatedAt}`} />}
          {view?.reviews.length === 0 && <p className="text-sm text-muted-foreground">No review drafted yet. Use "Review this pull request" on the Overview tab.</p>}
          {view?.reviews.map((r) => (
            <ReviewPanel key={r.id} view={r} onSend={async (c, replace) => { const res = await api.sendReview(r.id, c, replace); if (res.ok) void refresh(); return res; }} onDiscard={() => void api.discardDraft(r.id).then(refresh)} />
          ))}
        </div>
      )}

      {view?.prUrl && (
        <div role="tabpanel" id="panel-comments" aria-labelledby="tab-comments" hidden={tab !== 'comments'} className={`flex-col gap-4 ${tab === 'comments' ? 'flex' : 'hidden'}`}>
          <ThreadsCard view={view} refresh={() => void refresh()} onCount={setOpenThreads} />
          {view.replies.map((r) => (
            <ReplyPanel key={r.id} view={r} onSend={async (c) => { const res = await api.sendReplies(r.id, c); void refresh(); return res; }} onDiscard={() => void api.discardDraft(r.id).then(refresh)} />
          ))}
        </div>
      )}

      <div role="tabpanel" id="panel-history" aria-labelledby="tab-history" hidden={tab !== 'history'}>
        {view && <HistoryPanel key={row.id} runs={view.history} onOpened={refresh} />}
      </div>
    </div>
  );
}
