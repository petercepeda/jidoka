import path from 'node:path';
import type { Workspace, WorkspaceRequest, WorkspaceResult } from '@jidoka/core';
import type { Exec } from './exec.js';
import { addDetachedWorktree, excludeToolDir, prepareBase, type GitCtx } from './workspace.js';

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

    if (req.pullNumber !== undefined) {
      // Read what the pull request actually contains: its head, detached, so nothing can be committed to a branch by accident.
      const f = await this.cfg.git(['fetch', 'origin', `pull/${req.pullNumber}/head`], { cwd: repoDir });
      if (f.code !== 0) return { ok: false, error: `Could not fetch pull request ${req.pullNumber}: ${f.stderr.trim().slice(0, 200) || 'git failed'}` };
      const w = await addDetachedWorktree(c, target, 'FETCH_HEAD');
      return w.ok ? { ok: true, cwd: target, notes } : { ok: false, error: w.error };
    }
    const base = await prepareBase(c);
    if (!base.ok) return { ok: false, error: base.error };
    notes.push(...base.notes);
    const w = await addDetachedWorktree(c, target, base.startPoint);
    return w.ok ? { ok: true, cwd: target, notes } : { ok: false, error: w.error };
  }
}
