import { useState } from 'react';
import { GitPullRequest, Hammer, PenLine, Play, Scissors, Search, Square } from 'lucide-react';
import { projectOfKey } from '@jidoka/core/ticket-keys';
import { api } from '@/lib/api';
import { GRADE_TONE } from '@/lib/attention';
import { getPref, setPref } from '@/lib/prefs';
import { ago } from '@/lib/utils';
import type { RefineChanges, WorkItemView } from '../../shared/api';
import { Asks } from './asks';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Link } from './ui/link';
import { PlanApproval, PlanText } from './plan-card';
import { RefineCard } from './refine-card';
import { SignIn } from './sign-in';
import { SpikeCard } from './spike-card';
import { SplitCard } from './split-card';
import { Activity } from './active-run';
import { Card, CardBody, CardHeader, CardTitle } from './ui/card';

export function TicketPanel({ view, refresh }: { view: WorkItemView; refresh: () => void }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; /** The card it belongs to, when not the Build card. */ about?: 'ticket' }>();
  /** The build whose "not signed in" failure has since been fixed, so the card stops saying so. */
  const [signedInFor, setSignedInFor] = useState<string>();
  const t = view.ticket;
  const latest = view.builds[0];
  const buildRunning = view.builds.some((b) => b.status === 'running');
  const active = view.active;
  const opened = view.builds.find((b) => b.prUrl);
  // A Jira ticket does not name a repository. Its product narrows the choice, and the last one used there is offered; with none, nothing is guessed.
  const repos = view.buildRepos?.options;
  const prefKey = `buildRepo.${t?.product?.name ?? projectOfKey(view.row.ticketKey ?? '') ?? ''}`;
  const [picked, setPicked] = useState<string>();
  const usual = picked ?? view.buildRepos?.last ?? getPref(prefKey);
  const repo = repos?.length === 1 ? repos[0] : usual && repos?.includes(usual) ? usual : undefined;
  const build = () => { if (repo) setPref(prefKey, repo); void act(() => api.startBuild(view.row.id, repo)); };

  const refine = (changes?: RefineChanges) => { if (repo) setPref(prefKey, repo); void act(() => api.startRefine(view.row.id, repo, changes), 'ticket'); };
  const split = (changes?: RefineChanges) => { if (repo) setPref(prefKey, repo); void act(() => api.startSplit(view.row.id, repo, changes), 'ticket'); };
  const spike = (changes?: RefineChanges) => { if (repo) setPref(prefKey, repo); void act(() => api.startSpike(view.row.id, repo, changes), 'ticket'); };
  const canRefine = !view.refinement || !!view.refinement.content.written, canSplit = !view.split, canSpike = !view.findings;
  const picker = repos && repos.length > 1 && (
    <select aria-label="Repository this ticket is about" value={repo ?? ''} onChange={(e) => setPicked(e.target.value)} className="h-8 max-w-64 rounded-lg border border-border bg-muted/50 px-2 text-sm focus-visible:outline-2 focus-visible:outline-primary">
      <option value="" disabled>Choose a repository</option>
      {repos.map((r) => <option key={r} value={r}>{r}</option>)}
    </select>
  );

  const act = async (fn: () => Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>, about?: 'ticket') => {
    setBusy(true); setMsg(undefined);
    try {
      const r = await fn();
      const text = r.ok ? r.notes.join(' ') : r.error;
      setMsg(text ? { ok: r.ok, text, ...(about ? { about } : {}) } : undefined);
      refresh();
    } finally { setBusy(false); }
  };

  if (!t && view.builds.length === 0) return null;
  const a = t?.audit;
  return (
    <>
      {t && (
        <Card>
          <CardHeader>
            <CardTitle>Ticket</CardTitle>
            {t.url && <span className="ml-auto text-xs"><Link href={t.url}>{view.buildRepos ? 'Open in Jira' : 'Open on GitHub'}</Link></span>}
          </CardHeader>
          <CardBody className="flex flex-col gap-3">
            {t.error ? <p role="alert" className="text-sm text-bad">{t.error}</p> : (
              <>
                <div className="flex flex-wrap items-center gap-2">
                  {a?.readiness.grade && a.readiness.score !== undefined
                    ? <Badge tone={GRADE_TONE[a.readiness.grade]}>{a.readiness.label} · {Math.round(a.readiness.score)}</Badge>
                    : <Badge>Not enough to score</Badge>}
                  {a?.hygiene.score !== undefined && <span className="text-xs text-muted-foreground">Tidiness {Math.round(a.hygiene.score)}</span>}
                  {t.product && <Badge>{t.product.name}</Badge>}
                  {t.labels.map((l) => <Badge key={l} className="font-mono">{l}</Badge>)}
                </div>
                {a && <Asks audit={a} />}
                <details className="text-sm">
                  <summary className="cursor-pointer text-muted-foreground">Description</summary>
                  <p className="mt-2 whitespace-pre-wrap text-muted-foreground">{t.description.trim() || '(no description)'}</p>
                </details>
                {view.refineNote && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{view.refineNote}</p>}
                {view.spikeNote && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{view.spikeNote}</p>}
                {view.splitNote && <p className="whitespace-pre-wrap break-words text-sm text-muted-foreground">{view.splitNote}</p>}
                {view.refinement?.content.written && <p role="status" className="text-sm text-ok">✓ Updated with the proposed text {ago(view.refinement.content.written.at)}.</p>}
                {(canRefine || canSplit || canSpike) && !opened && repos?.length !== 0 && (
                  <div className="flex flex-wrap items-center gap-2">
                    {!repo && picker}
                    {canRefine && <Button size="sm" disabled={busy || !!active || (!!repos && !repo)} onClick={() => refine()}><PenLine className="size-4" /> {view.refinement ? 'Refine again' : 'Refine this ticket'}</Button>}
                    {canSplit && <Button size="sm" disabled={busy || !!active || (!!repos && !repo)} onClick={() => split()}><Scissors className="size-4" /> Split this ticket</Button>}
                    {canSpike && <Button size="sm" disabled={busy || !!active || (!!repos && !repo)} onClick={() => spike()}><Search className="size-4" /> Spike this ticket</Button>}
                    <span className="text-xs text-muted-foreground">Each reads the code, changes nothing, and leaves something for you to read.</span>
                  </div>
                )}
                {msg?.about === 'ticket' && <p role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'text-xs text-muted-foreground' : 'text-sm text-bad'}>{msg.text}</p>}
              </>
            )}
          </CardBody>
        </Card>
      )}

      {!opened && !view.refinement?.content.written && <RefineCard key={view.refinement?.id} view={view} busy={busy || !!active} onRefine={refine} refresh={refresh} />}
      <SpikeCard key={view.findings?.id} view={view} busy={busy || !!active} onAsk={spike} refresh={refresh} />
      {!opened && <SplitCard key={view.split?.id} view={view} busy={busy || !!active} onSplit={split} refresh={refresh} />}

      {(t || view.builds.length > 0) && (
        <Card>
          <CardHeader><CardTitle>Build</CardTitle>{latest && <Badge className="ml-auto" tone={latest.status === 'complete' ? 'ok' : latest.status === 'running' ? 'live' : latest.status === 'failed' ? 'bad' : view.plan?.waiting ? 'primary' : 'neutral'}>{view.plan?.waiting ? 'needs approval' : latest.status === 'blocked' ? 'not started' : latest.status}</Badge>}</CardHeader>
          <CardBody className="flex flex-col gap-3">
            {buildRunning && latest ? (
              <>
                <Activity runId={latest.runId} />
                <div><Button size="sm" onClick={() => void api.stopRun(latest.runId).then(refresh)}><Square className="size-3.5" /> Stop</Button></div>
              </>
            ) : view.plan?.waiting ? (
              <PlanApproval key={view.row.id} plan={view.plan} busy={busy} onApprove={(note) => void act(() => api.approvePlan(view.row.id, note))} onDismiss={() => void api.dismissPlan(view.row.id).then(refresh)} />
            ) : opened?.prUrl ? (
              <>
                <p className="text-sm">A draft pull request is open: <Link href={opened.prUrl}>{opened.prUrl.replace('https://github.com/', '')}</Link></p>
                <div><Button variant="primary" size="sm" disabled={busy || !!active} onClick={() => void act(() => api.reviewPullRequest(view.row.id, opened.prUrl!))}><GitPullRequest className="size-4" /> {view.reviews.length ? 'Review again' : 'Review this pull request'}</Button></div>
              </>
            ) : (
              <>
                {(() => {
                  const authFailure = !!latest?.note && /authenticat|\b401\b|oauth/i.test(latest.note);
                  const fixed = authFailure && signedInFor === latest?.runId;
                  return (
                    <>
                      {latest?.note && !fixed && <p className="whitespace-pre-wrap text-sm text-muted-foreground">{latest.note}</p>}
                      {authFailure && !fixed && <div role="alert" className="flex flex-col items-start gap-2"><p className="text-sm text-bad">The agent program is not signed in.</p><SignIn bin="" onResult={(r) => { if (r.ok) setSignedInFor(latest!.runId); setMsg(r.ok ? undefined : { ok: false, text: r.detail }); }} /></div>}
                      {fixed && <p role="status" className="text-sm text-ok">✓ Signed in. The last build failed before it signed in, so build again.</p>}
                    </>
                  );
                })()}
                {latest && !latest.note && latest.status !== 'complete' && latest.status !== 'blocked' && <p className="text-sm text-muted-foreground">The last build {latest.status === 'stopped' ? 'was stopped' : 'did not finish'} {ago(latest.startedAt)}.</p>}
                {latest?.status === 'complete' && !latest.prUrl && /could not open the pull request/.test(latest.note ?? '') && (
                  <div><Button variant="primary" size="sm" disabled={busy} onClick={() => void act(() => api.retryPullRequest(view.row.id))}><GitPullRequest className="size-4" /> Open the pull request</Button></div>
                )}
                {latest?.branch && latest.status !== 'blocked' && (
                  <p className="text-xs text-muted-foreground">{view.canContinue
                    ? <>Continue keeps what was done on <span className="font-mono">{latest.branch}</span> and finishes it. Start over leaves that branch alone and uses a new one.</>
                    : <>Branch <span className="font-mono">{latest.branch}</span> was left in your clone and is not reused.</>}</p>
                )}
                {t && !t.error && (
                  <>
                    {repos?.length === 0 && <p className="text-sm text-muted-foreground">Add the repository this ticket is about in Settings, then build it here.</p>}
                    <div className="flex flex-wrap items-center gap-2">
                      {view.canContinue && <Button variant="primary" size="sm" disabled={busy || !!active} onClick={() => void act(() => api.continueBuild(view.row.id))}><Play className="size-4" /> Continue</Button>}
                      {picker}
                      <Button {...(view.canContinue ? {} : { variant: 'primary' as const })} size="sm" disabled={busy || !!active || (!!repos && !repo)} onClick={build}><Hammer className="size-4" /> {view.canContinue ? 'Start over' : view.plan ? 'Build the approved plan' : latest && latest.status !== 'blocked' ? 'Build again' : 'Build this ticket'}</Button>
                    </div>
                    <p className="text-xs text-muted-foreground">Works in its own checkout{repos?.length === 1 ? ` of ${repo}` : ''} on a new branch, then opens a draft pull request. If a wrong guess would be costly, it stops with a plan for you first. Nothing is merged or marked ready for you.</p>
                  </>
                )}
              </>
            )}
            {view.plan && !view.plan.waiting && (
              <details className="text-sm">
                <summary className="cursor-pointer text-muted-foreground">The plan you approved</summary>
                <div className="mt-2"><PlanText plan={view.plan} /></div>
              </details>
            )}
            {msg && !msg.about && <p role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'text-xs text-muted-foreground' : 'text-sm text-bad'}>{msg.text}</p>}
          </CardBody>
        </Card>
      )}
    </>
  );
}
