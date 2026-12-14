import type { PullRequestRef, Forge } from './forge.js';
import type { Run, RunKind, WorkItem } from './model.js';
import { newId } from './model.js';
import { RunGuard, resolvePermissionMode, type AgentHandle, type AgentRunner, type PermissionMode } from './agent.js';
import { buildPrompt } from './prompts/build.js';
import { gradeRisk } from './risk/grade.js';
import { resolveSensitiveList } from './risk/policy.js';
import { parseReviewDraft, riskSnapshot, serializeReview } from './review.js';
import { closingResult, outcomePatch, parseStream } from './runs.js';
import type { Store } from './store.js';

export interface WorkspaceRequest {
  runId: string;
  kind: RunKind;
  repo: string;
  /** Read this pull request's head, detached. */
  pullNumber?: number;
}
export type WorkspaceResult = { ok: true; cwd: string; notes: string[] } | { ok: false; error: string };
/** Where a run works. The first implementation is git worktrees; the service does not care. */
export interface Workspace { prepare(req: WorkspaceRequest): Promise<WorkspaceResult> }

export interface RunServiceDeps {
  store: Store;
  runner: AgentRunner;
  workspace: Workspace;
  forge: Pick<Forge, 'getPullRequest' | 'changedFiles' | 'readFileAtBase'>;
  allowedModes: readonly PermissionMode[];
  wantedMode?: PermissionMode;
  streamPath: (runId: string) => string;
  disclosure?: string;
  now?: () => Date;
  /** Called whenever stored state changed, so the UI can refresh. */
  onChange?: () => void;
}

export type StartResult = { ok: true; runId: string; workItemId: string; notes: string[]; done: Promise<void> } | { ok: false; error: string };

const GITHUB = 'github';

/** Accepts a pull request URL or "owner/repo#number". Anything else is not a pull request reference. */
export function parsePullRequestRef(text: string): PullRequestRef | undefined {
  const t = text.trim();
  const url = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/.exec(t);
  const short = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(t);
  const m = url ?? short;
  return m ? { repo: m[1]!, number: Number(m[2]), url: `https://github.com/${m[1]}/pull/${m[2]}` } : undefined;
}
export const prKey = (r: Pick<PullRequestRef, 'repo' | 'number'>) => `${r.repo}#${r.number}`;

/** Starts and settles runs, and turns a finished review run into a draft. One place owns this (A6). */
export class RunService {
  private readonly guard = new RunGuard();
  private readonly handles = new Map<string, AgentHandle>();
  constructor(private readonly d: RunServiceDeps) {}

  private now() { return (this.d.now ?? (() => new Date()))(); }

  /** True while any run is in flight, so a settings change can wait for the next idle moment. */
  busy(): boolean { return this.handles.size > 0; }

  stop(runId: string): boolean {
    const h = this.handles.get(runId);
    h?.stop();
    return !!h;
  }

  /** Reads the pull request, counts the facts, starts a read-only review run, and files its result as a draft. */
  async startReview(prRef: PullRequestRef): Promise<StartResult> {
    const { store, forge } = this.d;
    const key = prKey(prRef);
    const existing = store.findWorkItemByTicket(GITHUB, key);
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

    if (!existing) store.createWorkItem({ id: workItemId, title: pr.value.title, ticket: { provider: GITHUB, key }, createdAt: this.now().toISOString() });
    const run: Run = { id: runId, workItemId, kind: 'review', status: 'running', startedAt: this.now().toISOString(), repo: prRef.repo, branch: pr.value.headBranch, checkoutPath: ws.cwd, brief: `Review of ${key}` };
    store.insertRun(run);
    this.d.onChange?.();

    const prompt = buildPrompt({ kind: 'review', prUrl: prRef.url, risk, baseBranch: pr.value.baseBranch, ...(this.d.disclosure ? { disclosure: this.d.disclosure } : {}) });
    const handle = this.d.runner.start({ runId, workItemId, kind: 'review', prompt, cwd: ws.cwd, permissionMode: mode.mode, streamPath: this.d.streamPath(runId) });
    this.handles.set(runId, handle);

    const notes = [...ws.notes, ...(mode.note ? [mode.note] : [])];
    const done = handle.done.then((r) => {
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
          store.insertDraft({ id: newId('dr', this.now()), workItemId, runId, kind: 'review', body: serializeReview(content), status: 'draft', createdAt: finishedAt });
        }
      }
    }).catch(() => {
      // never leave a run marked running because bookkeeping failed
      try { store.updateRun(runId, { status: 'failed', reason: 'error', finishedAt: this.now().toISOString() }); } catch { /* store gone */ }
    }).finally(() => { this.handles.delete(runId); this.guard.release(workItemId, 'review'); this.d.onChange?.(); });

    return { ok: true, runId, workItemId, notes, done };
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
      n++;
    }
    if (n) this.d.onChange?.();
    return n;
  }
}

export type { WorkItem };
