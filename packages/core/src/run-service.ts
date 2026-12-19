import type { PullRequestRef, Forge } from './forge.js';
import type { Run, RunKind, TicketRef, WorkItem } from './model.js';
import { newId } from './model.js';
import { RunGuard, resolvePermissionMode, type AgentHandle, type AgentRunner, type AgentStart, type PermissionMode } from './agent.js';
import { buildPrompt } from './prompts/build.js';
import type { TicketText } from './prompts/shared.js';
import { gradeRisk } from './risk/grade.js';
import { resolveSensitiveList } from './risk/policy.js';
import { parseReviewDraft, riskSnapshot, serializeReview } from './review.js';
import { flagOffDiff, parseDiffLines } from './diff-lines.js';
import { buildToContinue, closingResult, outcomePatch, parseStream } from './runs.js';
import type { Store } from './store.js';
import type { TicketProvider } from './tickets.js';
import { parseAgentPr, renderPrBody, type PrFacts, type PrTicket } from './pr-description.js';
import { failureExcerpt, parseFixes, serializeFixes } from './check-fixes.js';
import { parsePlan, readPlan, serializePlan, type BuildPlan } from './plan.js';
import { parseReplies, serializeReplies, type ReplyDraftContent } from './replies.js';
import { parseSplit, splitForRun, splitView } from './split.js';
import { findingsForRun, findingsView, parseFindings } from './spike.js';
import { parseRefinement, refinementView, refinementWithSources, serializeRefinement, type Decision } from './refinement.js';
import { parseResolution, serializeResolution } from './resolution.js';

export interface WorkspaceRequest {
  runId: string;
  kind: RunKind;
  repo: string;
  /** Read this pull request's head, detached. */
  pullNumber?: number;
  /** Build runs: cut this new branch from the freshly fetched base. */
  branch?: string;
  /** Continued builds: work on in this checkout, as it was left. Refused when it is gone or no longer on this branch. */
  existing?: { cwd: string; branch: string };
  /** Address runs: check out the tip of this existing remote branch (the pull request's own), to add commits to it. */
  continueBranch?: string;
  /** With `continueBranch`: merge the freshly fetched `origin/<this branch>` into it. A failed fetch stops the run. */
  mergeBase?: string;
}
/** How a requested merge went: nothing to merge, merged on its own, or stopped on these conflicted files. */
export type MergeState = { state: 'up_to_date' | 'clean' } | { state: 'conflicts'; conflicts: string[] };
export type WorkspaceResult = { ok: true; cwd: string; notes: string[]; baseBranch?: string; /** The branch actually cut, when the requested name was taken. */ branch?: string; merge?: MergeState } | { ok: false; error: string };
export type PublishResult = { ok: true; commits: number; notes: string[]; /** The base branch the commits were counted against. */ base?: string; /** Counted from git, for the pull request description. */ facts?: PrFacts; /** With `continueBranch`: the files the new commits changed. Absent when git could not say. */ files?: string[] } | { ok: false; error: string };
/** Where a run works. The first implementation is git worktrees; the service does not care. */
export interface Workspace {
  prepare(req: WorkspaceRequest): Promise<WorkspaceResult>;
  /** Removes a run's checkout and its branch, but only when the run left nothing in either. Says whether it did. */
  discard?(req: { repo: string; cwd: string; branch: string }): Promise<boolean>;
  /** After a build run: refuse a dirty tree, count what the branch adds to its base, and push it. */
  publish?(req: { repo: string; cwd: string; branch: string; /** Add to this existing remote branch instead of publishing a new one. */ continueBranch?: string; /** Refuse to push while any of these files still holds a conflict marker. */ verifyResolved?: string[] }): Promise<PublishResult>;
}

export interface RunServiceDeps {
  store: Store;
  runner: AgentRunner;
  workspace: Workspace;
  forge: Pick<Forge, 'getPullRequest' | 'changedFiles' | 'readFileAtBase' | 'openPullRequest' | 'findPullRequestByBranch' | 'unresolvedThreads'> & Partial<Pick<Forge, 'pullRequestDiff' | 'checks' | 'checkLog'>>;
  /** Where tickets are read from. Absent means ticket work is unavailable, and the app says so. */
  tickets?: TicketProvider;
  allowedModes: readonly PermissionMode[];
  wantedMode?: PermissionMode;
  /** The model for each kind of run. A kind not listed uses the agent program's own default. */
  models?: Partial<Record<RunKind, string>>;
  streamPath: (runId: string) => string;
  /** Called with a reply draft's id once it is filed, so replies can go into the person's pending review without another click. */
  onReplyDraft?: (draftId: string) => Promise<unknown>;
  disclosure?: string;
  /** GitHub Enterprise host; github.com when absent. */
  githubHost?: string;
  now?: () => Date;
  /** Called once when a run is over and everything after it (pushing, opening the pull request, filing a draft) is done. */
  onRunEnd?: (run: Run) => void;
  /** Called whenever stored state changed, so the UI can refresh. */
  onChange?: () => void;
}

export type StartResult = { ok: true; runId: string; workItemId: string; notes: string[]; done: Promise<void> } | { ok: false; error: string };

/** Every choice made so far. A question decided again takes the new answer. */
const decided = (before: Decision[] = [], now: Decision[] = []): Decision[] => [...new Map([...before, ...now].map((x) => [x.question, x.choice]))].map(([question, choice]) => ({ question, choice }));

const WORDS = { refine: { verb: 'refine', doing: 'refined', brief: 'Refine' }, decompose: { verb: 'split', doing: 'split', brief: 'Split' }, spike: { verb: 'look into', doing: 'looked into', brief: 'Spike' } } as const;

const GITHUB = 'github';
const JIRA = 'jira';

const GITHUB_COM = 'github.com';
const onHost = (host: string, kind: 'pull' | 'issues') =>
  new RegExp(`^https://${host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/([\\w.-]+/[\\w.-]+)/${kind}/(\\d+)(?:[/?#].*)?$`, 'i');

/**
 * Accepts a pull request URL on the person's GitHub, or "owner/repo#number". Anything else is not a pull request reference:
 * "owner/repo" means the same on every GitHub, so a link to another one would be read against the wrong site.
 */
export function parsePullRequestRef(text: string, host = GITHUB_COM): PullRequestRef | undefined {
  const t = text.trim();
  const m = onHost(host, 'pull').exec(t) ?? /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(t);
  return m ? { repo: m[1]!, number: Number(m[2]), url: `https://${host}/${m[1]}/pull/${m[2]}` } : undefined;
}
export interface IssueRef { repo: string; number: number; url: string }
/** Accepts an issue URL on the person's GitHub only: "owner/repo#12" is ambiguous with a pull request. */
export function parseIssueRef(text: string, host = GITHUB_COM): IssueRef | undefined {
  const m = onHost(host, 'issues').exec(text.trim());
  return m ? { repo: m[1]!, number: Number(m[2]), url: `https://${host}/${m[1]}/issues/${m[2]}` } : undefined;
}
/** The site a GitHub-shaped link points at, so a link to another GitHub can be refused by name instead of not understood. */
export const githubLinkHost = (text: string): string | undefined =>
  /^https:\/\/([^/\s]+)\/[\w.-]+\/[\w.-]+\/(?:pull|issues)\/\d+(?:[/?#].*)?$/i.exec(text.trim())?.[1]?.toLowerCase();
export const issueKey = (r: Pick<IssueRef, 'repo' | 'number'>) => `${r.repo}#${r.number}`;
/** A work item that came from an issue or a Jira ticket, as opposed to one made by reviewing a pull request. */
export const isIssueItem = (w: Pick<WorkItem, 'ticket'>) => w.ticket?.provider === JIRA || !!w.ticket?.url?.includes('/issues/');
/** Named after the issue number or the ticket key, so the branch leads back to the ticket. */
export const branchFor = (id: number | string, title: string) => {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return `jidoka/${id}${slug ? `-${slug}` : ''}`;
};
/** What a build needs to know from the ticket's key. A GitHub issue names its repository; a Jira ticket does not. */
function buildTarget(t: TicketRef): { repo?: string; id: number | string; pr: PrTicket } | undefined {
  if (t.provider === JIRA) return { id: t.key, pr: { key: t.key, ...(t.url ? { url: t.url } : {}) } };
  const m = /^(.+)#(\d+)$/.exec(t.key);
  return m ? { repo: m[1]!, id: Number(m[2]), pr: { number: Number(m[2]) } } : undefined;
}
export const prKey = (r: Pick<PullRequestRef, 'repo' | 'number'>) => `${r.repo}#${r.number}`;

/** Starts and settles runs, and turns a finished review run into a draft. One place owns this (A6). */
export class RunService {
  private readonly guard = new RunGuard();
  private readonly handles = new Map<string, AgentHandle>();
  constructor(private readonly d: RunServiceDeps) {}

  private now() { return (this.d.now ?? (() => new Date()))(); }

  /** Every run starts here, so none can miss the model the person chose for its kind. */
  private launch(s: Omit<AgentStart, 'model'>): AgentHandle {
    const model = this.d.models?.[s.kind];
    return this.d.runner.start({ ...s, ...(model ? { model } : {}) });
  }

  /** True while any run is in flight, so a settings change can wait for the next idle moment. */
  busy(): boolean { return this.handles.size > 0; }

  /** Every run ends here, after its bookkeeping. */
  private ended(runId: string, workItemId: string, kind: RunKind): void {
    this.handles.delete(runId);
    this.guard.release(workItemId, kind);
    try { const run = this.d.store.getRun(runId); if (run) this.d.onRunEnd?.(run); } catch { /* the store is gone: the app is closing */ }
    this.d.onChange?.();
  }

  stop(runId: string): boolean {
    const h = this.handles.get(runId);
    h?.stop();
    return !!h;
  }

  /** The app is closing. Nothing would record what a run does after that, and it would still be writing to its checkout. */
  stopAll(): void { for (const h of this.handles.values()) h.stop(); }

  /** Reads the pull request, counts the facts, starts a read-only review run, and files its result as a draft. */
  async startReview(prRef: PullRequestRef, opts: { workItemId?: string } = {}): Promise<StartResult> {
    const { store, forge } = this.d;
    const key = prKey(prRef);
    // Reviewing the pull request a build run opened happens on that same work item.
    const existing = opts.workItemId ? store.getWorkItem(opts.workItemId) : store.findWorkItemByTicket(GITHUB, key);
    if (opts.workItemId && !existing) return { ok: false, error: 'That work item no longer exists.' };
    const workItemId = existing?.id ?? newId('wi', this.now());
    if (!this.guard.tryAcquire(workItemId, 'review')) return { ok: false, error: 'A review is already running for this pull request.' };
    const fail = (error: string): StartResult => { this.guard.release(workItemId, 'review'); return { ok: false, error }; };

    const mode = resolvePermissionMode(this.d.wantedMode ?? 'bypassPermissions', this.d.allowedModes);
    if ('refused' in mode) return fail(mode.refused);

    const pr = await forge.getPullRequest(prRef);
    if (pr.kind === 'absent') return fail(`Pull request ${key} was not found.`);
    if (pr.kind === 'unavailable') return fail(`Could not reach the code host to read ${key}${pr.error ? `: ${pr.error}` : ''}.`);
    const files = await forge.changedFiles(prRef);
    if (files.kind !== 'found') return fail('Could not read the changed files, so the risk grade cannot be counted. Try again.'); // a guess is worse than a retry
    const list = await resolveSensitiveList(forge, prRef);
    const risk = gradeRisk(files.value, list);

    const runId = newId('run', this.now());
    const ws = await this.d.workspace.prepare({ runId, kind: 'review', repo: prRef.repo, pullNumber: prRef.number });
    if (!ws.ok) return fail(ws.error);

    if (!existing) store.createWorkItem({ id: workItemId, title: pr.value.title, ticket: { provider: GITHUB, key, url: prRef.url }, createdAt: this.now().toISOString() });
    const run: Run = { id: runId, workItemId, kind: 'review', status: 'running', startedAt: this.now().toISOString(), repo: prRef.repo, branch: pr.value.headBranch, checkoutPath: ws.cwd, brief: `Review of ${key}` };
    store.insertRun(run);
    this.d.onChange?.();

    // The issue this change answers, so acceptance criteria are checked instead of guessed at. Unreadable means no ticket, never a guess.
    let ticketText: { key: string; title: string; description: string } | undefined;
    if (existing?.ticket && isIssueItem(existing) && this.d.tickets) {
      try { const t = await this.d.tickets.getTicket(existing.ticket.key); if (t) ticketText = { key: t.key, title: t.title, description: t.description }; } catch { /* review without it */ }
    }
    const prompt = buildPrompt({ kind: 'review', prUrl: prRef.url, risk, baseBranch: pr.value.baseBranch, files: files.value.map((f) => f.path), ...(ticketText ? { ticket: ticketText } : {}), ...(this.d.disclosure ? { disclosure: this.d.disclosure } : {}) });
    const handle = this.launch({ runId, workItemId, kind: 'review', prompt, cwd: ws.cwd, permissionMode: mode.mode, streamPath: this.d.streamPath(runId) });
    this.handles.set(runId, handle);

    const notes = [...ws.notes, ...(mode.note ? [mode.note] : [])];
    const done = handle.done.then(async (r) => {
      const finishedAt = this.now().toISOString();
      if (r.startError) {
        store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt });
      } else {
        store.updateRun(runId, {
          ...outcomePatch({ ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), signalled: r.signalled, events: r.events }, finishedAt),
          ...(r.effectiveCwd ? { checkoutPath: r.effectiveCwd } : {}),
        });
        const final = store.getRun(runId);
        if (final?.status === 'complete' && final.findings?.trim()) {
          const { content } = parseReviewDraft(final.findings, { prRef, prTitle: pr.value.title, risk: riskSnapshot(risk) });
          // A comment on a line the diff does not show would make GitHub refuse the whole review. If the diff cannot be read, nothing is guessed and nothing is flagged.
          const diff = await forge.pullRequestDiff?.(prRef).catch(() => undefined);
          if (diff?.kind === 'found') flagOffDiff(content, parseDiffLines(diff.value));
          // A newer review replaces the open drafts for this pull request, so they do not pile up. An empty one replaces nothing.
          if (content.summary || content.comments.length) {
            for (const d of store.draftsForWorkItem(workItemId)) if (d.kind === 'review' && d.status === 'draft') store.setDraftStatus(d.id, 'discarded');
          }
          store.insertDraft({ id: newId('dr', this.now()), workItemId, runId, kind: 'review', body: serializeReview(content), status: 'draft', createdAt: finishedAt });
        }
      }
    }).catch(() => {
      // never leave a run marked running because bookkeeping failed
      try { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt: this.now().toISOString() }); } catch { /* store gone */ }
    }).finally(() => this.ended(runId, workItemId, 'review'));

    return { ok: true, runId, workItemId, notes, done };
  }

  /** The pull request a work item is about: the one it was made from, or the one its build opened. */
  prRef(workItemId: string): PullRequestRef | undefined {
    const { store } = this.d;
    const item = store.getWorkItem(workItemId);
    if (!item) return undefined;
    const host = this.d.githubHost ?? GITHUB_COM;
    if (item.ticket && !isIssueItem(item)) return parsePullRequestRef(item.ticket.url ?? item.ticket.key, host);
    const run = [...store.runsForWorkItem(workItemId)].reverse().find((r) => r.prUrl);
    return run?.prUrl ? parsePullRequestRef(run.prUrl, host) : undefined;
  }

  /**
   * Works through the chosen unresolved threads on the pull request's own branch: fixes what is right to fix,
   * pushes the commits, and drafts one reply per thread for the person to add to their pending review.
   */
  async startAddressComments(workItemId: string, threadIds: string[]): Promise<StartResult> {
    const { store, forge, tickets } = this.d;
    const item = store.getWorkItem(workItemId);
    if (!item) return { ok: false, error: 'That work item no longer exists.' };
    const prRef = this.prRef(workItemId);
    if (!prRef) return { ok: false, error: 'This work item has no pull request yet.' };
    if (!threadIds.length) return { ok: false, error: 'Pick at least one comment to address.' };
    if (store.runsForWorkItem(workItemId).some((r) => r.status === 'running')) return { ok: false, error: 'Another run is working on this item. Wait for it to finish.' };
    if (!this.guard.tryAcquire(workItemId, 'address_comments')) return { ok: false, error: 'Comments are already being addressed for this pull request.' };
    const fail = (error: string): StartResult => { this.guard.release(workItemId, 'address_comments'); return { ok: false, error }; };

    const mode = resolvePermissionMode(this.d.wantedMode ?? 'bypassPermissions', this.d.allowedModes);
    if ('refused' in mode) return fail(mode.refused);

    const pr = await forge.getPullRequest(prRef);
    if (pr.kind === 'absent') return fail(`Pull request ${prKey(prRef)} was not found.`);
    if (pr.kind === 'unavailable') return fail(`Could not reach the code host to read ${prKey(prRef)}${pr.error ? `: ${pr.error}` : ''}.`);
    if (pr.value.state !== 'open') return fail(`The pull request is ${pr.value.state}, so there is no branch to add to.`);
    const all = await forge.unresolvedThreads(prRef);
    if (all.kind !== 'found') return fail('Could not read the review threads. Try again.');
    const picked = all.value.filter((t) => threadIds.includes(t.id));
    if (!picked.length) return fail('Those comments are no longer open. Refresh the list.');

    const head = pr.value.headBranch;
    let ticketText: { key: string; title: string; description: string } | undefined;
    if (isIssueItem(item) && item.ticket && tickets) {
      try { const t = await tickets.getTicket(item.ticket.key); if (t) ticketText = { key: t.key, title: t.title, description: t.description }; } catch { /* without it */ }
    }

    const runId = newId('run', this.now());
    const ws = await this.d.workspace.prepare({ runId, kind: 'address_comments', repo: prRef.repo, continueBranch: head });
    if (!ws.ok) return fail(ws.error);
    store.insertRun({ id: runId, workItemId, kind: 'address_comments', status: 'running', startedAt: this.now().toISOString(), repo: prRef.repo, branch: head, checkoutPath: ws.cwd, brief: `Address ${picked.length} comment${picked.length === 1 ? '' : 's'} on ${prKey(prRef)}` });
    this.d.onChange?.();

    const prompt = buildPrompt({ kind: 'address_comments', prUrl: prRef.url, threads: picked, baseBranch: pr.value.baseBranch, branch: head, ...(ticketText ? { ticket: ticketText } : {}) });
    const handle = this.launch({ runId, workItemId, kind: 'address_comments', prompt, cwd: ws.cwd, permissionMode: mode.mode, streamPath: this.d.streamPath(runId) });
    this.handles.set(runId, handle);

    const notes = [...ws.notes, ...(mode.note ? [mode.note] : [])];
    const done = handle.done.then(async (r) => {
      const finishedAt = this.now().toISOString();
      if (r.startError) { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt, findings: r.startError, findingsCapturedAt: finishedAt }); return; }
      store.updateRun(runId, {
        ...outcomePatch({ ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), signalled: r.signalled, events: r.events }, finishedAt),
        ...(r.effectiveCwd ? { checkoutPath: r.effectiveCwd } : {}),
      });
      if (store.getRun(runId)?.status !== 'complete') return;
      const say = (findings: string): void => { store.updateRun(runId, { findings, findingsCapturedAt: this.now().toISOString() }); };
      if (!this.d.workspace.publish) return say('This workspace cannot publish, so the changes stay local.');
      // Pushed before the replies exist: a reply must never say "fixed" about code that is not on the branch.
      const pub = await this.d.workspace.publish({ repo: prRef.repo, cwd: ws.cwd, branch: head, continueBranch: head });
      if (!pub.ok) return say(pub.error);
      const parsed = parseReplies(r.finalMessage, picked);
      // "Changed code" is a counted fact: it needs a commit pushed by this run. An agent that says it changed something when nothing was pushed is not believed.
      const replies = parsed.replies.map((x) => (x.changed && pub.commits === 0 ? { ...x, changed: false } : x));
      const problems = parsed.problems;
      const content: ReplyDraftContent = { prRef, prTitle: pr.value.title, branch: head, pushed: pub.commits, replies, problems };
      // A newer set replaces the open drafts for this pull request, so they do not pile up.
      for (const d of store.draftsForWorkItem(workItemId)) if (d.kind === 'reply' && d.status === 'draft') store.setDraftStatus(d.id, 'discarded');
      const draftId = newId('dr', this.now());
      store.insertDraft({ id: draftId, workItemId, runId, kind: 'reply', body: serializeReplies(content), status: 'draft', createdAt: finishedAt });
      store.updateRun(runId, { findings: '' });
      try { await this.d.onReplyDraft?.(draftId); } catch { /* the draft stays open for the person to send */ }
    }).catch((e: unknown) => {
      try { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt: this.now().toISOString(), findings: `Bookkeeping failed: ${(e as Error).message}` }); } catch { /* store gone */ }
    }).finally(() => this.ended(runId, workItemId, 'address_comments'));

    return { ok: true, runId, workItemId, notes, done };
  }

  /**
   * Fixes what the failing checks found, on the pull request's own branch, and pushes the commits (C4). The checks and
   * their logs are read from GitHub now. It runs only when asked: nothing here starts a fix by itself (A5).
   */
  async startFixChecks(workItemId: string): Promise<StartResult> {
    const { store, forge } = this.d;
    if (!store.getWorkItem(workItemId)) return { ok: false, error: 'That work item no longer exists.' };
    const prRef = this.prRef(workItemId);
    if (!prRef) return { ok: false, error: 'This work item has no pull request yet.' };
    if (!forge.checks) return { ok: false, error: 'Checks cannot be read from this code host.' };
    if (store.runsForWorkItem(workItemId).some((r) => r.status === 'running')) return { ok: false, error: 'Another run is working on this item. Wait for it to finish.' };
    if (!this.guard.tryAcquire(workItemId, 'fix_checks')) return { ok: false, error: 'The checks are already being fixed for this pull request.' };
    const fail = (error: string): StartResult => { this.guard.release(workItemId, 'fix_checks'); return { ok: false, error }; };

    const mode = resolvePermissionMode(this.d.wantedMode ?? 'bypassPermissions', this.d.allowedModes);
    if ('refused' in mode) return fail(mode.refused);

    const pr = await forge.getPullRequest(prRef);
    if (pr.kind === 'absent') return fail(`Pull request ${prKey(prRef)} was not found.`);
    if (pr.kind === 'unavailable') return fail(`Could not reach the code host to read ${prKey(prRef)}${pr.error ? `: ${pr.error}` : ''}.`);
    if (pr.value.state !== 'open') return fail(`The pull request is ${pr.value.state}, so there is no branch to fix.`);
    const checks = await forge.checks(prRef);
    if (checks.kind !== 'found') return fail('Could not read the checks. Try again.');
    const failing = checks.value.failing;
    if (!failing.length) return fail(checks.value.state === 'pending' ? 'No check has failed so far. Some are still running.' : 'No check is failing now.');
    const head = pr.value.headBranch;
    const logs = await Promise.all(failing.map(async (c) => {
      const log = await forge.checkLog?.(prRef, c);
      return { ...c, ...(log?.kind === 'found' && log.value.trim() ? { log: failureExcerpt(log.value) } : {}) };
    }));

    const runId = newId('run', this.now());
    const ws = await this.d.workspace.prepare({ runId, kind: 'fix_checks', repo: prRef.repo, continueBranch: head });
    if (!ws.ok) return fail(ws.error);
    store.insertRun({ id: runId, workItemId, kind: 'fix_checks', status: 'running', startedAt: this.now().toISOString(), repo: prRef.repo, branch: head, checkoutPath: ws.cwd, brief: `Fix ${failing.length} failing check${failing.length === 1 ? '' : 's'} on ${prKey(prRef)}` });
    this.d.onChange?.();

    const prompt = buildPrompt({ kind: 'fix_checks', prUrl: prRef.url, branch: head, baseBranch: pr.value.baseBranch, failing: logs });
    const handle = this.launch({ runId, workItemId, kind: 'fix_checks', prompt, cwd: ws.cwd, permissionMode: mode.mode, streamPath: this.d.streamPath(runId) });
    this.handles.set(runId, handle);

    const notes = [...ws.notes, ...(mode.note ? [mode.note] : [])];
    const done = handle.done.then(async (r) => {
      const finishedAt = this.now().toISOString();
      if (r.startError) { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt, findings: r.startError, findingsCapturedAt: finishedAt }); return; }
      store.updateRun(runId, {
        ...outcomePatch({ ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), signalled: r.signalled, events: r.events }, finishedAt),
        ...(r.effectiveCwd ? { checkoutPath: r.effectiveCwd } : {}),
      });
      if (store.getRun(runId)?.status !== 'complete') return;
      const say = (findings: string): void => { store.updateRun(runId, { findings, findingsCapturedAt: this.now().toISOString() }); };
      if (!this.d.workspace.publish) return say('This workspace cannot publish, so the changes stay local.');
      const pub = await this.d.workspace.publish({ repo: prRef.repo, cwd: ws.cwd, branch: head, continueBranch: head });
      if (!pub.ok) return say(pub.error);
      say(serializeFixes(parseFixes(r.finalMessage, failing.map((c) => c.name), { commits: pub.commits, ...(pub.files ? { files: pub.files } : {}) })));
    }).catch((e: unknown) => {
      try { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt: this.now().toISOString(), findings: `Bookkeeping failed: ${(e as Error).message}` }); } catch { /* store gone */ }
    }).finally(() => this.ended(runId, workItemId, 'fix_checks'));

    return { ok: true, runId, workItemId, notes, done };
  }

  /**
   * Brings the pull request's branch up to date with its base when they conflict: merges the freshly fetched base in,
   * has the agent resolve what git could not, and pushes the merge commit to the branch. Never rebases, never forces,
   * never touches the base. What was decided about each file is kept on the run, for the person to read.
   */
  async startResolveConflicts(workItemId: string): Promise<StartResult> {
    const { store, forge } = this.d;
    if (!store.getWorkItem(workItemId)) return { ok: false, error: 'That work item no longer exists.' };
    const prRef = this.prRef(workItemId);
    if (!prRef) return { ok: false, error: 'This work item has no pull request yet.' };
    if (store.runsForWorkItem(workItemId).some((r) => r.status === 'running')) return { ok: false, error: 'Another run is working on this item. Wait for it to finish.' };
    if (!this.guard.tryAcquire(workItemId, 'resolve_conflicts')) return { ok: false, error: 'Conflicts are already being resolved for this pull request.' };
    const fail = (error: string): StartResult => { this.guard.release(workItemId, 'resolve_conflicts'); return { ok: false, error }; };

    const mode = resolvePermissionMode(this.d.wantedMode ?? 'bypassPermissions', this.d.allowedModes);
    if ('refused' in mode) return fail(mode.refused);

    const pr = await forge.getPullRequest(prRef);
    if (pr.kind === 'absent') return fail(`Pull request ${prKey(prRef)} was not found.`);
    if (pr.kind === 'unavailable') return fail(`Could not reach the code host to read ${prKey(prRef)}${pr.error ? `: ${pr.error}` : ''}.`);
    if (pr.value.state !== 'open') return fail(`The pull request is ${pr.value.state}, so there is nothing to bring up to date.`);
    if (pr.value.mergeable === 'mergeable') return fail('GitHub says this pull request has no conflicts.');
    const head = pr.value.headBranch;
    const base = pr.value.baseBranch;

    const runId = newId('run', this.now());
    const ws = await this.d.workspace.prepare({ runId, kind: 'resolve_conflicts', repo: prRef.repo, continueBranch: head, mergeBase: base });
    if (!ws.ok) return fail(ws.error);
    if (!ws.merge || ws.merge.state === 'up_to_date') return fail(`The branch already has the latest ${base}, so there is nothing to merge. GitHub may still be recalculating; check again in a minute.`);
    const conflicts = ws.merge.state === 'conflicts' ? ws.merge.conflicts : [];
    store.insertRun({ id: runId, workItemId, kind: 'resolve_conflicts', status: 'running', startedAt: this.now().toISOString(), repo: prRef.repo, branch: head, checkoutPath: ws.cwd, brief: `Resolve conflicts with ${base} on ${prKey(prRef)}` });
    this.d.onChange?.();

    const notes = [...ws.notes, ...(mode.note ? [mode.note] : [])];
    const finish = async (r: { finalMessage?: string } | undefined): Promise<void> => {
      const say = (findings: string): void => { store.updateRun(runId, { findings, findingsCapturedAt: this.now().toISOString() }); };
      if (!this.d.workspace.publish) return say('This workspace cannot publish, so the merge stays local.');
      // Pushed to the pull request's own branch only, fast-forward. A merge left half done, or with markers in it, is refused.
      const pub = await this.d.workspace.publish({ repo: prRef.repo, cwd: ws.cwd, branch: head, continueBranch: head, ...(conflicts.length ? { verifyResolved: conflicts } : {}) });
      if (!pub.ok) return say(pub.error);
      if (pub.commits === 0) return say(`The run ended without a merge commit, so nothing was pushed and ${base} is still not merged in.${r?.finalMessage ? ' The agent said it stopped: see the run log.' : ''}`);
      const res = conflicts.length ? parseResolution(r?.finalMessage, conflicts) : { conflicted: [], files: [], unsure: [], checks: 'The merge needed no hand work.', clean: true };
      say(serializeResolution(res));
    };

    let done: Promise<void>;
    if (!conflicts.length) {
      // Git merged it by itself: no agent, nothing to decide.
      done = finish(undefined).then(() => { store.updateRun(runId, { status: 'complete', finishedAt: this.now().toISOString() }); });
    } else {
      const prompt = buildPrompt({ kind: 'resolve_conflicts', prUrl: prRef.url, branch: head, baseBranch: base, files: conflicts });
      const handle = this.launch({ runId, workItemId, kind: 'resolve_conflicts', prompt, cwd: ws.cwd, permissionMode: mode.mode, streamPath: this.d.streamPath(runId) });
      this.handles.set(runId, handle);
      done = handle.done.then(async (r) => {
        const finishedAt = this.now().toISOString();
        if (r.startError) { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt, findings: r.startError, findingsCapturedAt: finishedAt }); return; }
        store.updateRun(runId, {
          ...outcomePatch({ ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), signalled: r.signalled, events: r.events }, finishedAt),
          ...(r.effectiveCwd ? { checkoutPath: r.effectiveCwd } : {}),
        });
        if (store.getRun(runId)?.status !== 'complete') return;
        await finish(r);
      });
    }
    done = done.catch((e: unknown) => {
      try { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt: this.now().toISOString(), findings: `Bookkeeping failed: ${(e as Error).message}` }); } catch { /* store gone */ }
    }).finally(() => this.ended(runId, workItemId, 'resolve_conflicts'));

    return { ok: true, runId, workItemId, notes, done };
  }

  importIssue(ref: IssueRef): ReturnType<RunService['importTicket']> { return this.importTicket({ provider: GITHUB, key: issueKey(ref), url: ref.url }); }

  /**
   * Reads an issue or ticket, and files it as a work item. Idempotent: the same ticket is one work item (A5).
   * `look` is for opening it without taking it on: a new one stays out of the inbox, and one already here stays where it is.
   */
  async importTicket(ref: TicketRef, opts: { look?: boolean } = {}): Promise<{ ok: true; workItemId: string; existed: boolean } | { ok: false; error: string }> {
    const { store, tickets } = this.d;
    if (!tickets) return { ok: false, error: 'No ticket source is connected.' };
    const existing = store.findWorkItemByTicket(ref.provider, ref.key);
    const known = (w: WorkItem) => {
      if (w.hidden && !opts.look) { store.setHidden(w.id, false); this.d.onChange?.(); }
      return { ok: true as const, workItemId: w.id, existed: !w.hidden };
    };
    if (existing) return known(existing);
    let ticket;
    try { ticket = await tickets.getTicket(ref.key); } catch (e) { return { ok: false, error: `Could not read ${ref.key}: ${(e as Error).message}` }; }
    if (!ticket) return { ok: false, error: `${ref.key} was not found, or you do not have access to it.` };
    // A Jira ticket that moved project still answers to its old key. It is filed under the one it has now, once.
    const key = ref.provider === JIRA ? ticket.key : ref.key;
    const moved = store.findWorkItemByTicket(ref.provider, key);
    if (moved) return known(moved);
    const url = ref.url ?? ticket.url;
    const id = newId('wi', this.now());
    store.createWorkItem({ id, title: ticket.title, ticket: { provider: ref.provider, key, ...(url ? { url } : {}) }, createdAt: this.now().toISOString(), ...(opts.look ? { hidden: true } : {}) });
    this.d.onChange?.();
    return { ok: true, workItemId: id, existed: false };
  }

  /**
   * Implements the work item's ticket on its own branch, then pushes and opens a DRAFT pull request (C1).
   * `repo` is where to build a Jira ticket, which does not say; a GitHub issue is always built in its own repository.
   */
  async startBuild(workItemId: string, opts: { repo?: string } = {}): Promise<StartResult> { return this.build(workItemId, opts); }

  /** Picks up the last build where it stopped: a new run, on the same branch and in the same checkout (A2). */
  async continueBuild(workItemId: string): Promise<StartResult> {
    const from = buildToContinue(this.d.store.runsForWorkItem(workItemId));
    if (!from) return { ok: false, error: 'There is no unfinished build to continue.' };
    return this.build(workItemId, { repo: from.repo, from });
  }

  private async build(workItemId: string, opts: { repo?: string; from?: ReturnType<typeof buildToContinue> }): Promise<StartResult> {
    const { store, tickets, forge } = this.d;
    const item = store.getWorkItem(workItemId);
    if (!item?.ticket || !isIssueItem(item)) return { ok: false, error: 'This work item has no issue or ticket to build from.' };
    if (!tickets) return { ok: false, error: 'No ticket source is connected.' };
    const key = item.ticket.key;
    const target = buildTarget(item.ticket);
    if (!target) return { ok: false, error: `Unrecognised ticket key ${key}.` };
    const { from } = opts;
    const repo = from?.repo ?? target.repo ?? opts.repo;
    if (!repo) return { ok: false, error: `Choose the repository to build ${key} in.` };
    if (item.planState === 'awaiting_approval') return { ok: false, error: 'A plan for this ticket is waiting for your approval.' };
    if (!this.guard.tryAcquire(workItemId, 'implement')) return { ok: false, error: 'A build is already running for this ticket.' };
    const fail = (error: string): StartResult => { this.guard.release(workItemId, 'implement'); return { ok: false, error }; };

    const mode = resolvePermissionMode(this.d.wantedMode ?? 'bypassPermissions', this.d.allowedModes);
    if ('refused' in mode) return fail(mode.refused);

    let ticket;
    try { ticket = await tickets.getTicket(key); } catch (e) { return fail(`Could not read ${key}: ${(e as Error).message}`); }
    if (!ticket) return fail(`${key} was not found, or you do not have access to it.`);

    // A branch from an earlier build still holding unreviewed work is not ours to overwrite.
    const priorOpen = store.runsForWorkItem(workItemId).find((r) => r.kind === 'implement' && r.prUrl);
    if (priorOpen) return fail(`A pull request is already open for this ticket (${priorOpen.prUrl}).`);

    // Approval belongs to the work item, so it still holds when the first build of the plan failed (B3).
    const plan = item.planState === 'approved' ? this.planOf(workItemId)?.plan : undefined;
    const runId = newId('run', this.now());
    const ws = await this.d.workspace.prepare({ runId, kind: 'implement', repo, ...(from ? { existing: { cwd: from.checkoutPath, branch: from.branch } } : { branch: branchFor(target.id, ticket.title) }) });
    if (!ws.ok) return fail(ws.error);
    const branch = from?.branch ?? ws.branch ?? branchFor(target.id, ticket.title);
    const base = ws.baseBranch ?? 'main';

    store.insertRun({ id: runId, workItemId, kind: 'implement', status: 'running', startedAt: this.now().toISOString(), repo, branch, checkoutPath: ws.cwd, brief: `${from ? 'Continue' : 'Build'} ${key}` });
    this.d.onChange?.();

    const prompt = buildPrompt({ kind: 'implement', ticket: { key, title: ticket.title, description: ticket.description }, mode: 'auto', planState: item.planState, ...(plan ? { plan } : {}), ...(from ? { continuing: from.findings?.trim() ? { lastMessage: from.findings.trim() } : {} } : {}), baseBranch: base, branch });
    const handle = this.launch({ runId, workItemId, kind: 'implement', prompt, cwd: ws.cwd, permissionMode: mode.mode, streamPath: this.d.streamPath(runId) });
    this.handles.set(runId, handle);

    const notes = [...ws.notes, ...(mode.note ? [mode.note] : [])];
    const done = handle.done.then(async (r) => {
      const finishedAt = this.now().toISOString();
      if (r.startError) { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt, findings: r.startError, findingsCapturedAt: finishedAt }); return; }
      store.updateRun(runId, {
        ...outcomePatch({ ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), signalled: r.signalled, events: r.events }, finishedAt),
        ...(r.effectiveCwd ? { checkoutPath: r.effectiveCwd } : {}),
      });
      if (store.getRun(runId)?.status !== 'complete') return;
      if (this.stopForPlan(workItemId, runId, r.finalMessage, finishedAt)) { await this.d.workspace.discard?.({ repo, cwd: ws.cwd, branch }); return; }
      await this.publishBuild(runId, { repo, cwd: ws.cwd, branch, base, ticket: target.pr, title: ticket.title, message: r.finalMessage });
    }).catch((e: unknown) => {
      try { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt: this.now().toISOString(), findings: `Bookkeeping failed: ${(e as Error).message}` }); } catch { /* store gone */ }
    }).finally(() => this.ended(runId, workItemId, 'implement'));

    return { ok: true, runId, workItemId, notes, done };
  }

  /**
   * Reads the code and proposes clearer text for the ticket (F5). Changes nothing, here or in the tracker. With a
   * proposal already there, the new one starts from it and from what the person decided, and replaces it once it is filed.
   */
  async startRefine(workItemId: string, opts: { repo?: string; /** What the readiness checks found missing. */ gaps?: string[]; decisions?: Decision[]; note?: string } = {}): Promise<StartResult> {
    const prior = refinementView(this.d.store.draftsForWorkItem(workItemId))?.content;
    const decisions = decided(prior?.decisions, opts.decisions);
    const note = opts.note?.trim();
    return this.startProposal(workItemId, 'refine', opts.repo, async (ticket) => ({
      prompt: (baseBranch) => buildPrompt({
        kind: 'refine', ticket, baseBranch, decisions,
        ...(opts.gaps?.length ? { gaps: opts.gaps } : {}), ...(prior ? { priorProposal: refinementWithSources(prior) } : {}), ...(note ? { note } : {}),
      }),
      file: (runId, message, at) => this.fileRefinement(workItemId, runId, message, at, decisions, ticket.description),
    }));
  }

  /**
   * Reads the code and proposes smaller tickets to cut this one into (F6). Creates none of them: the person chooses
   * which, and agrees to it, afterwards.
   */
  async startSplit(workItemId: string, opts: { repo?: string; decisions?: Decision[]; note?: string } = {}): Promise<StartResult> {
    const prior = splitView(this.d.store.draftsForWorkItem(workItemId))?.content;
    const decisions = decided(prior?.decisions, opts.decisions);
    const note = opts.note?.trim();
    return this.startProposal(workItemId, 'decompose', opts.repo, async (ticket, tickets) => {
      let existing: string[];
      try {
        // Asked before the run and not after it, so nobody waits for a split that cannot be created.
        const no = await tickets.whyNoSubtasks(ticket.key);
        if (no) return { error: no };
        existing = await tickets.listSubtaskTitles(ticket.key);
      } catch (e) { return { error: `Could not read which subtasks ${ticket.key} has: ${(e as Error).message}` }; }
      return {
        prompt: (baseBranch) => buildPrompt({ kind: 'decompose', ticket, baseBranch, existing, decisions, ...(prior ? { priorProposal: splitForRun(prior) } : {}), ...(note ? { note } : {}) }),
        file: (runId, message, at) => this.fileSplit(workItemId, runId, message, at, decisions, { description: ticket.description, existing }),
      };
    });
  }

  /**
   * Reads the code and answers the question the ticket asks (F2). Changes nothing; the person decides whether the
   * answer goes on the ticket. A follow-up starts from the last answer and replaces it (F4).
   */
  async startSpike(workItemId: string, opts: { repo?: string; decisions?: Decision[]; note?: string } = {}): Promise<StartResult> {
    const prior = findingsView(this.d.store.draftsForWorkItem(workItemId))?.content;
    const decisions = decided(prior?.decisions, opts.decisions);
    const note = opts.note?.trim();
    return this.startProposal(workItemId, 'spike', opts.repo, async (ticket) => ({
      prompt: (baseBranch) => buildPrompt({ kind: 'spike', ticket, baseBranch, decisions, ...(prior ? { priorFindings: findingsForRun(prior) } : {}), ...(note ? { followUp: note } : {}) }),
      file: (runId, message, at) => this.fileFindings(workItemId, runId, message, at, decisions, note),
    }));
  }

  /** A run that reads the code and leaves a proposal about a ticket for the person, changing nothing (F1). */
  private async startProposal(
    workItemId: string, kind: 'refine' | 'decompose' | 'spike', chosenRepo: string | undefined,
    plan: (ticket: TicketText, tickets: TicketProvider) => Promise<{ prompt: (baseBranch: string) => string; file: (runId: string, message: string | undefined, at: string) => void } | { error: string }>,
  ): Promise<StartResult> {
    const { store, tickets } = this.d;
    const item = store.getWorkItem(workItemId);
    if (!item?.ticket || !isIssueItem(item)) return { ok: false, error: `This work item has no issue or ticket to ${WORDS[kind].verb}.` };
    if (!tickets) return { ok: false, error: 'No ticket source is connected.' };
    const key = item.ticket.key;
    const repo = buildTarget(item.ticket)?.repo ?? chosenRepo;
    if (!repo) return { ok: false, error: `Choose the repository ${key} is about.` };
    if (store.runsForWorkItem(workItemId).some((r) => r.status === 'running')) return { ok: false, error: 'Another run is working on this item. Wait for it to finish.' };
    if (!this.guard.tryAcquire(workItemId, kind)) return { ok: false, error: `This ticket is already being ${WORDS[kind].doing}.` };
    const fail = (error: string): StartResult => { this.guard.release(workItemId, kind); return { ok: false, error }; };

    const mode = resolvePermissionMode(this.d.wantedMode ?? 'bypassPermissions', this.d.allowedModes);
    if ('refused' in mode) return fail(mode.refused);
    let ticket;
    try { ticket = await tickets.getTicket(key); } catch (e) { return fail(`Could not read ${key}: ${(e as Error).message}`); }
    if (!ticket) return fail(`${key} was not found, or you do not have access to it.`);

    const work = await plan({ key, title: ticket.title, description: ticket.description }, tickets);
    if ('error' in work) return fail(work.error);

    const runId = newId('run', this.now());
    const ws = await this.d.workspace.prepare({ runId, kind, repo });
    if (!ws.ok) return fail(ws.error);
    store.insertRun({ id: runId, workItemId, kind, status: 'running', startedAt: this.now().toISOString(), repo, checkoutPath: ws.cwd, brief: `${WORDS[kind].brief} ${key}` });
    this.d.onChange?.();

    const handle = this.launch({ runId, workItemId, kind, prompt: work.prompt(ws.baseBranch ?? 'main'), cwd: ws.cwd, permissionMode: mode.mode, streamPath: this.d.streamPath(runId) });
    this.handles.set(runId, handle);

    const notes = [...ws.notes, ...(mode.note ? [mode.note] : [])];
    const done = handle.done.then((r) => {
      const finishedAt = this.now().toISOString();
      if (r.startError) { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt, findings: r.startError, findingsCapturedAt: finishedAt }); return; }
      store.updateRun(runId, outcomePatch({ ...(r.exitCode !== undefined ? { exitCode: r.exitCode } : {}), signalled: r.signalled, events: r.events }, finishedAt));
      if (store.getRun(runId)?.status === 'complete') work.file(runId, r.finalMessage, finishedAt);
    }).catch((e: unknown) => {
      try { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt: this.now().toISOString(), findings: `Bookkeeping failed: ${(e as Error).message}` }); } catch { /* store gone */ }
    }).finally(() => this.ended(runId, workItemId, kind));

    return { ok: true, runId, workItemId, notes, done };
  }

  /** Files the proposal a refinement ended with. It replaces the earlier one; a run that proposed nothing replaces nothing. */
  private fileRefinement(workItemId: string, runId: string, message: string | undefined, at: string, decisions: Decision[], description?: string): void {
    const { store } = this.d;
    const content = parseRefinement(message, decisions);
    if (!content) return;
    for (const d of store.draftsForWorkItem(workItemId)) if (d.kind === 'ticket_text' && d.status !== 'discarded') store.setDraftStatus(d.id, 'discarded');
    store.insertDraft({ id: newId('dr', this.now()), workItemId, runId, kind: 'ticket_text', body: serializeRefinement({ ...content, ...(description !== undefined ? { basedOn: { description } } : {}) }), status: 'draft', createdAt: at });
  }

  /** Files what a spike found, in place of the earlier findings. */
  private fileFindings(workItemId: string, runId: string, message: string | undefined, at: string, decisions: Decision[], asked?: string): void {
    const { store } = this.d;
    const content = parseFindings(message, decisions, asked);
    if (!content) return;
    for (const d of store.draftsForWorkItem(workItemId)) if (d.kind === 'note' && d.status !== 'discarded') store.setDraftStatus(d.id, 'discarded');
    store.insertDraft({ id: newId('dr', this.now()), workItemId, runId, kind: 'note', body: JSON.stringify(content), status: 'draft', createdAt: at });
  }

  /** Files the split a run ended with, in place of the earlier one. */
  private fileSplit(workItemId: string, runId: string, message: string | undefined, at: string, decisions: Decision[], basedOn?: { description: string; existing: string[] }): void {
    const { store } = this.d;
    const content = parseSplit(message, decisions);
    if (!content) return;
    for (const d of store.draftsForWorkItem(workItemId)) if (d.kind === 'subtasks' && d.status !== 'discarded') store.setDraftStatus(d.id, 'discarded');
    store.insertDraft({ id: newId('dr', this.now()), workItemId, runId, kind: 'subtasks', body: JSON.stringify({ ...content, ...(basedOn ? { basedOn } : {}) }), status: 'draft', createdAt: at });
  }

  /** The newest plan a build of this work item stopped with, and the run that wrote it. */
  planOf(workItemId: string): { run: Run; plan: BuildPlan } | undefined {
    for (const run of [...this.d.store.runsForWorkItem(workItemId)].reverse()) {
      const plan = run.kind === 'implement' ? readPlan(run.findings) : undefined;
      if (plan) return { run, plan };
    }
    return undefined;
  }

  /** Files a plan the build ended with, if it did. Such a run is never published, whatever else it left behind. */
  private stopForPlan(workItemId: string, runId: string, message: string | undefined, at: string): boolean {
    const plan = parsePlan(message);
    if (!plan) return false;
    this.d.store.updateRun(runId, { status: 'blocked', findings: serializePlan(plan), findingsCapturedAt: at });
    this.d.store.setPlanState(workItemId, 'awaiting_approval');
    return true;
  }

  /** Approves the waiting plan, with anything the person wants done differently, and builds it. */
  async approvePlan(workItemId: string, note?: string): Promise<StartResult> {
    const { store } = this.d;
    const waiting = store.getWorkItem(workItemId)?.planState === 'awaiting_approval' ? this.planOf(workItemId) : undefined;
    if (!waiting) return { ok: false, error: 'There is no plan waiting for your approval.' };
    const added = note?.trim();
    if (added) store.updateRun(waiting.run.id, { findings: serializePlan({ ...waiting.plan, note: added }) });
    store.setPlanState(workItemId, 'approved');
    this.d.onChange?.();
    return this.startBuild(workItemId, waiting.run.repo ? { repo: waiting.run.repo } : {});
  }

  /** Turns the waiting plan down. Nothing is built, and the next build starts from the ticket alone. */
  dismissPlan(workItemId: string): void {
    if (this.d.store.getWorkItem(workItemId)?.planState !== 'awaiting_approval') return;
    this.d.store.setPlanState(workItemId, 'none');
    this.d.onChange?.();
  }

  /**
   * Pushes a finished build's branch and opens its DRAFT pull request. Safe to repeat: an empty branch opens
   * nothing, a pull request that already exists for the branch is adopted, and a push of pushed work is a no-op.
   */
  private async publishBuild(runId: string, p: { repo: string; cwd: string; branch: string; base?: string; ticket: PrTicket; title: string; /** The agent's closing message, which may carry its description of the change. */ message?: string }): Promise<void> {
    const { store, forge } = this.d;
    const say = (findings: string): void => { store.updateRun(runId, { findings, findingsCapturedAt: this.now().toISOString() }); };
    if (!this.d.workspace.publish) return say('This workspace cannot publish, so the branch stays local.');
    const pub = await this.d.workspace.publish({ repo: p.repo, cwd: p.cwd, branch: p.branch });
    if (!pub.ok) return say(pub.error);
    if (pub.commits === 0) return say('The run finished without committing any changes, so no pull request was opened.');
    const found = await forge.findPullRequestByBranch(p.repo, p.branch);
    if (found.kind === 'found' && found.value.state === 'open') {
      store.updateRun(runId, { prUrl: found.value.url, effectiveRepo: p.repo, effectiveBranch: p.branch, findings: '' });
      return;
    }
    const body = renderPrBody({ ...p.ticket, title: p.title, ...(parseAgentPr(p.message) ? { agent: parseAgentPr(p.message)! } : {}), ...(pub.facts ? { facts: pub.facts } : {}) });
    const opened = await forge.openPullRequest(p.repo, { head: p.branch, base: pub.base ?? p.base ?? 'main', title: p.title, body });
    if (!opened.ok) return say(`Pushed ${p.branch}, but could not open the pull request: ${opened.error}`);
    store.updateRun(runId, { prUrl: opened.ref.url, effectiveRepo: p.repo, effectiveBranch: p.branch, findings: '' });
  }

  /** For a build that finished and pushed but whose pull request did not open: tries the publish step again, without rebuilding. */
  async retryPullRequest(workItemId: string): Promise<{ ok: true; url: string } | { ok: false; error: string }> {
    const { store, tickets } = this.d;
    const item = store.getWorkItem(workItemId);
    if (!item?.ticket || !isIssueItem(item)) return { ok: false, error: 'This work item has no issue to open a pull request for.' };
    const run = [...store.runsForWorkItem(workItemId)].reverse().find((r) => r.kind === 'implement' && r.status === 'complete' && (r.effectiveBranch ?? r.branch) && r.checkoutPath);
    if (!run) return { ok: false, error: 'There is no finished build to open a pull request from.' };
    if (run.prUrl) return { ok: true, url: run.prUrl };
    if (!tickets) return { ok: false, error: 'No ticket source is connected.' };
    const target = buildTarget(item.ticket);
    if (!target || !run.repo) return { ok: false, error: `Unrecognised ticket key ${item.ticket.key}.` };
    if (!this.guard.tryAcquire(workItemId, 'implement')) return { ok: false, error: 'A build is running for this ticket.' };
    try {
      let ticket;
      try { ticket = await tickets.getTicket(item.ticket.key); } catch (e) { return { ok: false, error: `Could not read ${item.ticket.key}: ${(e as Error).message}` }; }
      if (!ticket) return { ok: false, error: `${item.ticket.key} was not found, or you do not have access to it.` };
      await this.publishBuild(run.id, { repo: run.repo, cwd: run.checkoutPath!, branch: (run.effectiveBranch ?? run.branch)!, ticket: target.pr, title: ticket.title });
      const after = store.getRun(run.id);
      return after?.prUrl ? { ok: true, url: after.prUrl } : { ok: false, error: after?.findings || 'The pull request did not open.' };
    } finally { this.guard.release(workItemId, 'implement'); this.d.onChange?.(); }
  }

  /** Startup (A4): a run still marked running that this process does not own is settled from what it recorded. */
  settleOrphans(readStream: (path: string) => string | undefined): number {
    let n = 0;
    for (const run of this.d.store.listRuns({ status: 'running' })) {
      if (this.handles.has(run.id)) continue;
      const text = readStream(this.d.streamPath(run.id));
      const events = text ? parseStream(text) : [];
      const finishedAt = this.now().toISOString();
      const patch = closingResult(events) ? outcomePatch({ events }, finishedAt) : {};
      // No closing event and no live process: it died with the app.
      this.d.store.updateRun(run.id, Object.keys(patch).length ? patch : { status: 'failed', reason: 'crashed', finishedAt });
      if (run.kind === 'refine' && patch.status === 'complete') this.fileRefinement(run.workItemId, run.id, closingResult(events)?.text, finishedAt, refinementView(this.d.store.draftsForWorkItem(run.workItemId))?.content.decisions ?? []);
      if (run.kind === 'spike' && patch.status === 'complete') this.fileFindings(run.workItemId, run.id, closingResult(events)?.text, finishedAt, findingsView(this.d.store.draftsForWorkItem(run.workItemId))?.content.decisions ?? []);
      if (run.kind === 'decompose' && patch.status === 'complete') this.fileSplit(run.workItemId, run.id, closingResult(events)?.text, finishedAt, splitView(this.d.store.draftsForWorkItem(run.workItemId))?.content.decisions ?? []);
      if (run.kind === 'implement' && patch.status === 'complete') this.stopForPlan(run.workItemId, run.id, closingResult(events)?.text, finishedAt);
      n++;
    }
    if (n) this.d.onChange?.();
    return n;
  }
}

export type { WorkItem };
