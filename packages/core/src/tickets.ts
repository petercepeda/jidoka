/**
 * Provider-neutral ticket shape and the interface a tracker adapter implements.
 * Anything specific to one tracker lives in `extras`; core never reads it (design: decision 5).
 */

import { ORIGINAL_HEADING, alreadyWritten, keptText, sameText } from './tickets-ops.js';

export type TicketType = 'story' | 'bug' | 'task' | 'spike' | 'epic' | 'subtask' | 'other';

export interface TicketLink {
  /** What the other ticket is to this one. */
  relation: 'blocks' | 'blocked_by' | 'relates' | 'duplicates' | 'parent' | 'child';
  key: string;
  /** Provider's own done-ness for the other ticket, when known. */
  done?: boolean;
}

export interface Ticket {
  key: string;
  title: string;
  /** Plain text or markdown. Adapters convert from their native rich format without dropping words (H4). */
  description: string;
  type: TicketType;
  /** Provider's own type label, kept for display. */
  typeLabel?: string;
  status?: string;
  priority?: string;
  assignee?: string;
  parentKey?: string;
  components: string[];
  labels: string[];
  links: TicketLink[];
  estimate?: number;
  /**
   * Which optional fields the adapter actually asked its tracker for. A hygiene check that reads a
   * field is judged only if the field is listed here (G3): "the ticket does not say" and "we never
   * asked" are different findings.
   */
  fetched: TicketField[];
  url?: string;
  extras?: Record<string, unknown>;
}

export type TicketField = 'priority' | 'assignee' | 'parent' | 'components' | 'labels' | 'estimate' | 'links';

/** Enough to pick an issue from a list. */
export interface IssueSummary {
  number: number;
  title: string;
  url: string;
  labels: string[];
  author?: string;
  updatedAt?: string;
}

export interface BacklogQuery {
  /** Provider-specific query text, used exactly as written. */
  raw?: string;
  /** Provider-neutral filters an adapter translates. */
  project?: string;
  components?: string[];
  limit?: number;
}

export type WriteResult = { ok: true; id?: string } | { ok: false; error: string; /** The ticket no longer says what the caller read. */ changed?: true };

/** What a description must still say for it to be replaced, and the text Jidoka itself last put there, if any. */
export interface ReplaceGuard { expect: string; replaces?: string }

export interface TicketProvider {
  readonly id: string;
  getTicket(key: string): Promise<Ticket | undefined>;
  searchBacklog(query: BacklogQuery): Promise<Ticket[]>;
  /** The only three writes that exist (H1). Each caller confirms with the person first. */
  addComment(key: string, markdown: string): Promise<WriteResult>;
  /** Whether a recent comment already says this, as it does when a post went through but its answer was lost. Throws when it could not ask. */
  hasComment(key: string, markdown: string): Promise<boolean>;
  /** How this text reads back once the tracker has stored it. A format of its own can change the marks, though never the words. */
  asStored(key: string, markdown: string): string;
  /** Refuses, with `changed`, when the description is no longer what `guard.expect` says. */
  replaceDescription(key: string, markdown: string, guard: ReplaceGuard): Promise<WriteResult>;
  /** Existing child titles let a retry skip what already exists (H3). */
  listSubtaskTitles(key: string): Promise<string[]>;
  /** Why this ticket cannot have subtasks, in words for the person, or undefined when it can. Throws when it could not ask. */
  whyNoSubtasks(key: string): Promise<string | undefined>;
  createSubtask(parentKey: string, title: string, markdown: string): Promise<WriteResult>;
}

/** In-memory provider for tests and for developing the app without a tracker. */
export class FakeTicketProvider implements TicketProvider {
  readonly id = 'fake';
  readonly tickets = new Map<string, Ticket>();
  readonly comments: { key: string; markdown: string }[] = [];
  readonly subtasks = new Map<string, { title: string; markdown: string }[]>();
  /** Make the Nth createSubtask call fail, to test partial failure (H3). */
  failSubtaskAt: number | undefined;
  private createCalls = 0;

  constructor(tickets: Ticket[] = []) {
    for (const t of tickets) this.tickets.set(t.key, t);
  }

  async getTicket(key: string) {
    return this.tickets.get(key);
  }
  asStored(_key: string, markdown: string) { return markdown; }
  async searchBacklog(query: BacklogQuery) {
    const all = [...this.tickets.values()];
    return query.limit ? all.slice(0, query.limit) : all;
  }
  async addComment(key: string, markdown: string): Promise<WriteResult> {
    if (!this.tickets.has(key)) return { ok: false, error: `no ticket ${key}` };
    this.comments.push({ key, markdown });
    return { ok: true };
  }
  async hasComment(key: string, markdown: string) { return this.comments.some((c) => c.key === key && sameText(c.markdown, markdown)); }
  async replaceDescription(key: string, markdown: string, guard: ReplaceGuard): Promise<WriteResult> {
    const t = this.tickets.get(key);
    if (!t) return { ok: false, error: `no ticket ${key}` };
    if (alreadyWritten(t.description, markdown)) return { ok: true };
    if (!sameText(t.description, guard.expect)) return { ok: false, error: 'changed', changed: true };
    const old = keptText(t.description, guard.replaces);
    t.description = old ? `${markdown}\n\n## ${ORIGINAL_HEADING}\n\n${old}` : markdown;
    return { ok: true };
  }
  async whyNoSubtasks(key: string) { return this.tickets.get(key)?.type === 'subtask' ? `${key} is itself a subtask.` : undefined; }
  async listSubtaskTitles(key: string) {
    return (this.subtasks.get(key) ?? []).map((s) => s.title);
  }
  async createSubtask(parentKey: string, title: string, markdown: string): Promise<WriteResult> {
    this.createCalls += 1;
    if (this.failSubtaskAt === this.createCalls) return { ok: false, error: 'simulated failure' };
    const list = this.subtasks.get(parentKey) ?? [];
    list.push({ title, markdown });
    this.subtasks.set(parentKey, list);
    return { ok: true, id: `${parentKey}-sub${list.length}` };
  }
}
