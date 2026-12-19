import { DatabaseSync } from 'node:sqlite';
import type { PrWatch } from './pr-watch.js';
import type { Draft, DraftKind, DraftStatus, PlanState, Run, RunKind, RunStatus, TicketRef, Usage, WorkItem, OutcomeReason } from './model.js';

/**
 * Persistence for the model. One local SQLite file (or ":memory:" in tests).
 * Every write goes through a transaction; readers get plain objects.
 */
export interface Store {
  transaction<T>(fn: () => T): T;
  createWorkItem(input: { id: string; title: string; ticket?: TicketRef; planState?: PlanState; createdAt: string; hidden?: boolean }): WorkItem;
  getWorkItem(id: string): WorkItem | undefined;
  findWorkItemByTicket(provider: string, key: string): WorkItem | undefined;
  listWorkItems(): WorkItem[];
  setPlanState(id: string, state: PlanState): void;
  /** Takes a work item out of the inbox, or puts it back. Nothing about it is deleted. */
  setHidden(id: string, hidden: boolean): void;

  /** Work on an item belongs in the inbox, so this also brings back a hidden one. */
  insertRun(run: Run): void;
  updateRun(id: string, patch: Partial<Omit<Run, 'id' | 'workItemId'>>): Run;
  getRun(id: string): Run | undefined;
  runsForWorkItem(workItemId: string): Run[];
  listRuns(filter?: { status?: RunStatus }): Run[];

  insertDraft(draft: Draft): void;
  setDraftStatus(id: string, status: DraftStatus): void;
  /** Keeps a person's edits. Only a draft still waiting on them can be edited. */
  updateDraftBody(id: string, body: string): void;
  getDraft(id: string): Draft | undefined;
  draftsForWorkItem(workItemId: string): Draft[];

  /** The last look at each work item's pull request. */
  listPrWatches(): PrWatch[];
  savePrWatch(w: PrWatch): void;

  close(): void;
}

const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE work_items (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    ticket_provider TEXT,
    ticket_key TEXT,
    ticket_url TEXT,
    plan_state TEXT NOT NULL DEFAULT 'none',
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX work_items_ticket ON work_items(ticket_provider, ticket_key)
    WHERE ticket_provider IS NOT NULL;

  CREATE TABLE runs (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    kind TEXT NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    exit_code INTEGER,
    repo TEXT,
    branch TEXT,
    effective_repo TEXT,
    effective_branch TEXT,
    checkout_path TEXT,
    cost_usd REAL,
    tokens_in INTEGER,
    tokens_out INTEGER,
    turns INTEGER,
    findings TEXT,
    findings_captured_at TEXT,
    brief TEXT
  );
  CREATE INDEX runs_work_item ON runs(work_item_id, started_at);

  CREATE TABLE drafts (
    id TEXT PRIMARY KEY,
    work_item_id TEXT NOT NULL REFERENCES work_items(id),
    run_id TEXT,
    kind TEXT NOT NULL,
    body TEXT NOT NULL,
    status TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX drafts_work_item ON drafts(work_item_id, created_at);
  `,
  // 2: the pull request a build run opened
  `ALTER TABLE runs ADD COLUMN pr_url TEXT;`,
  // 3: when the person last opened a run in the history
  `ALTER TABLE runs ADD COLUMN opened_at TEXT;`,
  // 4: the last look at each work item's pull request, as JSON: it is only ever read and replaced whole
  `CREATE TABLE pr_watches (work_item_id TEXT PRIMARY KEY REFERENCES work_items(id), body TEXT NOT NULL);`,
  // 5: clear the sample work older versions could load. Only that feature ever used the provider 'demo', and it gave its
  // rows these fixed ids, where real ones are generated. An item that anything else hangs off is kept whole.
  `
  CREATE TEMP TABLE sample_items AS SELECT id FROM work_items w
    WHERE ticket_provider = 'demo' AND id IN ('w1','w2','w3','w4','w5','w6','w7')
      AND NOT EXISTS (SELECT 1 FROM runs WHERE work_item_id = w.id AND id NOT IN ('r1','r2','r3','r4','r5','r6','r7','r8','r9'))
      AND NOT EXISTS (SELECT 1 FROM drafts WHERE work_item_id = w.id AND id NOT IN ('d1','d2'));
  DELETE FROM pr_watches WHERE work_item_id IN (SELECT id FROM sample_items);
  DELETE FROM drafts WHERE work_item_id IN (SELECT id FROM sample_items);
  DELETE FROM runs WHERE work_item_id IN (SELECT id FROM sample_items);
  DELETE FROM work_items WHERE id IN (SELECT id FROM sample_items);
  DROP TABLE sample_items;
  `,
  // 6: work items that are kept but not in the inbox
  `ALTER TABLE work_items ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;`,
];

type Row = Record<string, unknown>;
const s = (v: unknown): string | undefined => (v === null || v === undefined ? undefined : String(v));
const n = (v: unknown): number | undefined => (v === null || v === undefined ? undefined : Number(v));

function workItemFrom(r: Row): WorkItem {
  const item: WorkItem = {
    id: String(r.id),
    title: String(r.title),
    planState: String(r.plan_state) as PlanState,
    createdAt: String(r.created_at),
  };
  if (r.hidden) item.hidden = true;
  if (r.ticket_provider) {
    item.ticket = { provider: String(r.ticket_provider), key: String(r.ticket_key) };
    const url = s(r.ticket_url);
    if (url) item.ticket.url = url;
  }
  return item;
}

function runFrom(r: Row): Run {
  const run: Run = {
    id: String(r.id),
    workItemId: String(r.work_item_id),
    kind: String(r.kind) as RunKind,
    status: String(r.status) as RunStatus,
    startedAt: String(r.started_at),
  };
  const set = <K extends keyof Run>(k: K, v: Run[K] | undefined) => { if (v !== undefined) run[k] = v; };
  set('reason', s(r.reason) as OutcomeReason | undefined);
  set('finishedAt', s(r.finished_at));
  set('exitCode', n(r.exit_code));
  set('repo', s(r.repo));
  set('branch', s(r.branch));
  set('effectiveRepo', s(r.effective_repo));
  set('effectiveBranch', s(r.effective_branch));
  set('checkoutPath', s(r.checkout_path));
  set('findings', s(r.findings));
  set('findingsCapturedAt', s(r.findings_captured_at));
  set('brief', s(r.brief));
  set('prUrl', s(r.pr_url));
  set('openedAt', s(r.opened_at));
  // Usage is absent unless a run recorded something. Zero is a claim; absence is honest (A4).
  const usage: Usage = {};
  if (r.cost_usd !== null && r.cost_usd !== undefined) usage.costUsd = Number(r.cost_usd);
  if (r.tokens_in !== null && r.tokens_in !== undefined) usage.tokensIn = Number(r.tokens_in);
  if (r.tokens_out !== null && r.tokens_out !== undefined) usage.tokensOut = Number(r.tokens_out);
  if (r.turns !== null && r.turns !== undefined) usage.turns = Number(r.turns);
  if (Object.keys(usage).length > 0) run.usage = usage;
  return run;
}

function draftFrom(r: Row): Draft {
  const d: Draft = {
    id: String(r.id),
    workItemId: String(r.work_item_id),
    kind: String(r.kind) as DraftKind,
    body: String(r.body),
    status: String(r.status) as DraftStatus,
    createdAt: String(r.created_at),
  };
  const runId = s(r.run_id);
  if (runId) d.runId = runId;
  return d;
}

const RUN_COLUMNS: Record<string, string> = {
  status: 'status', reason: 'reason', finishedAt: 'finished_at', exitCode: 'exit_code',
  repo: 'repo', branch: 'branch', effectiveRepo: 'effective_repo', effectiveBranch: 'effective_branch',
  checkoutPath: 'checkout_path', findings: 'findings', findingsCapturedAt: 'findings_captured_at',
  brief: 'brief', kind: 'kind', startedAt: 'started_at', prUrl: 'pr_url', openedAt: 'opened_at',
};

export class SqliteStore implements Store {
  private readonly db: DatabaseSync;
  private depth = 0;

  private constructor(db: DatabaseSync) {
    this.db = db;
  }

  /** Open (creating if needed) a store. Pass ":memory:" for tests. */
  static open(path: string): SqliteStore {
    const db = new DatabaseSync(path);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    const store = new SqliteStore(db);
    store.migrate();
    return store;
  }

  private migrate(): void {
    this.db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
    const row = this.db.prepare('SELECT MAX(version) AS v FROM schema_version').get() as Row;
    let current = Number(row.v ?? 0);
    while (current < MIGRATIONS.length) {
      const sql = MIGRATIONS[current]!;
      this.transaction(() => {
        this.db.exec(sql);
        this.db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(current + 1);
      });
      current += 1;
    }
  }

  transaction<T>(fn: () => T): T {
    // Nested calls join the outer transaction.
    if (this.depth > 0) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.depth = 1;
    try {
      const out = fn();
      this.db.exec('COMMIT');
      return out;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    } finally {
      this.depth = 0;
    }
  }

  createWorkItem(input: { id: string; title: string; ticket?: TicketRef; planState?: PlanState; createdAt: string; hidden?: boolean }): WorkItem {
    return this.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO work_items (id, title, ticket_provider, ticket_key, ticket_url, plan_state, created_at, hidden)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.id, input.title,
          input.ticket?.provider ?? null, input.ticket?.key ?? null, input.ticket?.url ?? null,
          input.planState ?? 'none', input.createdAt, input.hidden ? 1 : 0,
        );
      return this.getWorkItem(input.id)!;
    });
  }

  getWorkItem(id: string): WorkItem | undefined {
    const r = this.db.prepare('SELECT * FROM work_items WHERE id = ?').get(id) as Row | undefined;
    return r ? workItemFrom(r) : undefined;
  }

  findWorkItemByTicket(provider: string, key: string): WorkItem | undefined {
    const r = this.db
      .prepare('SELECT * FROM work_items WHERE ticket_provider = ? AND ticket_key = ?')
      .get(provider, key) as Row | undefined;
    return r ? workItemFrom(r) : undefined;
  }

  listWorkItems(): WorkItem[] {
    return (this.db.prepare('SELECT * FROM work_items ORDER BY created_at DESC, id DESC').all() as Row[]).map(workItemFrom);
  }

  setPlanState(id: string, state: PlanState): void {
    this.transaction(() => {
      this.db.prepare('UPDATE work_items SET plan_state = ? WHERE id = ?').run(state, id);
    });
  }

  setHidden(id: string, hidden: boolean): void {
    this.transaction(() => {
      this.db.prepare('UPDATE work_items SET hidden = ? WHERE id = ?').run(hidden ? 1 : 0, id);
    });
  }

  insertRun(run: Run): void {
    this.transaction(() => {
      this.setHidden(run.workItemId, false);
      this.db
        .prepare(
          `INSERT INTO runs (id, work_item_id, kind, status, reason, started_at, finished_at, exit_code,
             repo, branch, effective_repo, effective_branch, checkout_path,
             cost_usd, tokens_in, tokens_out, turns, findings, findings_captured_at, brief, pr_url, opened_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          run.id, run.workItemId, run.kind, run.status, run.reason ?? null, run.startedAt,
          run.finishedAt ?? null, run.exitCode ?? null, run.repo ?? null, run.branch ?? null,
          run.effectiveRepo ?? null, run.effectiveBranch ?? null, run.checkoutPath ?? null,
          run.usage?.costUsd ?? null, run.usage?.tokensIn ?? null, run.usage?.tokensOut ?? null,
          run.usage?.turns ?? null, run.findings ?? null, run.findingsCapturedAt ?? null, run.brief ?? null, run.prUrl ?? null, run.openedAt ?? null,
        );
    });
  }

  updateRun(id: string, patch: Partial<Omit<Run, 'id' | 'workItemId'>>): Run {
    return this.transaction(() => {
      const sets: string[] = [];
      const values: (string | number | null)[] = [];
      for (const [key, value] of Object.entries(patch)) {
        if (key === 'usage') continue;
        const col = RUN_COLUMNS[key];
        if (!col) throw new Error(`updateRun: unknown field "${key}"`);
        sets.push(`${col} = ?`);
        values.push((value as string | number | undefined) ?? null);
      }
      if (patch.usage) {
        sets.push('cost_usd = ?', 'tokens_in = ?', 'tokens_out = ?', 'turns = ?');
        values.push(patch.usage.costUsd ?? null, patch.usage.tokensIn ?? null, patch.usage.tokensOut ?? null, patch.usage.turns ?? null);
      }
      if (sets.length > 0) {
        this.db.prepare(`UPDATE runs SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
      }
      const updated = this.getRun(id);
      if (!updated) throw new Error(`updateRun: no run "${id}"`);
      return updated;
    });
  }

  getRun(id: string): Run | undefined {
    const r = this.db.prepare('SELECT * FROM runs WHERE id = ?').get(id) as Row | undefined;
    return r ? runFrom(r) : undefined;
  }

  runsForWorkItem(workItemId: string): Run[] {
    return (this.db
      .prepare('SELECT * FROM runs WHERE work_item_id = ? ORDER BY started_at ASC, id ASC')
      .all(workItemId) as Row[]).map(runFrom);
  }

  listRuns(filter?: { status?: RunStatus }): Run[] {
    const rows = filter?.status
      ? (this.db.prepare('SELECT * FROM runs WHERE status = ? ORDER BY started_at ASC, id ASC').all(filter.status) as Row[])
      : (this.db.prepare('SELECT * FROM runs ORDER BY started_at ASC, id ASC').all() as Row[]);
    return rows.map(runFrom);
  }

  insertDraft(draft: Draft): void {
    this.transaction(() => {
      this.db
        .prepare('INSERT INTO drafts (id, work_item_id, run_id, kind, body, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(draft.id, draft.workItemId, draft.runId ?? null, draft.kind, draft.body, draft.status, draft.createdAt);
    });
  }

  setDraftStatus(id: string, status: DraftStatus): void {
    this.transaction(() => {
      this.db.prepare('UPDATE drafts SET status = ? WHERE id = ?').run(status, id);
    });
  }

  updateDraftBody(id: string, body: string): void {
    this.transaction(() => {
      this.db.prepare("UPDATE drafts SET body = ? WHERE id = ? AND status = 'draft'").run(body, id);
    });
  }

  getDraft(id: string): Draft | undefined {
    const r = this.db.prepare('SELECT * FROM drafts WHERE id = ?').get(id) as Row | undefined;
    return r ? draftFrom(r) : undefined;
  }

  draftsForWorkItem(workItemId: string): Draft[] {
    return (this.db
      .prepare('SELECT * FROM drafts WHERE work_item_id = ? ORDER BY created_at ASC, id ASC')
      .all(workItemId) as Row[]).map(draftFrom);
  }

  listPrWatches(): PrWatch[] {
    return (this.db.prepare('SELECT body FROM pr_watches').all() as Row[]).map((r) => JSON.parse(String(r.body)) as PrWatch);
  }

  savePrWatch(w: PrWatch): void {
    this.transaction(() => {
      this.db.prepare('INSERT INTO pr_watches (work_item_id, body) VALUES (?, ?) ON CONFLICT (work_item_id) DO UPDATE SET body = excluded.body').run(w.workItemId, JSON.stringify(w));
    });
  }

  close(): void {
    this.db.close();
  }
}
