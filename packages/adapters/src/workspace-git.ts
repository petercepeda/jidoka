import path from 'node:path';
import type { MergeState, PublishResult, Workspace, WorkspaceRequest, WorkspaceResult } from '@jidoka/core';
import type { Exec } from './exec.js';
import { addDetachedWorktree, addWorktree, excludeToolDir, prepareBase, resolveBase, type GitCtx } from './workspace.js';

export interface GitWorkspaceConfig {
  /** "owner/name" -> the person's local clone. Jidoka never clones on its own. */
  repoDirs: Record<string, string>;
  /** Where run checkouts live. */
  workRoot: string;
  git: Exec;
  appendFile: (path: string, text: string) => Promise<void>;
}

/** Checkouts as git worktrees of the person's own clones (B1, B4, F3). */
export class GitWorkspace implements Workspace {
  constructor(private readonly cfg: GitWorkspaceConfig) {}

  async prepare(req: WorkspaceRequest): Promise<WorkspaceResult> {
    const repoDir = this.cfg.repoDirs[req.repo];
    if (!repoDir) return { ok: false, error: `No local clone is set up for ${req.repo}. Add it in Settings, under Repositories.` };
    const c: GitCtx = { git: this.cfg.git, repoDir, appendFile: this.cfg.appendFile };
    const target = path.join(this.cfg.workRoot, req.runId);
    const notes: string[] = [];

    const rel = path.relative(repoDir, this.cfg.workRoot);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) await excludeToolDir(c, rel.split(path.sep)[0]!); // B4: local exclude only

    if (req.existing) {
      const { cwd, branch } = req.existing;
      // Asked of git rather than assumed: the folder may have been cleaned up, or used for something else since.
      const on = await this.cfg.git(['symbolic-ref', '--short', 'HEAD'], { cwd });
      if (on.code !== 0 || on.stdout.trim() !== branch) return { ok: false, error: `The checkout of the last build is gone or no longer on ${branch}, so there is nothing to continue. Start over instead.` };
      const base = await resolveBase(c);
      if (!base) return { ok: false, error: 'Could not determine the base branch.' };
      return { ok: true, cwd, notes, branch, baseBranch: base.name };
    }
    if (req.pullNumber !== undefined) {
      // Read what the pull request actually contains: its head, detached, so nothing can be committed to a branch by accident.
      const f = await this.cfg.git(['fetch', 'origin', `pull/${req.pullNumber}/head`], { cwd: repoDir });
      if (f.code !== 0) return { ok: false, error: `Could not fetch pull request ${req.pullNumber}: ${f.stderr.trim().slice(0, 200) || 'git failed'}` };
      const w = await addDetachedWorktree(c, target, 'FETCH_HEAD');
      return w.ok ? { ok: true, cwd: target, notes } : { ok: false, error: w.error };
    }
    if (req.continueBranch) {
      // Add to the pull request's own branch: start at its remote tip, detached, and push HEAD back to it later (never forced).
      const b = req.continueBranch;
      const f = await this.cfg.git(['fetch', 'origin', `+refs/heads/${b}:refs/remotes/origin/${b}`], { cwd: repoDir });
      if (f.code !== 0) return { ok: false, error: `Could not fetch the branch ${b} (is the pull request from a fork?): ${f.stderr.trim().slice(0, 200) || 'git failed'}` };
      const w = await addDetachedWorktree(c, target, `origin/${b}`);
      if (!w.ok) return { ok: false, error: w.error };
      if (!req.mergeBase) return { ok: true, cwd: target, notes, branch: b };
      const m = await this.mergeBase(repoDir, target, req.mergeBase, b);
      return m.ok ? { ok: true, cwd: target, notes, branch: b, merge: m.merge } : { ok: false, error: m.error };
    }
    // New work starts from the latest remote base or not at all; reading runs may fall back to the last fetch.
    const base = await prepareBase(c, { requireFresh: !!req.branch });
    if (!base.ok) return { ok: false, error: base.error };
    notes.push(...base.notes);
    const baseBranch = base.startPoint.startsWith('origin/') ? base.startPoint.slice(7) : undefined;
    if (req.branch) {
      // A branch left by an earlier attempt is never reused or overwritten: take the next free name.
      let branch = req.branch;
      for (let n = 2; (await this.cfg.git(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`], { cwd: repoDir })).code === 0 && n < 50; n++) branch = `${req.branch}-${n}`;
      const b = await addWorktree(c, { path: target, branch, startPoint: base.startPoint });
      if (!b.ok) return { ok: false, error: b.error };
      return { ok: true, cwd: target, notes, branch, ...(baseBranch ? { baseBranch } : {}) };
    }
    const w = await addDetachedWorktree(c, target, base.startPoint);
    return w.ok ? { ok: true, cwd: target, notes, ...(baseBranch ? { baseBranch } : {}) } : { ok: false, error: w.error };
  }

  /** Merges the latest remote base into the checkout. Starting from an old base would only move the conflict, so a failed fetch stops it. */
  private async mergeBase(repoDir: string, cwd: string, base: string, branch: string): Promise<{ ok: true; merge: MergeState } | { ok: false; error: string }> {
    const f = await this.cfg.git(['fetch', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`], { cwd: repoDir });
    if (f.code !== 0) return { ok: false, error: `Could not fetch the latest ${base} from GitHub, so nothing was started: ${f.stderr.trim().slice(0, 200) || 'git failed'}` };
    const r = await this.cfg.git(['merge', '--no-edit', '-m', `Merge ${base} into ${branch}`, `origin/${base}`], { cwd });
    if (r.code === 0) return { ok: true, merge: { state: /already up to date/i.test(r.stdout) ? 'up_to_date' : 'clean' } };
    const u = await this.cfg.git(['diff', '--name-only', '--diff-filter=U'], { cwd });
    const conflicts = u.code === 0 ? u.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
    if (conflicts.length) return { ok: true, merge: { state: 'conflicts', conflicts } };
    await this.cfg.git(['merge', '--abort'], { cwd });
    return { ok: false, error: `The merge of ${base} failed without conflicts to resolve: ${(r.stderr || r.stdout).trim().slice(0, 300) || 'git failed'}` };
  }

  async discard(req: { repo: string; cwd: string; branch: string }): Promise<boolean> {
    const repoDir = this.cfg.repoDirs[req.repo];
    if (!repoDir) return false;
    const base = await resolveBase({ git: this.cfg.git, repoDir, appendFile: this.cfg.appendFile });
    if (!base) return false;
    const ahead = await this.cfg.git(['rev-list', '--count', `origin/${base.name}..refs/heads/${req.branch}`], { cwd: repoDir });
    if (ahead.code !== 0 || ahead.stdout.trim() !== '0') return false; // it holds commits, or that could not be told
    // Without --force git itself refuses when the checkout has changed or untracked files.
    if ((await this.cfg.git(['worktree', 'remove', req.cwd], { cwd: repoDir })).code !== 0) return false;
    return (await this.cfg.git(['branch', '-D', req.branch], { cwd: repoDir })).code === 0;
  }

  /** Refuses a dirty tree (nothing is committed on the person's behalf), counts what the branch adds, and pushes it. */
  async publish(req: { repo: string; cwd: string; branch: string; continueBranch?: string; verifyResolved?: string[] }): Promise<PublishResult> {
    const repoDir = this.cfg.repoDirs[req.repo];
    if (!repoDir) return { ok: false, error: `No local clone is set up for ${req.repo}.` };
    const dirty = await this.cfg.git(['status', '--porcelain'], { cwd: req.cwd });
    if (dirty.code !== 0) return { ok: false, error: `Could not inspect the work: ${dirty.stderr.trim().slice(0, 200)}` };
    if (dirty.stdout.trim()) return { ok: false, error: `The run left uncommitted changes in ${req.cwd}, so nothing was pushed. Look at them, commit what you want, and open the pull request yourself.` };
    if (req.continueBranch) {
      // Commits added on top of the pull request's branch. Pushed fast-forward only: if someone else pushed meanwhile, this is refused.
      const b = req.continueBranch;
      // Counted along the branch's own line, so a merge of the base is one commit, not every commit it brought in.
      const n = await this.cfg.git(['rev-list', '--count', '--first-parent', `origin/${b}..HEAD`], { cwd: req.cwd });
      if (n.code !== 0) return { ok: false, error: `Could not count the new commits: ${n.stderr.trim().slice(0, 200)}` };
      const added = Number(n.stdout.trim());
      if (!added) return { ok: true, commits: 0, notes: [], base: b };
      if (req.verifyResolved?.length) {
        // A leftover marker in a file that was conflicted means the merge was not really finished. Looked for only where git said there was a conflict.
        const left = await this.cfg.git(['grep', '-l', '-E', '^(<<<<<<<|>>>>>>>) ', 'HEAD', '--', ...req.verifyResolved], { cwd: req.cwd });
        if (left.code === 0 && left.stdout.trim()) return { ok: false, error: `Conflict markers are still in ${left.stdout.split(/\r?\n/).filter(Boolean).map((l) => l.replace(/^HEAD:/, '')).join(', ')}, so nothing was pushed.` };
      }
      const names = await this.cfg.git(['diff', '--name-only', `origin/${b}`, 'HEAD'], { cwd: req.cwd }); // before the push moves origin/<branch>
      const pushed = await this.cfg.git(['push', 'origin', `HEAD:refs/heads/${b}`], { cwd: req.cwd });
      if (pushed.code !== 0) return { ok: false, error: `Could not push to ${b}. If someone pushed to it since this run started, run again. ${pushed.stderr.trim().slice(0, 300)}` };
      return { ok: true, commits: added, notes: [], base: b, ...(names.code === 0 ? { files: names.stdout.split(/\r?\n/).filter(Boolean) } : {}) };
    }
    const base = await resolveBase({ git: this.cfg.git, repoDir, appendFile: this.cfg.appendFile });
    if (!base) return { ok: false, error: 'Could not determine the base branch.' };
    const count = await this.cfg.git(['rev-list', '--count', `origin/${base.name}..HEAD`], { cwd: req.cwd });
    if (count.code !== 0) return { ok: false, error: `Could not count the new commits: ${count.stderr.trim().slice(0, 200)}` };
    const commits = Number(count.stdout.trim());
    if (!commits) return { ok: true, commits: 0, notes: [], base: base.name };
    const push = await this.cfg.git(['push', '--set-upstream', 'origin', req.branch], { cwd: req.cwd });
    if (push.code !== 0) return { ok: false, error: `Could not push ${req.branch}: ${push.stderr.trim().slice(0, 300)}` };
    // What can be counted is counted by git, for the description. Failing to count leaves the facts out; it never blocks the push.
    const log = await this.cfg.git(['log', '--format=%s', '--reverse', `origin/${base.name}..HEAD`], { cwd: req.cwd });
    const stat = await this.cfg.git(['diff', '--numstat', `origin/${base.name}...HEAD`], { cwd: req.cwd });
    const facts = log.code === 0 && stat.code === 0 ? {
      commits: log.stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean),
      files: stat.stdout.split(/\r?\n/).filter(Boolean).map((l) => { const [a, d, ...rest] = l.split('\t'); return { path: rest.join('\t'), additions: Number(a) || 0, deletions: Number(d) || 0 }; }).filter((f) => f.path),
    } : undefined;
    return { ok: true, commits, notes: [], base: base.name, ...(facts ? { facts } : {}) };
  }
}
