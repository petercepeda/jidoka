import {
  ORIGINAL_HEADING, stripProposalHeadings,
  type BacklogQuery, type Ticket, type TicketField, type TicketLink, type TicketProvider, type TicketType, type WriteResult,
} from '@jidoka/core';
import { adfToMarkdown, lostWords, markdownToAdf, type AdfDoc, type AdfNode } from './adf.js';

export type HttpFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

export interface JiraConfig {
  /** e.g. https://example.atlassian.net, supplied by the person's settings, never hard-coded. */
  baseUrl: string;
  email: string;
  /** Held by the caller's credential store; this adapter never persists it (I5). */
  token: string;
  fetch: HttpFetch;
  /** Custom field id holding the estimate, if the site uses one. Without it the estimate is "not fetched" (G3). */
  estimateField?: string;
}

const BASE_FIELDS = ['summary', 'description', 'issuetype', 'status', 'priority', 'assignee', 'parent', 'components', 'labels', 'issuelinks', 'subtasks'];

export class JiraError extends Error {
  constructor(readonly status: number, message: string) { super(message); }
}

function typeOf(name: string, subtask: boolean): TicketType {
  const n = name.toLowerCase();
  if (subtask || n.includes('sub-task') || n === 'subtask') return 'subtask';
  for (const t of ['bug', 'story', 'epic', 'spike'] as const) if (n.includes(t)) return t;
  return n.includes('task') ? 'task' : 'other';
}

function linkOf(l: any): TicketLink | undefined {
  const out = l.outwardIssue, inn = l.inwardIssue;
  const other = out ?? inn;
  if (!other?.key) return undefined;
  const phrase = String(out ? l.type?.outward : l.type?.inward).toLowerCase();
  const relation: TicketLink['relation'] =
    phrase.includes('blocked by') ? 'blocked_by' : phrase.includes('block') ? (out ? 'blocks' : 'blocked_by')
    : phrase.includes('duplicat') ? 'duplicates' : 'relates';
  const done = other.fields?.status?.statusCategory?.key === 'done';
  return { relation, key: other.key, ...(other.fields?.status ? { done } : {}) };
}

export class JiraTickets implements TicketProvider {
  readonly id = 'jira';
  constructor(private readonly cfg: JiraConfig) {}

  private async call(method: string, path: string, body?: unknown): Promise<{ status: number; json: any; text: string }> {
    const res = await this.cfg.fetch(this.cfg.baseUrl.replace(/\/+$/, '') + path, {
      method,
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${this.cfg.email}:${this.cfg.token}`).toString('base64'),
        Accept: 'application/json',
        ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let json: any; try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
    return { status: res.status, json, text: res.ok ? text : text.slice(0, 300) };
  }

  private fields(): string[] { return this.cfg.estimateField ? [...BASE_FIELDS, this.cfg.estimateField] : BASE_FIELDS; }

  private toTicket(issue: any): Ticket {
    const f = issue.fields ?? {};
    const links: TicketLink[] = (f.issuelinks ?? []).map(linkOf).filter((x: TicketLink | undefined): x is TicketLink => !!x);
    if (f.parent?.key) links.push({ relation: 'parent', key: f.parent.key });
    for (const s of f.subtasks ?? []) links.push({ relation: 'child', key: s.key, ...(s.fields?.status ? { done: s.fields.status.statusCategory?.key === 'done' } : {}) });
    const fetched: TicketField[] = ['priority', 'assignee', 'parent', 'components', 'labels', 'links'];
    if (this.cfg.estimateField) fetched.push('estimate');
    const est = this.cfg.estimateField ? f[this.cfg.estimateField] : undefined;
    return {
      key: issue.key,
      title: f.summary ?? '',
      description: adfToMarkdown(f.description),
      type: typeOf(f.issuetype?.name ?? '', !!f.issuetype?.subtask),
      ...(f.issuetype?.name ? { typeLabel: f.issuetype.name } : {}),
      ...(f.status?.name ? { status: f.status.name } : {}),
      ...(f.priority?.name ? { priority: f.priority.name } : {}),
      ...(f.assignee?.displayName ? { assignee: f.assignee.displayName } : {}),
      ...(f.parent?.key ? { parentKey: f.parent.key } : {}),
      components: (f.components ?? []).map((c: any) => c.name),
      labels: f.labels ?? [],
      links,
      ...(typeof est === 'number' ? { estimate: est } : {}),
      fetched,
      url: `${this.cfg.baseUrl.replace(/\/+$/, '')}/browse/${issue.key}`,
    };
  }

  /** undefined means the ticket does not exist; any other failure throws, so it is never mistaken for absence. */
  async getTicket(key: string): Promise<Ticket | undefined> {
    const r = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=${this.fields().join(',')}`);
    if (r.status === 404) return undefined;
    if (r.status < 200 || r.status >= 300) throw new JiraError(r.status, `Jira ${r.status}: ${r.text}`);
    return this.toTicket(r.json);
  }

  async searchBacklog(q: BacklogQuery): Promise<Ticket[]> {
    const quote = (s: string) => `"${s.replace(/["\\]/g, '\\$&')}"`;
    const jql = q.raw?.trim()
      ? q.raw
      : [q.project ? `project = ${quote(q.project)}` : '', q.components?.length ? `component in (${q.components.map(quote).join(', ')})` : '', 'statusCategory != Done']
          .filter(Boolean).join(' AND ') + ' ORDER BY rank ASC';
    const r = await this.call('POST', '/rest/api/3/search/jql', { jql, fields: this.fields(), maxResults: Math.min(q.limit ?? 50, 100) });
    if (r.status < 200 || r.status >= 300) throw new JiraError(r.status, `Jira ${r.status}: ${r.text}`);
    return (r.json?.issues ?? []).map((i: any) => this.toTicket(i));
  }

  private fail(r: { status: number; text: string }): WriteResult { return { ok: false, error: `Jira ${r.status}: ${r.text}` }; }
  private safe(md: string): { doc: AdfDoc } | { error: string } {
    const doc = markdownToAdf(md);
    const lost = lostWords(md, doc);
    return lost.length ? { error: `refusing to write: the conversion would drop words (${lost.slice(0, 5).join(', ')})` } : { doc };
  }

  async addComment(key: string, markdown: string): Promise<WriteResult> {
    const c = this.safe(markdown);
    if ('error' in c) return { ok: false, error: c.error };
    const r = await this.call('POST', `/rest/api/3/issue/${encodeURIComponent(key)}/comment`, { body: c.doc });
    return r.status >= 200 && r.status < 300 ? { ok: true, ...(r.json?.id ? { id: String(r.json.id) } : {}) } : this.fail(r);
  }

  /** The old description is kept, node for node, under an "Original description" heading (H2). */
  async replaceDescription(key: string, markdown: string): Promise<WriteResult> {
    const body = stripProposalHeadings(markdown);
    const c = this.safe(body);
    if ('error' in c) return { ok: false, error: c.error };
    const cur = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=description`);
    if (cur.status < 200 || cur.status >= 300) return this.fail(cur); // cannot preserve the original, so do not overwrite
    const old = cur.json?.fields?.description as AdfDoc | string | null | undefined;
    const oldNodes: AdfNode[] = old && typeof old === 'object' ? old.content ?? [] : typeof old === 'string' && old.trim() ? markdownToAdf(old).content : [];
    const content = [...c.doc.content];
    if (oldNodes.length) content.push({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: ORIGINAL_HEADING }] }, ...oldNodes);
    const r = await this.call('PUT', `/rest/api/3/issue/${encodeURIComponent(key)}`, { fields: { description: { type: 'doc', version: 1, content } } });
    return r.status >= 200 && r.status < 300 ? { ok: true } : this.fail(r);
  }

  async listSubtaskTitles(key: string): Promise<string[]> {
    const r = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=subtasks`);
    if (r.status < 200 || r.status >= 300) throw new JiraError(r.status, `Jira ${r.status}: ${r.text}`); // a failed lookup must not look like "none yet"
    return (r.json?.fields?.subtasks ?? []).map((s: any) => String(s.fields?.summary ?? ''));
  }

  /** Looks up the project's subtask type by capability, since sites name it differently (H3). */
  async createSubtask(parentKey: string, title: string, markdown: string): Promise<WriteResult> {
    const c = this.safe(markdown);
    if ('error' in c) return { ok: false, error: c.error };
    const parent = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(parentKey)}?fields=project,issuetype`);
    if (parent.status < 200 || parent.status >= 300) return this.fail(parent);
    if (parent.json?.fields?.issuetype?.subtask) return { ok: false, error: `${parentKey} is itself a subtask; subtasks cannot have subtasks` };
    const projectKey = parent.json?.fields?.project?.key;
    const proj = await this.call('GET', `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
    if (proj.status < 200 || proj.status >= 300) return this.fail(proj);
    const type = (proj.json?.issueTypes ?? []).find((t: any) => t.subtask);
    if (!type) return { ok: false, error: `project ${projectKey} has no subtask issue type` };
    const r = await this.call('POST', '/rest/api/3/issue', { fields: { project: { key: projectKey }, parent: { key: parentKey }, issuetype: { id: type.id }, summary: title, description: c.doc } });
    return r.status >= 200 && r.status < 300 ? { ok: true, id: String(r.json?.key ?? '') } : this.fail(r);
  }
}
