import { branchSyncAction, type BranchSyncAction, type Lookup } from '@jidoka/core';
import type { Exec } from './exec.js';

export interface GitCtx { git: Exec; repoDir: string; appendFile: (path: string, text: string) => Promise<void> }
const run = (c: GitCtx, args: string[]) => c.git(args, { cwd: c.repoDir });

export interface BaseBranch { name: string; how: 'remote-default' | 'common-name' | 'asked-remote' }

/** B1: the base comes from the remote's default, then common names, then by asking the remote. */
export async function resolveBase(c: GitCtx): Promise<BaseBranch | undefined> {
  const head = await run(c, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD']);
  if (head.code === 0 && head.stdout.trim().startsWith('origin/')) return { name: head.stdout.trim().slice(7), how: 'remote-default' };
  for (const n of ['main', 'master', 'develop', 'trunk']) {
    if ((await run(c, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${n}`])).code === 0) return { name: n, how: 'common-name' };
  }
  const shown = await run(c, ['remote', 'show', 'origin']);
  const m = /HEAD branch:\s*(\S+)/.exec(shown.stdout);
  return m && m[1] !== '(unknown)' ? { name: m[1]!, how: 'asked-remote' } : undefined;
}

/**
 * Every file on the remote base branch as last fetched, whatever is checked out. Reads only the clone, so looking at
 * a ticket never waits for the network.
 */
export async function trackedFiles(git: Exec, repoDir: string): Promise<Lookup<string[]>> {
  const base = await resolveBase({ git, repoDir, appendFile: async () => {} });
  if (!base) return { kind: 'unavailable', error: `Could not determine the base branch of ${repoDir}.` };
  const r = await git(['ls-tree', '-r', '-z', '--name-only', `origin/${base.name}`], { cwd: repoDir });
  if (r.code !== 0) return { kind: 'unavailable', error: r.stderr.trim().slice(0, 200) || 'git ls-tree failed' };
  return { kind: 'found', value: r.stdout.split('\0').filter(Boolean) };
}

export interface Prepared { ok: true; startPoint: string; notes: string[] }
export type PrepareResult = Prepared | { ok: false; error: string };

/**
 * Fetch, then cut from the remote base, not from whatever is checked out. Reading runs fall back to what was last fetched and say so (B1).
 * New work (`requireFresh`) does not: it refuses rather than build on an old base, and it says which commit it started from.
 */
export async function prepareBase(c: GitCtx, opts: { requireFresh?: boolean } = {}): Promise<PrepareResult> {
  const notes: string[] = [];
  const f = await run(c, ['fetch', '--prune', 'origin']);
  if (f.code !== 0 && opts.requireFresh) return { ok: false, error: `Could not fetch the latest from GitHub (${f.stderr.trim().slice(0, 120) || 'unknown error'}), so nothing was started. A build on an old base would conflict later. Check your connection and try again.` };
  if (f.code !== 0) notes.push(`Could not fetch (${f.stderr.trim().slice(0, 120) || 'unknown error'}); using the last-fetched state, which may be stale.`);
  const base = await resolveBase(c);
  if (!base) return { ok: false, error: 'Could not determine the base branch.' };
  const ref = `origin/${base.name}`;
  if ((await run(c, ['rev-parse', '--verify', '--quiet', `refs/remotes/${ref}`])).code === 0) {
    if (opts.requireFresh) {
      const sha = await run(c, ['rev-parse', '--short', ref]);
      if (sha.code === 0 && sha.stdout.trim()) notes.push(`Started from the latest ${ref} (${sha.stdout.trim()}).`);
    }
    return { ok: true, startPoint: ref, notes };
  }
  if (opts.requireFresh) return { ok: false, error: `${ref} is not available after fetching, so nothing was started rather than building from whatever is checked out.` };
  notes.push(`${ref} is not available locally; starting from HEAD instead, which may carry unrelated commits.`);
  return { ok: true, startPoint: 'HEAD', notes };
}

/** B4: keep the tool's directory out of the repository through the clone's local exclude file, never a tracked ignore file. */
export async function excludeToolDir(c: GitCtx, dirName: string): Promise<boolean> {
  const p = await run(c, ['rev-parse', '--git-path', 'info/exclude']);
  if (p.code !== 0) return false;
  const path = p.stdout.trim();
  const full = path.startsWith('/') ? path : `${c.repoDir.replace(/\/+$/, '')}/${path}`;
  const existing = await run(c, ['config', '--local', '--get', 'jidoka.excluded']);
  if (existing.stdout.split(',').includes(dirName)) return true;
  await c.appendFile(full, `\n/${dirName}/\n`);
  await run(c, ['config', '--local', 'jidoka.excluded', [existing.stdout.trim(), dirName].filter(Boolean).join(',')]);
  return true;
}

export async function addWorktree(c: GitCtx, o: { path: string; branch: string; startPoint: string }): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await run(c, ['worktree', 'add', '-b', o.branch, o.path, o.startPoint]);
  return r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() || 'git worktree add failed' };
}

/** Prose runs read a detached checkout of the remote base: nothing to commit to, no branch to leave behind (F3). */
export async function addDetachedWorktree(c: GitCtx, path: string, startPoint: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const r = await run(c, ['worktree', 'add', '--detach', path, startPoint]);
  return r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() || 'git worktree add failed' };
}

export interface SyncResult { action: BranchSyncAction; applied: boolean; warning?: string }

/** B2: a continuation lands on the existing branch. Fast-forward only when clean and not checked out elsewhere; never pick a side. */
export async function syncBranch(c: GitCtx, branch: string): Promise<SyncResult> {
  await run(c, ['fetch', 'origin', branch]);
  const counts = await run(c, ['rev-list', '--left-right', '--count', `${branch}...origin/${branch}`]);
  const wt = await run(c, ['worktree', 'list', '--porcelain']);
  const heldByCheckout = wt.stdout.split('\n').includes(`branch refs/heads/${branch}`);
  const [ahead = 0, behind = 0] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
  const action = branchSyncAction({ ahead, behind, heldByCheckout });
  if (action === 'fast_forward') {
    const ff = await run(c, ['fetch', 'origin', `${branch}:${branch}`]); // git refuses anything but a fast-forward here
    return ff.code === 0 ? { action, applied: true } : { action, applied: false, warning: `Could not fast-forward ${branch}: ${ff.stderr.trim().slice(0, 120)}` };
  }
  if (action === 'leave_and_warn') return { action, applied: false, warning: `${branch} has diverged from origin (${ahead} ahead, ${behind} behind); left as is, because picking a side would lose someone's commits.` };
  return { action, applied: false };
}
