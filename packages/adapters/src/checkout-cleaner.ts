import type { Run } from '@jidoka/core';
import type { Exec } from './exec.js';

export interface CheckoutCandidate {
  runId: string;
  /** "owner/name" */
  repo: string;
  /** Absent for detached (review / address-comments) checkouts. */
  branch?: string;
  checkoutPath: string;
  finishedAt: string;
  reason: 'pr_closed' | 'old';
}

export interface CleanupResult {
  removed: number;
  skipped: Array<{ runId: string; checkoutPath: string; reason: string }>;
}

export interface GitCheckoutCleanerConfig {
  repoDirs: Record<string, string>;
  git: Exec;
  folderExists: (p: string) => boolean;
  now?: () => Date;
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

/** True when the worktree is clean and all commits are reachable from some remote; if git cannot tell, returns false. */
async function isSafeToRemove(git: Exec, checkoutPath: string): Promise<boolean> {
  const dirty = await git(['status', '--porcelain'], { cwd: checkoutPath });
  if (dirty.code !== 0) return false;
  if (dirty.stdout.trim()) return false;
  const ahead = await git(['rev-list', '--count', 'HEAD', '--not', '--remotes'], { cwd: checkoutPath });
  if (ahead.code !== 0) return false;
  if (Number(ahead.stdout.trim()) > 0) return false;
  return true;
}

/** A continued build works on in an earlier run's checkout, which then belongs to the newer run. */
export const handedOn = (run: Run, runs: Run[]): boolean =>
  runs.some((r) => r.id !== run.id && r.checkoutPath === run.checkoutPath && (r.status === 'running' || r.startedAt > run.startedAt));

/** Finds and removes stale run checkouts (git worktrees). */
export class GitCheckoutCleaner {
  constructor(private readonly cfg: GitCheckoutCleanerConfig) {}

  private now() {
    return (this.cfg.now ?? (() => new Date()))();
  }

  /**
   * Returns checkouts that are eligible for removal.
   * A checkout qualifies when its run has finished and either the pull request is merged/closed
   * or the run finished more than 7 days ago. Runs that are still running are never included.
   * Checkouts with uncommitted changes or unpushed commits are never included; if git cannot
   * determine the state, the checkout is excluded.
   * A checkout whose folder is already gone is included (it will be pruned quietly on removal).
   */
  async listCandidates(
    runs: Run[],
    /** PR URL → state; lookup by prUrl. Only 'merged' and 'closed' qualify. Missing entry means unknown. */
    prStates: Map<string, 'merged' | 'closed' | 'open'>,
  ): Promise<CheckoutCandidate[]> {
    const candidates: CheckoutCandidate[] = [];
    for (const run of runs) {
      if (run.status === 'running') continue;
      if (!run.checkoutPath || !run.finishedAt || handedOn(run, runs)) continue;

      const ageMs = this.now().getTime() - new Date(run.finishedAt).getTime();
      const prState = run.prUrl ? prStates.get(run.prUrl) : undefined;
      const prClosed = prState === 'merged' || prState === 'closed';
      const isOld = ageMs > SEVEN_DAYS_MS;

      if (!prClosed && !isOld) continue;

      const { checkoutPath, finishedAt } = run;

      // A folder that is already gone passes the safety check automatically.
      if (!this.cfg.folderExists(checkoutPath)) {
        candidates.push(this.candidate(run, checkoutPath, finishedAt, prClosed));
        continue;
      }

      const safe = await isSafeToRemove(this.cfg.git, checkoutPath);
      if (!safe) continue;

      candidates.push(this.candidate(run, checkoutPath, finishedAt, prClosed));
    }
    return candidates;
  }

  private candidate(run: Run, checkoutPath: string, finishedAt: string, prClosed: boolean): CheckoutCandidate {
    return {
      runId: run.id,
      repo: run.repo ?? '',
      ...(run.branch ? { branch: run.branch } : {}),
      checkoutPath,
      finishedAt,
      reason: prClosed ? 'pr_closed' : 'old',
    };
  }

  /**
   * Removes the given checkouts using `git worktree remove`, then prunes all affected clones.
   * A checkout whose folder is already gone is counted as removed and pruned quietly.
   * One failure does not stop the rest.
   */
  async removeCheckouts(candidates: CheckoutCandidate[]): Promise<CleanupResult> {
    let removed = 0;
    const skipped: CleanupResult['skipped'] = [];
    const repoDirsToPrune = new Set<string>();

    for (const c of candidates) {
      const repoDir = this.cfg.repoDirs[c.repo];
      if (!repoDir) {
        skipped.push({ runId: c.runId, checkoutPath: c.checkoutPath, reason: `No local clone configured for ${c.repo}` });
        continue;
      }

      if (!this.cfg.folderExists(c.checkoutPath)) {
        // Folder already gone — just prune the metadata.
        repoDirsToPrune.add(repoDir);
        removed++;
        continue;
      }

      // Re-run the safety check immediately before removal: `git worktree remove`
      // refuses uncommitted changes but silently succeeds on ahead-of-remote trees,
      // which would orphan those commits with no warning.
      const safe = await isSafeToRemove(this.cfg.git, c.checkoutPath);
      if (!safe) {
        skipped.push({ runId: c.runId, checkoutPath: c.checkoutPath, reason: 'unpushed commits or uncommitted changes detected before removal' });
        continue;
      }

      const r = await this.cfg.git(['worktree', 'remove', c.checkoutPath], { cwd: repoDir });
      if (r.code !== 0) {
        skipped.push({ runId: c.runId, checkoutPath: c.checkoutPath, reason: r.stderr.trim() || 'git worktree remove failed' });
        continue;
      }
      repoDirsToPrune.add(repoDir);
      removed++;
    }

    for (const repoDir of repoDirsToPrune) {
      await this.cfg.git(['worktree', 'prune'], { cwd: repoDir });
    }

    return { removed, skipped };
  }
}
