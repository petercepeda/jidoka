import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FakeTicketProvider, REFINEMENT_BLOCK, RunService, SqliteStore, buildInbox, buildPrompt, classifyOutcome, closingResult, parseRefinement, parseStream, refinementText, refinementView, runNotice,
  type AgentResult, type AgentRunner, type AgentStart, type Ticket, type Workspace, type WorkspaceRequest,
} from '../src/index.js';

const proposal = {
  title: 'Delete exports older than 90 days',
  sections: [
    { heading: 'Goal', lines: [{ text: 'Old exports no longer pile up.', from: 'STATED' }] },
    { heading: 'Done when', lines: [{ text: 'Exports past the cutoff are gone.', from: 'derived', where: 'src/exports.ts' }, { text: '- A failed delete is logged.', from: 'convention' }, { text: 'It is fast.', from: 'a hunch' }] },
  ],
  open: ['Who may turn this off?'],
};
const asks = [{ header: 'Cutoff', question: 'How old is old?', options: [{ label: '30 days' }, { label: '90 days', recommended: true }] }];
const fence = (name: string, o: unknown) => '```' + name + '\n' + (typeof o === 'string' ? o : JSON.stringify(o)) + '\n```';
const message = (p: unknown = proposal, q: unknown = asks) => `Here it is.\n${fence(REFINEMENT_BLOCK, p)}\n${fence('jidoka-questions', q)}`;

test('every line keeps the source it was given, and one without a known source claims none (F5)', () => {
  const r = parseRefinement(message())!;
  assert.deepEqual(r.sections.flatMap((s) => s.lines.map((l) => [l.from, l.where])), [['stated', undefined], ['derived', 'src/exports.ts'], ['convention', undefined], [undefined, undefined]]);
  assert.equal(r.title, proposal.title);
  assert.equal(r.questions[0]!.options.length, 2);
});
test('the text to paste has no sources in it, and still shows every question nobody answered', () => {
  assert.equal(refinementText(parseRefinement(message())!), [
    '## Goal', '', 'Old exports no longer pile up.', '', '## Done when', '', '- Exports past the cutoff are gone.', '- A failed delete is logged.', '- It is fast.', '',
    '## Open questions', '', '- Who may turn this off?', '- How old is old? (30 days / 90 days)',
  ].join('\n'));
});
test('pasted text mentions nobody and drops no tag', () => {
  const t = refinementText(parseRefinement(message({ sections: [{ heading: 'Goal', lines: ['Ask @sam about the <hr> tag'] }] }, []))!);
  assert.match(t, /`<hr>`/);
  assert.doesNotMatch(t, /@sam/);
});
test('a proposal in another shape is shown as it came, with no source claimed, and an empty one is none', () => {
  for (const m of ['Just do it properly.', fence(REFINEMENT_BLOCK, 'Just do it properly.'), '```' + REFINEMENT_BLOCK + '\nJust do it properly.']) {
    assert.deepEqual(parseRefinement(m)!.sections, [{ heading: '', lines: [{ text: 'Just do it properly.' }] }]);
  }
  for (const m of [undefined, '', '  \n']) assert.equal(parseRefinement(m), undefined);
});
test('the block the prompt teaches is one the parser reads, and the gaps found by the checks are in it', () => {
  const p = buildPrompt({ kind: 'refine', ticket: { key: 'DEMO-5', title: 't', description: 'd' }, baseBranch: 'main', gaps: ['Says how you would know it worked'] });
  const example = new RegExp('```' + REFINEMENT_BLOCK + '\\n[\\s\\S]*?\\n```').exec(p)![0];
  const r = parseRefinement(example)!;
  assert.deepEqual(r.sections[0]!.lines[0], { text: 'one line of ticket text, in markdown', from: 'derived', where: 'src/exports.ts' });
  assert.equal(r.open.length, 1);
  assert.match(p, /- Says how you would know it worked/);
});

const ticket: Ticket = { key: 'DEMO-5', title: 'Clean up exports', description: 'Old exports pile up.', type: 'story', components: [], labels: [], links: [], fetched: [], url: 'https://example.atlassian.net/browse/DEMO-5' };
async function setup(messages: (string | undefined)[]) {
  const store = SqliteStore.open(':memory:');
  const starts: AgentStart[] = [], prepared: WorkspaceRequest[] = [];
  let published = 0;
  const stream = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text });
  const runner: AgentRunner = { start: (s) => {
    starts.push(s);
    const m = messages[starts.length - 1];
    const events = m === undefined ? [] : parseStream(stream(m));
    const exitCode = m === undefined ? 1 : 0;
    const said = closingResult(events)?.text;
    const r: AgentResult = { outcome: classifyOutcome({ exitCode, events }), exitCode, signalled: false, events, ...(said !== undefined ? { finalMessage: said } : {}) };
    return { done: Promise.resolve(r), stop: () => {} };
  } };
  const workspace: Workspace = {
    prepare: async (r) => { prepared.push(r); return { ok: true, cwd: '/w', notes: [], baseBranch: 'main' }; },
    publish: async () => { published++; return { ok: true, commits: 1, notes: [] }; },
  };
  const absent = async () => ({ kind: 'absent' as const });
  const svc = new RunService({ store, runner, workspace, allowedModes: ['bypassPermissions'], streamPath: (id) => `/s/${id}.jsonl`, tickets: new FakeTicketProvider([ticket]), forge: {
    getPullRequest: absent, changedFiles: absent, readFileAtBase: absent, unresolvedThreads: absent, findPullRequestByBranch: absent, openPullRequest: async () => ({ ok: false as const, error: 'no' }),
  } });
  const imp = await svc.importTicket({ provider: 'jira', key: 'DEMO-5' });
  assert.ok(imp.ok);
  const id = imp.workItemId;
  const refine = async (o: Parameters<RunService['startRefine']>[1] = {}) => { const r = await svc.startRefine(id, { repo: 'acme/widgets', ...o }); if (r.ok) await r.done; return r; };
  const row = () => buildInbox({ workItems: store.listWorkItems(), runs: store.listRuns(), drafts: store.draftsForWorkItem(id) })[0]!;
  const view = () => refinementView(store.draftsForWorkItem(id));
  return { store, svc, id, starts, prepared, refine, row, view, stream, published: () => published };
}

test('a refinement only reads: no branch is cut, nothing is pushed, and the proposal waits for the person', async () => {
  const t = await setup([message()]);
  await t.refine();
  assert.deepEqual([t.prepared[0]!.branch, t.prepared[0]!.kind, t.published()], [undefined, 'refine', 0]);
  assert.deepEqual([t.row().attention, t.row().reason], ['needs_decision', 'Proposed ticket text is ready to read']);
  assert.equal(t.view()!.copied, false);
  assert.match(runNotice(t.store.listRuns()[0]!, { id: t.id, title: 't' })!.body, /ready to read/);
});
test('once the text is taken the ticket is not done: it is still to be built', async () => {
  const t = await setup([message()]);
  await t.refine();
  t.store.setDraftStatus(t.view()!.id, 'submitted');
  assert.deepEqual([t.row().attention, t.row().reason, t.view()!.copied], ['idle', 'Refined, not built yet', true]);
});
test('the next round gets the earlier proposal with its sources, every decision so far, and replaces it', async () => {
  const t = await setup([message(), message({ ...proposal, title: 'Second' }), message({ ...proposal, title: 'Third' })]);
  await t.refine();
  await t.refine({ decisions: [{ question: 'How old is old?', choice: '90 days' }], note: 'Shorter, please.' });
  const p = t.starts[1]!.prompt;
  assert.match(p, /Exports past the cutoff are gone\. \[derived: src\/exports\.ts\]/);
  assert.match(p, /How old is old\? -> 90 days/);
  assert.match(p, /Shorter, please\./);
  assert.equal(t.view()!.content.title, 'Second');
  await t.refine({ decisions: [{ question: 'Who?', choice: 'Admins' }] });
  assert.match(t.starts[2]!.prompt, /How old is old\? -> 90 days/, 'the new run has no memory of the last round (F4)');
  assert.equal(t.store.draftsForWorkItem(t.id).filter((d) => d.status === 'draft').length, 1);
});
test('a round that failed or said nothing leaves the earlier proposal where it was', async () => {
  const t = await setup([message(), undefined, '']);
  await t.refine(); await t.refine();
  assert.equal(t.view()!.content.title, proposal.title);
  t.store.updateRun(t.store.listRuns().find((r) => r.status === 'failed')!.id, { status: 'stopped' });
  await t.refine();
  assert.equal(t.view()!.content.title, proposal.title);
  assert.match(runNotice(t.store.listRuns().find((r) => r.findings === '')!, { id: t.id, title: 't' })!.body, /without proposing anything/);
});
test('a refinement that finished while the app was closed is still filed', async () => {
  const t = await setup([]);
  t.store.insertRun({ id: 'r1', workItemId: t.id, kind: 'refine', status: 'running', startedAt: '2026-01-01T10:00:00Z' });
  assert.ok(!(await t.refine()).ok, 'one at a time');
  t.svc.settleOrphans(() => t.stream(message()));
  assert.equal(t.view()!.content.title, proposal.title);
});
test('a Jira ticket with no repository chosen is asked about, not guessed', async () => {
  const t = await setup([message()]);
  const r = await t.svc.startRefine(t.id);
  assert.ok(!r.ok && /Choose the repository/.test(r.error));
});
