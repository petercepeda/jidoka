import type { Ticket } from '../../src/tickets.js';

/**
 * Synthetic tickets, written for this repository. Each reproduces a PROPERTY a real backlog shows,
 * not the content of any real ticket. `outcome` records what the property is meant to cause when an
 * agent runs the ticket, so the tripwire (design G5) can assert the scores agree with it.
 */

export type Outcome = 'clean' | 'stalled' | 'undecidable';

export interface Fixture {
  id: string;
  /** The property being reproduced, in a sentence. */
  property: string;
  outcome: Outcome;
  /** For stalled fixtures: checks that must fail because they explain the stall. */
  explainedBy?: string[];
  ticket: Ticket;
}

const base = (over: Partial<Ticket> & Pick<Ticket, 'key' | 'title' | 'description'>): Ticket => ({
  type: 'story', components: [], labels: [], links: [], fetched: [], ...over,
});

const allFields: Ticket['fetched'] = ['priority', 'assignee', 'parent', 'components', 'labels', 'estimate', 'links'];

export const FIXTURES: Fixture[] = [
  {
    id: 'overscoped-detailed',
    property: 'Thorough and precise, but asks for five layers at once.',
    outcome: 'stalled',
    explainedBy: ['one-deliverable'],
    ticket: base({
      key: 'DEMO-1', title: 'Rework note sharing end to end',
      fetched: allFields, priority: 'High', assignee: 'sam', parentKey: 'DEMO-100', components: ['sharing'], estimate: 13,
      description: [
        'Members cannot share a note by link, so that teams can send read-only copies to people without accounts.',
        '',
        'Scope:',
        '- UI: add a share dialog in `web/src/components/ShareDialog.tsx` with a copy-link button.',
        '- API: add `POST /api/notes/{id}/share` returning a signed URL in `server/routes/share.ts`.',
        '- Database: add a migration `db/migrations/0042_add_share_links.sql` with a share_links table.',
        '- Deployment: update `infra/pipeline.yml` so the migration runs before the new server is released.',
        '- Docs: document the feature in `docs/sharing.md`.',
        '',
        'Acceptance criteria:',
        '- Given a note, when the owner clicks Share, then a link is shown and copied.',
        '- Given an expired link, when it is opened, then the page shows an "expired" message and status 410.',
        '- Unit tests cover link creation and expiry.',
      ].join('\n'),
    }),
  },
  {
    id: 'short-clean',
    property: 'Three sentences and one checkable criterion; hardly groomed, but runnable.',
    outcome: 'clean',
    ticket: base({
      key: 'DEMO-2', title: 'Return 404 when a note id does not exist', type: 'task',
      description: '`GET /api/notes/{id}` returns 500 for an unknown id. It should return 404.\nAcceptance criteria: an unknown id returns status 404 with body `{"error":"not_found"}`.',
    }),
  },
  {
    id: 'disable-without-undo',
    property: 'Turns something off and names nothing that turns it back on.',
    outcome: 'stalled',
    explainedBy: ['reversible'],
    ticket: base({
      key: 'DEMO-3', title: 'Disable the nightly digest email job', type: 'task',
      description: [
        'The digest emails are being deprecated. Disable the nightly digest job defined in `jobs/digest.rb` so that no digests are sent.',
        '',
        'Acceptance criteria:',
        '- The scheduler no longer runs the digest job.',
        '- If the scheduler is unreachable, the change fails with an error rather than leaving the job half disabled.',
        '- Tests cover the schedule.',
      ].join('\n'),
    }),
  },
  {
    id: 'disable-with-undo',
    property: 'Turns something off and says exactly what turns it back on.',
    outcome: 'clean',
    ticket: base({
      key: 'DEMO-4', title: 'Disable the nightly digest email job behind a flag', type: 'task',
      links: [{ relation: 'relates', key: 'DEMO-420' }],
      description: [
        'The digest emails are being deprecated. Disable the nightly digest job defined in `jobs/digest.rb` so that no digests are sent.',
        'To turn it back on, run `bin/jobs enable digest`; the matching ticket DEMO-420 covers the re-enable.',
        '',
        'Acceptance criteria:',
        '- The scheduler no longer runs the digest job.',
        '- If the scheduler is unreachable, the change fails with an error rather than leaving the job half disabled.',
        '- Tests cover the schedule.',
      ].join('\n'),
    }),
  },
  {
    id: 'spike-no-question',
    property: 'A spike with no question in it.',
    outcome: 'stalled',
    explainedBy: ['spike-question'],
    ticket: base({
      key: 'DEMO-5', title: 'Look into search', type: 'spike', typeLabel: 'Spike',
      description: 'Search has been slow lately. Have a look at `search/indexer.py` and see what is going on.',
    }),
  },
  {
    id: 'spike-with-question',
    property: 'A spike with a question, a defined answer and a timebox.',
    outcome: 'clean',
    ticket: base({
      key: 'DEMO-6', title: 'Should note search move to a dedicated index?', type: 'spike', typeLabel: 'Spike',
      description: [
        'Question: should note search move out of the database into a dedicated index? Slow queries are tracked in `search/indexer.py`.',
        'Timebox: 2 days.',
        '',
        'Acceptance criteria:',
        '- A written recommendation of at most two options, with the evidence for each.',
      ].join('\n'),
    }),
  },
  {
    id: 'bug-trace-no-value',
    property: 'A crash with a stack trace: states its own success condition; no stated value, no estimate, no owner.',
    outcome: 'clean',
    ticket: base({
      key: 'DEMO-7', title: 'Crash when exporting an empty notebook', type: 'bug',
      description: 'Exporting a notebook with no notes crashes.\n\nTypeError: Cannot read properties of undefined (reading \'length\')\n    at exportNotebook (src/export.ts:88:14)\n    at run (src/cli.ts:12:3)',
    }),
  },
  {
    id: 'cross-repo-path',
    property: 'Names a path that exists only in a different repository from the product.',
    outcome: 'stalled',
    explainedBy: ['anchors-resolve'],
    ticket: base({
      key: 'DEMO-8', title: 'Show invoice totals on the account page', type: 'task',
      description: [
        'Account pages should show invoice totals so that members can reconcile spend. The totals come from `services/billing/invoice.ts`.',
        '',
        'Acceptance criteria:',
        '- The account page shows the total for the last invoice, for example 42.50.',
        '- If billing is unavailable, the page shows a notice and status 200.',
        '- Tests cover the total.',
      ].join('\n'),
    }),
  },
  {
    id: 'adjective-criteria',
    property: 'Criteria that reduce to adjectives with nothing to check them against.',
    outcome: 'stalled',
    explainedBy: ['checkable'],
    ticket: base({
      key: 'DEMO-9', title: 'Refresh the settings page', type: 'task',
      description: [
        'The settings page in `web/src/settings/Page.tsx` looks dated, so that new members trust the product.',
        '',
        'Acceptance criteria:',
        '- The page feels modern and clean.',
        '- It is intuitive and handled gracefully on mobile.',
      ].join('\n'),
    }),
  },
  // The pair no keyword can separate (design G7, TIER2). Both read the same by every built-in check.
  {
    id: 'replace-with-rule',
    property: 'Replaces a system while keeping the old path alive, and states the rule that chooses between them.',
    outcome: 'undecidable',
    ticket: base({
      key: 'DEMO-10', title: 'Replace the exporter', type: 'task',
      description: [
        'Replace the exporter in `export/exporter.ts` with the streaming one so that large notebooks stop timing out. Keep the old exporter working for now.',
        'Notebooks created after the cutover date use the new exporter; older notebooks use the old one.',
        '',
        'Acceptance criteria:',
        '- Exporting a notebook of 10000 notes finishes and returns status 200.',
        '- If the stream fails, export returns an error and the old exporter is used.',
        '- Tests cover both paths.',
      ].join('\n'),
    }),
  },
  {
    id: 'replace-without-rule',
    property: 'Same as the pair above, but never says how the two are chosen between.',
    outcome: 'undecidable',
    ticket: base({
      key: 'DEMO-11', title: 'Replace the importer', type: 'task',
      description: [
        'Replace the importer in `import/importer.ts` with the streaming one so that large notebooks stop timing out. Keep the old importer working for now.',
        '',
        'Acceptance criteria:',
        '- Importing a notebook of 10000 notes finishes and returns status 200.',
        '- If the stream fails, import returns an error.',
        '- Tests cover both paths.',
      ].join('\n'),
    }),
  },
];

export const byId = (id: string): Fixture => {
  const f = FIXTURES.find((x) => x.id === id);
  if (!f) throw new Error(`no fixture ${id}`);
  return f;
};
