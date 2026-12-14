import type { Draft, Run, WorkItem } from './model.js';
import type { Store } from './store.js';
import { serializeReview, type ReviewDraftContent } from './review.js';

/** Synthetic sample data, so the app has something to show before it is connected to anything. Times are relative to `now` so it always looks recent. */
export function demoData(now = new Date()): { workItems: WorkItem[]; runs: Run[]; drafts: Draft[] } {
  const at = (minsAgo: number) => new Date(now.getTime() - minsAgo * 60_000).toISOString();
  const wi = (n: number, title: string, minsAgo: number, planState: WorkItem['planState'] = 'none'): WorkItem => ({ id: `w${n}`, title, ticket: { provider: 'demo', key: `DEMO-${100 + n}` }, planState, createdAt: at(minsAgo) });
  const run = (id: string, w: number, kind: Run['kind'], status: Run['status'], minsAgo: number, cost?: number, extra: Partial<Run> = {}): Run => ({
    id, workItemId: `w${w}`, kind, status, startedAt: at(minsAgo), ...(cost !== undefined ? { usage: { costUsd: cost, tokensIn: Math.round(cost * 90_000), tokensOut: Math.round(cost * 9_000), turns: 12 } } : {}), ...extra,
  });
  const workItems = [
    wi(1, 'Add CSV export to the reports page', 300),
    wi(2, 'Retry failed webhook deliveries with backoff', 260, 'awaiting_approval'),
    wi(3, 'Fix timezone drift in the scheduler', 200),
    wi(4, 'Replace the legacy date picker', 150),
    wi(5, 'Investigate slow search on large accounts', 90),
    wi(6, 'Document the import API', 40),
    wi(7, 'Rate-limit the public signup endpoint', 20),
  ];
  const runs = [
    run('r1', 1, 'implement', 'complete', 280, 1.42), run('r2', 1, 'review', 'complete', 120, 0.38),
    run('r3', 2, 'implement', 'blocked', 240, 0.61),
    run('r4', 3, 'implement', 'complete', 190, 2.05), run('r5', 3, 'fix_checks', 'complete', 140, 0.77), run('r6', 3, 'review', 'complete', 60, 0.44),
    run('r7', 4, 'implement', 'failed', 130, 0.9, { reason: 'turn_limit' }),
    run('r8', 5, 'spike', 'running', 3),
    run('r9', 6, 'refine', 'complete', 35, 0.22, { findings: 'Proposed text …', findingsCapturedAt: at(34) }),
  ];
  const csv: ReviewDraftContent = {
    prRef: { repo: 'acme/widgets', number: 412, url: 'https://github.com/acme/widgets/pull/412' },
    prTitle: 'Add CSV export to the reports page',
    overview: {
      whatChanged: 'Adds a CSV download to the reports page. The export streams rows from the existing report query and reuses the page filters, so the file matches what is on screen.',
      parts: [
        { title: 'Export endpoint', summary: 'Builds the file from user-chosen column names and streams it.', files: ['reports/export.ts', 'auth/permissions.ts'], lookFirst: true },
        { title: 'Shared filters', summary: 'Pulls the page filters into a helper both the page and the export use.', files: ['reports/filters.ts'], lookFirst: false },
        { title: 'Tests', summary: 'Covers quoting and delimiter edge cases.', files: ['reports/export.test.ts'], lookFirst: false },
      ],
      unsure: ['That very large reports stream without loading everything into memory.'],
      checkByHand: ['Export a report with over 100k rows and watch memory.'],
    },
    briefing: 'This adds a CSV download to the reports page. The export streams rows from the existing report query and reuses the page filters.\n\nLook first at `reports/export.ts`: it builds the file from user-chosen column names.\n\nRead in the code: the query and filters are shared with the page. Inferred, not confirmed: that very large reports will stream without loading everything into memory. Check by hand: open a report with over 100k rows.',
    summary: 'Solid approach and good test coverage. One thing to settle before approving: spreadsheet formula injection in exported cells.',
    risk: { grade: 'medium', likelihood: 'low', impact: 'medium', facts: { filesChanged: 4, linesChanged: 186, testFilesChanged: 1, sourceFilesChanged: 3 }, reasons: ['touches sensitive paths: reports/export.ts, auth/permissions.ts'], listSource: 'team policy (.jidoka/sensitive-paths on the base branch)' },
    comments: [
      { path: 'reports/export.ts', line: 48, label: 'Blocker', included: true, body: 'Blocker: cell values starting with `=`, `+`, `-` or `@` are written as-is, so a crafted value runs as a formula when opened in a spreadsheet. Prefix those with a single quote.' },
      { path: 'reports/export.ts', line: 71, label: 'Question', included: true, body: 'Question: is the 50k row cap intentional? The ticket does not mention a limit.' },
      { path: 'reports/filters.ts', line: 12, label: 'Nit', included: true, body: 'Nit: this helper could take the filters object directly.' },
      { path: 'reports/export.test.ts', line: 30, label: 'Praise', included: true, body: 'Praise: nice coverage of the quoting edge cases here.' },
    ],
  };
  const tz: ReviewDraftContent = {
    prRef: { repo: 'acme/widgets', number: 398, url: 'https://github.com/acme/widgets/pull/398' },
    prTitle: 'Fix timezone drift in the scheduler',
    overview: {
      whatChanged: 'Changes how the scheduler works out the next run time across daylight-saving changes, so jobs stop drifting an hour.',
      parts: [
        { title: 'Next-run calculation', summary: 'Computes the next run in the job\'s own timezone instead of UTC offsets.', files: ['scheduler/next-run.ts'], lookFirst: true },
        { title: 'Timezone column', summary: 'Adds a timezone to scheduled jobs, with a migration.', files: ['migrations/20260105_add_tz.sql'], lookFirst: true },
      ],
      unsure: ['Behaviour for zones that skip a local hour.'],
      checkByHand: ['Schedule a job for 02:30 on a spring-forward day.'],
    },
    briefing: 'This changes how the scheduler computes the next run time across daylight-saving changes.\n\nLook first at `scheduler/next-run.ts`.\n\nInferred, not confirmed: behaviour for zones that skip a local hour.',
    summary: 'The fix looks right for the reported case. One edge case below.',
    risk: { grade: 'high', likelihood: 'medium', impact: 'high', facts: { filesChanged: 3, linesChanged: 94, testFilesChanged: 0, sourceFilesChanged: 3 }, reasons: ['touches sensitive paths: migrations/20260105_add_tz.sql, scheduler/', 'source changed with no test files changed'], listSource: 'built-in default list; the repository has no policy file' },
    comments: [
      { path: 'scheduler/next-run.ts', line: 22, label: 'Issue', included: true, body: 'Issue: on the spring-forward day a job set for the skipped hour never runs. Fall back to the next valid time.' },
      { path: 'migrations/20260105_add_tz.sql', line: 3, label: 'Question', included: true, body: 'Question: should existing rows be backfilled with the account timezone?' },
    ],
  };
  const drafts: Draft[] = [
    { id: 'd1', workItemId: 'w1', runId: 'r2', kind: 'review', body: serializeReview(csv), status: 'draft', createdAt: at(115) },
    { id: 'd2', workItemId: 'w3', runId: 'r6', kind: 'review', body: serializeReview(tz), status: 'draft', createdAt: at(55) },
  ];
  return { workItems, runs, drafts };
}

export function seedDemo(store: Store): void {
  const d = demoData();
  store.transaction(() => {
    for (const w of d.workItems) if (!store.getWorkItem(w.id)) store.createWorkItem({ ...w });
    for (const r of d.runs) if (!store.getRun(r.id)) store.insertRun(r);
    for (const x of d.drafts) store.insertDraft(x);
  });
}

/** True only when every work item in the store is sample data, so a reset can never touch real work. */
export function isSampleOnly(store: Store): boolean {
  const items = store.listWorkItems();
  return items.length > 0 && items.every((w) => w.ticket?.provider === 'demo');
}
