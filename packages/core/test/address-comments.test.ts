import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  RunService, SqliteStore, autoSendReplies, repliedThreads, safeMarkdown, classifyOutcome, closingResult, deserializeReplies, parseReplies, parseStream, replyDraftViews, sendReplyDraft, serializeReplies,
  type AgentResult, type AgentRunner, type AgentStart, type Forge, type PublishResult, type PullRequest, type ReplyDraftContent, type ReviewThreadDetail, type Workspace, type WorkspaceRequest,
} from '../src/index.js';

const ref = { repo: 'acme/widgets', number: 9, url: 'https://github.com/acme/widgets/pull/9' };
const pr: PullRequest = { ...ref, title: 'Add export', body: '', headBranch: 'feat', baseBranch: 'main', headSha: 'abc', state: 'open', draft: false, mergeable: 'mergeable', reviewDecision: null };
const t1: ReviewThreadDetail = { id: 'T1', path: 'a.ts', line: 3, outdated: false, comments: [{ author: 'sam', body: 'Please handle empty input.', createdAt: '2026-01-01' }] };
const t2: ReviewThreadDetail = { id: 'T2', path: 'b.ts', line: 8, outdated: false, comments: [{ author: 'sam', body: 'Rename this?', createdAt: '2026-01-01' }] };
const block = (replies: unknown) => 'Done.\n```jidoka-replies\n' + JSON.stringify({ replies }) + '\n```';
const finalOf = (text: string) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text, total_cost_usd: 0.3, num_turns: 4 });
const resultOf = (text: string): AgentResult => { const events = parseStream(finalOf(text)); return { outcome: classifyOutcome({ exitCode: 0, signalled: false, events }), exitCode: 0, signalled: false, events, finalMessage: closingResult(events)?.text, effectiveCwd: '/work/a' }; };

function setup(o: { onReplyDraft?: (id: string) => Promise<unknown>; text?: string; publish?: PublishResult; state?: PullRequest['state']; threads?: ReviewThreadDetail[] | 'down' } = {}) {
  const store = SqliteStore.open(':memory:');
  const starts: AgentStart[] = [];
  const prepared: WorkspaceRequest[] = [];
  const published: unknown[] = [];
  const runner: AgentRunner = { start: (s) => { starts.push(s); return { done: Promise.resolve(resultOf(o.text ?? block([{ threadId: 'T1', changed: true, reply: 'Handled.' }, { threadId: 'T2', changed: false, reply: 'Kept: matches the module.' }]))), stop: () => {} }; } };
  const workspace: Workspace = {
    prepare: async (req) => { prepared.push(req); return { ok: true, cwd: '/work/a', notes: [], branch: req.continueBranch! }; },
    publish: async (req) => { published.push(req); return o.publish ?? { ok: true, commits: 1, notes: [], base: 'feat' }; },
  };
  const forge: Pick<Forge, 'getPullRequest' | 'changedFiles' | 'readFileAtBase' | 'openPullRequest' | 'findPullRequestByBranch' | 'unresolvedThreads'> = {
    getPullRequest: async () => ({ kind: 'found', value: { ...pr, state: o.state ?? 'open' } }),
    changedFiles: async () => ({ kind: 'absent' }), readFileAtBase: async () => ({ kind: 'absent' }),
    openPullRequest: async () => ({ ok: false, error: 'unused' }), findPullRequestByBranch: async () => ({ kind: 'absent' }),
    unresolvedThreads: async () => (o.threads === 'down' ? { kind: 'unavailable', error: 'offline' } : { kind: 'found', value: o.threads ?? [t1, t2] }),
  };
  const svc = new RunService({ store, runner, workspace, forge, allowedModes: ['bypassPermissions'], streamPath: (id) => `/s/${id}.jsonl`, ...(o.onReplyDraft ? { onReplyDraft: o.onReplyDraft } : {}) });
  store.createWorkItem({ id: 'wi1', title: 'Add export', ticket: { provider: 'github', key: 'acme/widgets#9', url: ref.url }, createdAt: '2026-01-01T00:00:00Z' });
  return { store, svc, starts, prepared, published };
}

test('addressing comments works on the pull request\'s own branch, pushes first, then files one reply per chosen thread', async () => {
  const t = setup();
  const r = await t.svc.startAddressComments('wi1', ['T1', 'T2']);
  assert.ok(r.ok); await r.done;
  assert.equal(t.prepared[0]!.continueBranch, 'feat');
  assert.equal(t.starts[0]!.kind, 'address_comments');
  assert.match(t.starts[0]!.prompt, /Please handle empty input/);
  assert.deepEqual(t.published, [{ repo: 'acme/widgets', cwd: '/work/a', branch: 'feat', continueBranch: 'feat' }]);
  const [d] = t.store.draftsForWorkItem('wi1');
  assert.equal(d!.kind, 'reply'); assert.equal(d!.status, 'draft');
  const c = deserializeReplies(d!.body)!;
  assert.equal(c.pushed, 1);
  assert.deepEqual(c.replies.map((x) => [x.threadId, x.changed, x.included]), [['T1', true, true], ['T2', false, true]]);
  assert.equal(t.store.getRun(r.runId)!.findings, '');
});
test('only the chosen threads are handed to the run, and unknown or resolved ones are not guessed at', async () => {
  const t = setup();
  const r = await t.svc.startAddressComments('wi1', ['T2']);
  assert.ok(r.ok); await r.done;
  assert.doesNotMatch(t.starts[0]!.prompt, /Please handle empty input/);
  assert.match(t.starts[0]!.prompt, /Rename this/);
  const none = await setup().svc.startAddressComments('wi1', ['gone']);
  assert.ok(!none.ok && /no longer open/.test(none.error));
  const empty = await setup().svc.startAddressComments('wi1', []);
  assert.ok(!empty.ok && /at least one/.test(empty.error));
});
test('a push that fails files no replies, so no reply claims a fix that is not on the branch', async () => {
  const t = setup({ publish: { ok: false, error: 'Could not push to feat.' } });
  const r = await t.svc.startAddressComments('wi1', ['T1']); assert.ok(r.ok); await r.done;
  assert.equal(t.store.draftsForWorkItem('wi1').length, 0);
  assert.equal(t.store.getRun(r.runId)!.findings, 'Could not push to feat.');
});
test('refuses a closed pull request, unreadable threads, a work item with no pull request, and a second run at once', async () => {
  const closed = await setup({ state: 'merged' }).svc.startAddressComments('wi1', ['T1']);
  assert.ok(!closed.ok && /merged/.test(closed.error));
  const down = await setup({ threads: 'down' }).svc.startAddressComments('wi1', ['T1']);
  assert.ok(!down.ok && /Could not read the review threads/.test(down.error));
  const t = setup();
  t.store.createWorkItem({ id: 'wi2', title: 'Issue', ticket: { provider: 'github', key: 'acme/widgets#4', url: 'https://github.com/acme/widgets/issues/4' }, createdAt: '2026-01-01T00:00:00Z' });
  const noPr = await t.svc.startAddressComments('wi2', ['T1']);
  assert.ok(!noPr.ok && /no pull request yet/.test(noPr.error));
  t.store.insertRun({ id: 'busy', workItemId: 'wi1', kind: 'review', status: 'running', startedAt: '2026-01-01T00:00:00Z', repo: 'acme/widgets', brief: 'b' });
  const busy = await t.svc.startAddressComments('wi1', ['T1']);
  assert.ok(!busy.ok && /Another run/.test(busy.error));
});
test('a build\'s work item finds its pull request, and a newer reply draft replaces the open one', async () => {
  const t = setup();
  t.store.createWorkItem({ id: 'wi3', title: 'Issue 5', ticket: { provider: 'github', key: 'acme/widgets#5', url: 'https://github.com/acme/widgets/issues/5' }, createdAt: '2026-01-01T00:00:00Z' });
  t.store.insertRun({ id: 'b1', workItemId: 'wi3', kind: 'implement', status: 'complete', startedAt: '2026-01-01T00:00:00Z', repo: 'acme/widgets', brief: 'b', prUrl: ref.url });
  assert.equal(t.svc.prRef('wi3')?.number, 9);
  const a = await t.svc.startAddressComments('wi3', ['T1']); assert.ok(a.ok); await a.done;
  const b = await t.svc.startAddressComments('wi3', ['T1']); assert.ok(b.ok); await b.done;
  assert.deepEqual(t.store.draftsForWorkItem('wi3').map((d) => d.status).sort(), ['discarded', 'draft']);
});

test('parseReplies: a skipped thread gets an empty, excluded reply, and a missing or broken block says so', () => {
  const ok = parseReplies(block([{ threadId: 'T1', changed: true, reply: 'Done.' }]), [t1, t2]);
  assert.deepEqual(ok.replies.map((r) => [r.threadId, r.body, r.included]), [['T1', 'Done.', true], ['T2', '', false]]);
  assert.match(ok.problems[0]!, /1 thread without a reply/);
  assert.match(parseReplies('no block', [t1]).problems[0]!, /did not return its replies/);
  assert.match(parseReplies('```jidoka-replies\n{oops\n```', [t1]).problems[0]!, /not valid JSON/);
  assert.equal(parseReplies(block([{ threadId: 'nope', reply: 'x' }]), [t1]).replies[0]!.included, false, 'a reply for a thread nobody chose is ignored');
  assert.equal(parseReplies(block([{ threadId: 'T1', reply: 'x' }]), [{ ...t1, comments: [{ author: 'a', body: 'y'.repeat(500), createdAt: '' }] }]).replies[0]!.excerpt.length, 241);
});

function draftSetup(content: ReplyDraftContent) {
  const store = SqliteStore.open(':memory:');
  store.createWorkItem({ id: 'wi1', title: 't', createdAt: '2026-01-01T00:00:00Z' });
  store.insertDraft({ id: 'd1', workItemId: 'wi1', kind: 'reply', body: serializeReplies(content), status: 'draft', createdAt: '2026-01-01T00:00:00Z' });
  const sent: { threadId: string; body: string }[] = [];
  let failOn: string | undefined;
  const forge: Pick<Forge, 'replyToThread'> = {
    replyToThread: async (threadId, body) => { if (threadId === failOn) return { ok: false, error: 'boom' }; sent.push({ threadId, body }); return { ok: true }; },
  };
  return { store, forge, sent, failOn: (id?: string) => { failOn = id; } };
}
const item = (id: string, body: string, over: object = {}) => ({ threadId: id, commenter: 'sam', excerpt: 'q', body, changed: false, included: true, ...over });
const base: ReplyDraftContent = { prRef: ref, branch: 'feat', pushed: 1, problems: [], replies: [item('T1', 'Handled.'), item('T2', 'Kept.'), item('T3', 'Left out.', { included: false })] };

test('sending posts the included replies on their threads with the byline, and marks the draft posted', async () => {
  const t = draftSetup(structuredClone(base));
  assert.deepEqual(await sendReplyDraft({ store: t.store, forge: t.forge }, 'd1'), { ok: true, posted: 2 });
  assert.deepEqual(t.sent.map((s) => s.threadId), ['T1', 'T2']);
  assert.ok(t.sent.every((s) => s.body.endsWith('🤖 _Posted by Jidoka on my behalf._')));
  assert.equal(t.store.getDraft('d1')!.status, 'submitted');
  assert.equal((await sendReplyDraft({ store: t.store, forge: t.forge }, 'd1')).ok, false, 'a second send is refused');
});
test('a failure part-way keeps what went in, and a retry adds only the rest', async () => {
  const t = draftSetup(structuredClone(base));
  t.failOn('T2');
  const first = await sendReplyDraft({ store: t.store, forge: t.forge }, 'd1');
  assert.ok(!first.ok && /Posted 1 of 2/.test(first.error));
  assert.equal(t.store.getDraft('d1')!.status, 'draft');
  t.failOn(undefined);
  assert.deepEqual(await sendReplyDraft({ store: t.store, forge: t.forge }, 'd1'), { ok: true, posted: 2 });
  assert.deepEqual(t.sent.map((s) => s.threadId), ['T1', 'T2'], 'T1 was not added twice');
});
test('the person\'s edits are what is sent, a blank reply is skipped, and nothing included is an error', async () => {
  const t = draftSetup(structuredClone(base));
  const edited = structuredClone(base); edited.replies[0]!.body = 'EDITED'; edited.replies[1]!.body = '  ';
  assert.deepEqual(await sendReplyDraft({ store: t.store, forge: t.forge }, 'd1', edited), { ok: true, posted: 1 });
  assert.match(t.sent[0]!.body, /^EDITED/);
  const none = draftSetup({ ...base, replies: [item('T1', 'x', { included: false })] });
  assert.ok(!(await sendReplyDraft({ store: none.store, forge: none.forge }, 'd1')).ok);
  assert.equal(replyDraftViews(t.store.draftsForWorkItem('wi1'))[0]!.content?.replies.length, 3);
});

test('right after the replies are filed, the run service hands the draft on so they can be posted', async () => {
  const seen: string[] = [];
  const t = setup({ onReplyDraft: async (id) => { seen.push(id); } });
  const r = await t.svc.startAddressComments('wi1', ['T1', 'T2']); assert.ok(r.ok); await r.done;
  assert.deepEqual(seen, [t.store.draftsForWorkItem('wi1')[0]!.id]);
  const boom = setup({ onReplyDraft: async () => { throw new Error('offline'); } });
  const b = await boom.svc.startAddressComments('wi1', ['T1']); assert.ok(b.ok); await b.done;
  assert.equal(boom.store.draftsForWorkItem('wi1')[0]!.status, 'draft', 'a failed hand-off leaves the draft open');
  assert.equal(boom.store.getRun(b.runId)!.status, 'complete');
});
test('auto-sending posts the replies once, skips a draft with nothing to add, and records why it failed instead of hiding it', async () => {
  const t = draftSetup(structuredClone(base));
  assert.deepEqual(await autoSendReplies({ store: t.store, forge: t.forge }, 'd1'), { ok: true, posted: 2 });
  assert.equal(t.store.getDraft('d1')!.status, 'submitted');
  assert.equal(await autoSendReplies({ store: t.store, forge: t.forge }, 'd1'), undefined, 'already sent: nothing happens');
  const empty = draftSetup({ ...base, replies: [item('T1', '', { included: false })] });
  assert.equal(await autoSendReplies({ store: empty.store, forge: empty.forge }, 'd1'), undefined);
  assert.equal(empty.store.getDraft('d1')!.status, 'draft');
  const bad = draftSetup(structuredClone(base)); bad.failOn('T1');
  const r = await autoSendReplies({ store: bad.store, forge: bad.forge }, 'd1');
  assert.ok(r && !r.ok);
  const c = deserializeReplies(bad.store.getDraft('d1')!.body)!;
  assert.match(c.problems.at(-1)!, /Could not post them yet/);
  assert.equal(bad.store.getDraft('d1')!.status, 'draft');
});

test('agent text is made safe for GitHub markdown: bare tags go in backticks, mentions are defused, code is untouched, and doing it twice changes nothing', () => {
  const once = safeMarkdown('Replaced <hr> with an aria-hidden <div class="x"> and thanks @sam.\n```html\n<hr>\n```\nAlready `<br>` fine; email a@b.com stays.');
  assert.match(once, /Replaced `<hr>` with an aria-hidden `<div class="x">` and thanks @\u200bsam\./);
  assert.match(once, /```html\n<hr>\n```/);
  assert.match(once, /Already `<br>` fine; email a@b\.com stays/);
  assert.equal(safeMarkdown(once), once);
  assert.equal(safeMarkdown('2 < 3 and 4 > 1'), '2 < 3 and 4 > 1', 'plain comparisons are not tags');
});
test('replies parsed from the run are already safe, so the person sees what will be posted', () => {
  const r = parseReplies(block([{ threadId: 'T1', changed: true, reply: 'Replaced <hr> with a div.' }]), [t1]);
  assert.equal(r.replies[0]!.body, 'Replaced `<hr>` with a div.');
  assert.equal(r.replies[0]!.seen, 1);
});
test('threads already answered are marked, and come back when the reviewer writes again', () => {
  const store = SqliteStore.open(':memory:');
  const mk = (status: 'draft' | 'submitted' | 'discarded', replies: unknown[]) => ({ id: `d-${status}`, workItemId: 'w', kind: 'reply' as const, body: serializeReplies({ prRef: ref, branch: 'b', pushed: 0, problems: [], replies } as ReplyDraftContent), status, createdAt: 'x' });
  void store;
  const posted = mk('submitted', [item('T1', 'ok', { seen: 1, sent: true })]);
  const drafted = mk('draft', [item('T2', 'ok', { seen: 1 })]);
  const two = (n1: number, n2: number) => [{ ...t1, comments: Array.from({ length: n1 }, () => t1.comments[0]!) }, { ...t2, comments: Array.from({ length: n2 }, () => t2.comments[0]!) }];
  assert.deepEqual([...repliedThreads(two(2, 1), [posted, drafted])], [['T1', 'posted'], ['T2', 'drafted']], 'our posted reply is one more comment');
  assert.equal(repliedThreads(two(3, 2), [posted, drafted]).size, 0, 'a new reviewer comment makes both answerable again');
  assert.equal(repliedThreads(two(2, 1), [{ ...posted, status: 'discarded' as const }]).size, 0, 'a dismissed draft does not count');
  assert.equal(repliedThreads(two(1, 1), [mk('submitted', [item('T1', '', { included: false, seen: 1 })])]).size, 0, 'a thread the run skipped was not answered');
});

test('"changed code" needs a commit this run pushed: a claim with nothing pushed is not believed', async () => {
  const t = setup({ publish: { ok: true, commits: 0, notes: [], base: 'feat' } });
  const r = await t.svc.startAddressComments('wi1', ['T1', 'T2']); assert.ok(r.ok); await r.done;
  const c = deserializeReplies(t.store.draftsForWorkItem('wi1')[0]!.body)!;
  assert.equal(c.pushed, 0);
  assert.deepEqual(c.replies.map((x) => x.changed), [false, false]);
});
