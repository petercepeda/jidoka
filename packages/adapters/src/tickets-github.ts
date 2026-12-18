import { ORIGINAL_HEADING, alreadyWritten, keptText, sameText, stripProposalHeadings, type BacklogQuery, type IssueSummary, type ReplaceGuard, type Ticket, type TicketProvider, type TicketType, type WriteResult } from '@jidoka/core';
import type { Exec } from './exec.js';

const NOT_FOUND = /could not resolve to an? (issue|repository)|not found|HTTP 404/i;
const FIELDS = 'number,title,body,state,labels,assignees,url';

interface RawIssue { number: number; title: string; body?: string | null; state: string; labels?: { name: string }[]; assignees?: { login: string }[]; url: string }

const split = (key: string): { repo: string; number: number } | undefined => {
  const m = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(key.trim());
  return m ? { repo: m[1]!, number: Number(m[2]) } : undefined;
};

function typeOf(labels: string[]): TicketType {
  const l = labels.map((x) => x.toLowerCase());
  if (l.some((x) => /\bbug\b/.test(x))) return 'bug';
  if (l.some((x) => /\bspike\b/.test(x))) return 'spike';
  if (l.some((x) => /\bepic\b/.test(x))) return 'epic';
  if (l.some((x) => /\b(feature|enhancement|story)\b/.test(x))) return 'story';
  return 'task';
}

/** GitHub Issues through the `gh` CLI. Keys look like "owner/repo#12". */
export class GitHubIssues implements TicketProvider {
  readonly id = 'github';
  constructor(private readonly gh: Exec) {}

  private toTicket(repo: string, r: RawIssue): Ticket {
    const labels = (r.labels ?? []).map((x) => x.name);
    const assignee = r.assignees?.[0]?.login;
    return {
      key: `${repo}#${r.number}`, title: r.title, description: r.body ?? '', type: typeOf(labels),
      status: r.state.toLowerCase() === 'open' ? 'open' : 'closed',
      ...(assignee ? { assignee } : {}),
      components: [], labels, links: [],
      // GitHub issues carry no priority, estimate, parent or components of their own, so those checks are skipped, not failed (G3).
      fetched: ['labels', 'assignee'],
      url: r.url,
    };
  }

  /** A failed lookup throws: "could not ask" must never read as "no such issue". */
  async getTicket(key: string): Promise<Ticket | undefined> {
    const k = split(key);
    if (!k) return undefined;
    const r = await this.gh(['issue', 'view', String(k.number), '--repo', k.repo, '--json', FIELDS]);
    if (r.code !== 0) {
      if (NOT_FOUND.test(r.stderr)) return undefined;
      throw new Error(r.stderr.trim().slice(0, 300) || 'gh failed');
    }
    return this.toTicket(k.repo, JSON.parse(r.stdout) as RawIssue);
  }

  async searchBacklog(q: BacklogQuery): Promise<Ticket[]> {
    if (!q.project || !/^[\w.-]+\/[\w.-]+$/.test(q.project)) throw new Error('A GitHub backlog search needs a project like "owner/repo".');
    const args = ['issue', 'list', '--repo', q.project, '--state', 'open', '--limit', String(q.limit ?? 50), '--json', FIELDS];
    if (q.raw?.trim()) args.push('--search', q.raw.trim());
    const r = await this.gh(args);
    if (r.code !== 0) throw new Error(r.stderr.trim().slice(0, 300) || 'gh failed');
    return (JSON.parse(r.stdout) as RawIssue[]).map((i) => this.toTicket(q.project!, i));
  }

  /** Open issues for choosing one from a list. A failed lookup throws: an empty list must mean "none". */
  async listOpenIssues(repo: string, limit = 50): Promise<IssueSummary[]> {
    if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error(`"${repo}" is not a repository name.`);
    const r = await this.gh(['issue', 'list', '--repo', repo, '--state', 'open', '--limit', String(limit), '--json', 'number,title,url,labels,author,updatedAt']);
    if (r.code !== 0) throw new Error(r.stderr.trim().slice(0, 300) || 'gh failed');
    return (JSON.parse(r.stdout) as { number: number; title: string; url: string; labels?: { name: string }[]; author?: { login?: string } | null; updatedAt?: string }[]).map((i) => ({
      number: i.number, title: i.title, url: i.url, labels: (i.labels ?? []).map((l) => l.name),
      ...(i.author?.login ? { author: i.author.login } : {}), ...(i.updatedAt ? { updatedAt: i.updatedAt } : {}),
    }));
  }

  private fail(stderr: string): WriteResult { return { ok: false, error: stderr.trim().slice(0, 300) || 'gh failed' }; }

  async addComment(key: string, markdown: string): Promise<WriteResult> {
    const k = split(key);
    if (!k) return { ok: false, error: `Unrecognised issue ${key}.` };
    const r = await this.gh(['issue', 'comment', String(k.number), '--repo', k.repo, '--body-file', '-'], { input: markdown });
    return r.code === 0 ? { ok: true } : this.fail(r.stderr);
  }

  async hasComment(key: string, markdown: string): Promise<boolean> {
    const k = split(key);
    if (!k) throw new Error(`Unrecognised issue ${key}.`);
    const r = await this.gh(['issue', 'view', String(k.number), '--repo', k.repo, '--json', 'comments']);
    if (r.code !== 0) throw new Error(r.stderr.trim().slice(0, 300) || 'gh failed');
    return ((JSON.parse(r.stdout) as { comments?: { body?: string }[] }).comments ?? []).some((c) => sameText(c.body ?? '', markdown));
  }

  asStored(_key: string, markdown: string): string { return stripProposalHeadings(markdown); }

  /** Keeps what it overwrites (H2): the old text moves under "Original description". */
  async replaceDescription(key: string, markdown: string, guard: ReplaceGuard): Promise<WriteResult> {
    const k = split(key);
    if (!k) return { ok: false, error: `Unrecognised issue ${key}.` };
    const cur = await this.gh(['issue', 'view', String(k.number), '--repo', k.repo, '--json', 'body']);
    if (cur.code !== 0) return this.fail(cur.stderr); // cannot preserve the original, so do not overwrite
    const now = String((JSON.parse(cur.stdout) as { body?: string | null }).body ?? '');
    const next = stripProposalHeadings(markdown);
    if (alreadyWritten(now, next)) return { ok: true };
    if (!sameText(now, guard.expect)) return { ok: false, error: 'The issue was changed meanwhile.', changed: true };
    const old = keptText(now, guard.replaces);
    const body = [next, old && `## ${ORIGINAL_HEADING}\n\n${old}`].filter(Boolean).join('\n\n');
    const r = await this.gh(['issue', 'edit', String(k.number), '--repo', k.repo, '--body-file', '-'], { input: body });
    return r.code === 0 ? { ok: true } : this.fail(r.stderr);
  }

  /** GitHub has no subtasks here, so a child is an issue whose body says "Part of #N". */
  async listSubtaskTitles(key: string): Promise<string[]> {
    const k = split(key);
    if (!k) return [];
    const list = ['issue', 'list', '--repo', k.repo, '--state', 'all', '--limit', '100', '--json', 'title,body'];
    const marker = new RegExp(`Part of #${k.number}(?!\\d)`);
    const titles = new Set<string>();
    // Search finds old ones but takes a while to learn of a new one; the plain list has the newest at once. With search
    // alone, trying again right after a failure would create the same issues twice.
    for (const args of [[...list, '--search', `"Part of #${k.number}" in:body`], list]) {
      const r = await this.gh(args);
      if (r.code !== 0) throw new Error(r.stderr.trim().slice(0, 300) || 'gh failed'); // a failed lookup must not look like "none yet" (H3)
      for (const i of JSON.parse(r.stdout) as { title: string; body?: string | null }[]) if (marker.test(i.body ?? '')) titles.add(i.title);
    }
    return [...titles];
  }

  async whyNoSubtasks(): Promise<string | undefined> { return undefined; }

  async createSubtask(parentKey: string, title: string, markdown: string): Promise<WriteResult> {
    const k = split(parentKey);
    if (!k) return { ok: false, error: `Unrecognised issue ${parentKey}.` };
    const body = `${markdown.trim()}\n\nPart of #${k.number}`;
    const r = await this.gh(['issue', 'create', '--repo', k.repo, '--title', title, '--body-file', '-'], { input: body });
    if (r.code !== 0) return this.fail(r.stderr);
    const url = r.stdout.trim().split(/\s+/).pop() ?? '';
    const n = /\/issues\/(\d+)$/.exec(url)?.[1];
    return { ok: true, ...(n ? { id: `${k.repo}#${n}` } : {}) };
  }
}
