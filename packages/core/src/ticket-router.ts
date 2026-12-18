import { sourceOfKey } from './ticket-keys.js';
import type { BacklogQuery, Ticket, TicketProvider, ReplaceGuard, WriteResult } from './tickets.js';

/**
 * Sends each ticket to the tracker its key belongs to, so Jira and GitHub work side by side. A tracker that is not
 * set up makes lookups throw: "could not ask" must never read as "no such ticket" (G3, I1).
 */
export class TicketRouter implements TicketProvider {
  readonly id = 'router';
  constructor(private readonly p: { github: TicketProvider; jira?: TicketProvider; /** Why there is no Jira, in words for the person. */ jiraMissing?: string }) {}

  private pick(source: 'jira' | 'github' | undefined, what: string): TicketProvider {
    if (source === 'github') return this.p.github;
    if (source === 'jira') {
      if (this.p.jira) return this.p.jira;
      throw new Error(this.p.jiraMissing ?? 'Jira is not set up. Add it in Settings.');
    }
    throw new Error(`${what} is not a Jira key (PROJ-123) or a GitHub issue (owner/repo#12).`);
  }
  private forKey(key: string): TicketProvider { return this.pick(sourceOfKey(key), `"${key}"`); }
  private async write(key: string, fn: (p: TicketProvider) => Promise<WriteResult>): Promise<WriteResult> {
    let p: TicketProvider;
    try { p = this.forKey(key); } catch (e) { return { ok: false, error: (e as Error).message }; }
    return fn(p);
  }

  async getTicket(key: string): Promise<Ticket | undefined> { return this.forKey(key).getTicket(key); }
  /** The project says which tracker to ask: "owner/repo" is GitHub, a bare project key is Jira. */
  async searchBacklog(q: BacklogQuery): Promise<Ticket[]> {
    if (!q.project) throw new Error('Choose a project to list tickets from.');
    return this.pick(q.project.includes('/') ? 'github' : 'jira', `"${q.project}"`).searchBacklog(q);
  }
  asStored(key: string, markdown: string): string { return this.forKey(key).asStored(key, markdown); }
  async listSubtaskTitles(key: string): Promise<string[]> { return this.forKey(key).listSubtaskTitles(key); }
  async whyNoSubtasks(key: string): Promise<string | undefined> { return this.forKey(key).whyNoSubtasks(key); }
  async hasComment(key: string, markdown: string): Promise<boolean> { return this.forKey(key).hasComment(key, markdown); }
  addComment(key: string, markdown: string): Promise<WriteResult> { return this.write(key, (p) => p.addComment(key, markdown)); }
  replaceDescription(key: string, markdown: string, guard: ReplaceGuard): Promise<WriteResult> { return this.write(key, (p) => p.replaceDescription(key, markdown, guard)); }
  createSubtask(parentKey: string, title: string, markdown: string): Promise<WriteResult> { return this.write(parentKey, (p) => p.createSubtask(parentKey, title, markdown)); }
}
