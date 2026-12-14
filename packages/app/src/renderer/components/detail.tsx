import { useCallback, useEffect, useState } from 'react';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { InboxRow } from '@jidoka/core/inbox';
import { ATTENTION, KIND_LABEL, RUN_COLOR, RUN_TONE } from '@/lib/attention';
import { ago, compact, usd } from '@/lib/utils';
import { api } from '@/lib/api';
import type { WorkItemView } from '../../shared/api';
import { Badge } from './ui/badge';
import { ReviewPanel } from './review-panel';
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

export function Detail({ row }: { row: InboxRow }) {
  const a = ATTENTION[row.attention];
  const data = row.series.map((r, i) => ({ name: `${i + 1}. ${KIND_LABEL[r.kind] ?? r.kind}`, cost: r.costUsd, status: r.status }));
  const [view, setView] = useState<WorkItemView>();
  const refresh = useCallback(() => api.workItem(row.id).then(setView), [row.id]);
  useEffect(() => { void refresh(); }, [refresh, row.updatedAt, row.pendingDrafts, row.runCount, row.attention]);
  useEffect(() => { setView(undefined); }, [row.id]);
  const unrecorded = row.series.filter((r) => r.costUsd === undefined).length;
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4 p-6">
      <header>
        <div className="flex items-center gap-2">
          {row.ticketKey && <Badge className="font-mono">{row.ticketKey}</Badge>}
          <Badge tone={a.tone}>{a.label}</Badge>
        </div>
        <h1 className="mt-2 text-xl font-semibold">{row.title}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{row.reason}</p>
      </header>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Stat label="Spent" value={usd(row.usage?.costUsd)} hint={row.usage ? undefined : 'not recorded'} />
        <Stat small label="Tokens in / out" value={`${compact(row.usage?.tokensIn)} / ${compact(row.usage?.tokensOut)}`} />
        <Stat label="Runs" value={String(row.runCount)} />
        <Stat label="Drafts waiting" value={String(row.pendingDrafts)} />
      </div>

      {view?.reviews.map((r) => (
        <ReviewPanel key={r.id} view={r} onSend={async (c) => { const res = await api.sendReview(r.id, c); if (res.ok) void refresh(); return res; }} onDiscard={() => void api.discardDraft(r.id).then(refresh)} />
      ))}

      <Card>
        <CardHeader><CardTitle>Cost per run</CardTitle></CardHeader>
        <CardBody className="h-52">
          {row.series.length === 0 ? <p className="text-sm text-muted-foreground">No runs yet.</p> : (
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
          )}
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
    </div>
  );
}
