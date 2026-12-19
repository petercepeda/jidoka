import {
  ORIGINAL_HEADING, alreadyWritten, sameText, stripProposalHeadings,
  type BacklogQuery, type ReplaceGuard, type Ticket, type TicketField, type TicketLink, type TicketProvider, type TicketType, type WriteResult,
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

/** Why Jira said no, in words. Its own messages when it gave any; never a page of HTML. */
function explain(status: number, json: any, text: string): string {
  const own = [...(Array.isArray(json?.errorMessages) ? json.errorMessages : []), ...Object.values(json?.errors ?? {})].filter((x) => typeof x === 'string').join(' ');
  if (status === 401) return 'the email and API token were not accepted';
  if (status >= 300 && status < 400) return 'it answered with a redirect, so check the site address';
  return own.slice(0, 300) || (/^\s*</.test(text) ? 'it answered with a web page instead of data' : text.slice(0, 300)) || 'no reason given';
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
    return { status: res.status, json, text: res.ok ? text : explain(res.status, json, text) };
  }

  /**
   * Jira Cloud treats a rejected token as an anonymous visitor on some endpoints: a ticket is "not found" and a
   * search is empty. So before either is believed, check that the sign-in still works.
   */
  private async confirmSignedIn(): Promise<void> {
    const me = await this.call('GET', '/rest/api/3/myself');
    if (me.status === 401 || me.status === 403) throw new JiraError(me.status, `Jira ${me.status}: ${me.text}`);
  }

  /** For the Test button: signs in, then checks that the configured projects and estimate field exist. Never throws. */
  async checkConnection(projectKeys: readonly string[] = []): Promise<{ ok: boolean; detail: string }> {
    try {
      const me = await this.call('GET', '/rest/api/3/myself');
      if (me.status === 404) return { ok: false, detail: 'There is no Jira at this address. Check the site address.' };
      if (me.status !== 200 || !me.json) return { ok: false, detail: `Jira ${me.status}: ${me.status === 200 ? 'it answered with a web page instead of data' : me.text}` };
      const who = `Signed in as ${me.json.displayName ?? this.cfg.email}`;
      for (const projectKey of projectKeys) {
        const p = await this.call('GET', `/rest/api/3/project/${encodeURIComponent(projectKey)}`);
        if (p.status === 404) return { ok: false, detail: `${who}, but project ${projectKey} was not found or you do not have access to it.` };
        if (p.status !== 200) return { ok: false, detail: `${who}, but project ${projectKey} could not be read. Jira ${p.status}: ${p.text}` };
      }
      if (this.cfg.estimateField) {
        const f = await this.call('GET', '/rest/api/3/field');
        if (f.status !== 200 || !Array.isArray(f.json)) return { ok: false, detail: `${who}, but the fields could not be read. Jira ${f.status}: ${f.text.slice(0, 300)}` };
        if (!f.json.some((x: any) => x?.id === this.cfg.estimateField)) return { ok: false, detail: `${who}, but there is no field ${this.cfg.estimateField}.` };
      }
      return { ok: true, detail: projectKeys.length ? `${who} · can read ${projectKeys.join(', ')}` : who };
    } catch (e) { return { ok: false, detail: (e as Error).message }; }
  }

  /**
   * The site's own number fields, which is what an estimate is kept in. Jira shows people only their names, and two can share one,
   * so the id comes along. The ones named like an estimate come first; choosing stays the person's.
   */
  async estimateFields(): Promise<{ id: string; name: string; likely: boolean }[]> {
    await this.confirmSignedIn(); // an anonymous visitor gets a shorter list, not an error
    const r = await this.call('GET', '/rest/api/3/field');
    if (r.status !== 200 || !Array.isArray(r.json)) throw new JiraError(r.status, `Jira ${r.status}: ${r.status === 200 ? 'it answered with something that is not a list of fields' : r.text}`);
    return r.json
      .filter((f: any) => /^customfield_\d+$/.test(f?.id ?? '') && f.schema?.type === 'number')
      .map((f: any) => ({ id: String(f.id), name: String(f.name ?? f.id), likely: /\bpoints?\b|estimat/i.test(f.name ?? '') }))
      .sort((a: { name: string; likely: boolean }, b: { name: string; likely: boolean }) => Number(b.likely) - Number(a.likely) || a.name.localeCompare(b.name));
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
    if (r.status === 404) { await this.confirmSignedIn(); return undefined; }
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
    if (!Array.isArray(r.json?.issues)) throw new JiraError(r.status, 'Jira answered the search with something that is not a list of tickets.');
    if (!r.json.issues.length) await this.confirmSignedIn();
    return r.json.issues.map((i: any) => this.toTicket(i));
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

  /** The newest comments, read back the way this adapter writes them, so the same text compares equal. */
  async hasComment(key: string, markdown: string): Promise<boolean> {
    const r = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}/comment?orderBy=-created&maxResults=50`);
    if (r.status < 200 || r.status >= 300) throw new JiraError(r.status, `Jira ${r.status}: ${r.text}`);
    const want = adfToMarkdown(markdownToAdf(markdown));
    return (r.json?.comments ?? []).some((c: any) => sameText(adfToMarkdown(c.body), want));
  }

  asStored(_key: string, markdown: string): string { return adfToMarkdown(markdownToAdf(stripProposalHeadings(markdown))); }

  /** The old description is kept, node for node, under an "Original description" heading (H2). */
  async replaceDescription(key: string, markdown: string, guard: ReplaceGuard): Promise<WriteResult> {
    const body = stripProposalHeadings(markdown);
    const c = this.safe(body);
    if ('error' in c) return { ok: false, error: c.error };
    const cur = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(key)}?fields=description`);
    if (cur.status < 200 || cur.status >= 300) return this.fail(cur); // cannot preserve the original, so do not overwrite
    const old = cur.json?.fields?.description as AdfDoc | string | null | undefined;
    const now = adfToMarkdown(old);
    if (alreadyWritten(now, this.asStored(key, markdown))) return { ok: true };
    if (!sameText(now, guard.expect)) return { ok: false, error: 'The ticket was changed meanwhile.', changed: true };
    let oldNodes: AdfNode[] = old && typeof old === 'object' ? old.content ?? [] : typeof old === 'string' && old.trim() ? markdownToAdf(old).content : [];
    // Our own last text, untouched since, is not an original: keep only what stands below it. Cut as nodes, so nothing is converted.
    const cut = oldNodes.findIndex((n) => n.type === 'heading' && adfToMarkdown({ content: [n] }) === `## ${ORIGINAL_HEADING}`);
    const ours = cut < 0 ? oldNodes : oldNodes.slice(0, cut);
    if (guard.replaces && sameText(adfToMarkdown({ content: ours }), this.asStored(key, guard.replaces))) oldNodes = cut < 0 ? [] : oldNodes.slice(cut + 1);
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

  /**
   * The type a child of this ticket gets: the project's subtask type, found by capability since sites name it
   * differently (H3). Jira takes subtasks only under ordinary tickets. What goes under an epic is a story or a task, and
   * which of them is the team's to decide, so an epic is refused.
   */
  private async subtaskType(parentKey: string): Promise<{ project: string; typeId: string } | { no: string } | { failed: { status: number; text: string } }> {
    const parent = await this.call('GET', `/rest/api/3/issue/${encodeURIComponent(parentKey)}?fields=project,issuetype`);
    if (parent.status < 200 || parent.status >= 300) return { failed: parent };
    const own = parent.json?.fields?.issuetype;
    if (own?.subtask) return { no: `${parentKey} is itself a subtask, and subtasks cannot have subtasks.` };
    if (own?.hierarchyLevel > 0) return { no: `${parentKey} is above ordinary tickets (${own.name ?? 'an epic'}), and Jira does not allow subtasks directly under it. Split one of the tickets inside it instead.` };
    const project = parent.json?.fields?.project?.key;
    const proj = await this.call('GET', `/rest/api/3/project/${encodeURIComponent(project)}`);
    if (proj.status < 200 || proj.status >= 300) return { failed: proj };
    const type = (proj.json?.issueTypes ?? []).find((t: any) => t.subtask);
    return type ? { project, typeId: type.id } : { no: `Project ${project} has no subtask issue type.` };
  }

  async whyNoSubtasks(key: string): Promise<string | undefined> {
    const t = await this.subtaskType(key);
    if ('failed' in t) throw new JiraError(t.failed.status, `Jira ${t.failed.status}: ${t.failed.text}`);
    return 'no' in t ? t.no : undefined;
  }

  async createSubtask(parentKey: string, title: string, markdown: string): Promise<WriteResult> {
    const c = this.safe(markdown);
    if ('error' in c) return { ok: false, error: c.error };
    const t = await this.subtaskType(parentKey);
    if ('failed' in t) return this.fail(t.failed);
    if ('no' in t) return { ok: false, error: t.no };
    const r = await this.call('POST', '/rest/api/3/issue', { fields: { project: { key: t.project }, parent: { key: parentKey }, issuetype: { id: t.typeId }, summary: title, description: c.doc } });
    return r.status >= 200 && r.status < 300 ? { ok: true, id: String(r.json?.key ?? '') } : this.fail(r);
  }
}
