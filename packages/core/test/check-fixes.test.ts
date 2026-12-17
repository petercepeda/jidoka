import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FIXES_BLOCK, RunService, SqliteStore, classifyOutcome, closingResult, failureExcerpt, parseFixes, parseStream, readFixes, serializeFixes,
  type AgentResult, type AgentRunner, type AgentStart, type CheckSummary, type Lookup, type Workspace, type WorkspaceRequest,
} from '../src/index.js';

const block = (o: unknown) => 'Done.\n```' + FIXES_BLOCK + '\n' + JSON.stringify(o) + '\n```';
const said = { checks: [{ check: 'lint', changed: true, note: 'An unused import.' }], ran: 'Lint and tests pass.' };

test('every failing check is accounted for, including one the agent did not mention', () => {
  const r = parseFixes(block(said), ['lint', 'deploy'], { commits: 1, files: [] });
  assert.deepEqual(r.checks[0], { check: 'lint', changed: true, note: 'An unused import.' });
  assert.equal(r.checks[1]!.check, 'deploy');
  assert.match(r.checks[1]!.note, /did not say/);
  for (const none of [undefined, 'All good!', '```' + FIXES_BLOCK + '\nnot json\n```', block(null)]) assert.equal(parseFixes(none, ['lint'], { commits: 0 }).checks.length, 1);
});
test('an agent that says it changed something is not believed when nothing was pushed (E1)', () => {
  assert.equal(parseFixes(block(said), ['lint'], { commits: 0, files: [] }).checks[0]!.changed, false);
});
test('changed tests and settings are pointed out from the pushed files, whatever the agent said (C4)', () => {
  const files = ['src/a.ts', 'test/a.test.ts', '.github/workflows/ci.yml', 'README.md'];
  assert.deepEqual(parseFixes(block(said), ['lint'], { commits: 1, files }).checkFiles, ['test/a.test.ts', '.github/workflows/ci.yml']);
  assert.ok(!('checkFiles' in parseFixes(block(said), ['lint'], { commits: 1 })), 'unknown is not "none"');
});
test('a stored report reads back, and a message stored in the same place is not one', () => {
  const r = parseFixes(block(said), ['lint'], { commits: 1, files: [] });
  assert.deepEqual(readFixes(serializeFixes(r)), r);
  for (const other of [undefined, '', 'Could not push.', '{"plan":{}}']) assert.equal(readFixes(other), undefined);
});

const line = (t: string) => `lint\tUNKNOWN STEP\t2026-01-01T10:00:00.1234567Z ${t}`;
test('the excerpt ends at the last error, not in the cleanup that follows it', () => {
  const log = ['Run lint', '\u001b[31ma.ts:3 unused\u001b[0m', '##[error]Process completed with exit code 1.', 'Post job cleanup.', ...Array(50).fill('git config --unset')].map(line).join('\n');
  assert.equal(failureExcerpt(log), 'Run lint\na.ts:3 unused\n##[error]Process completed with exit code 1.');
});
test('a long log keeps the lines nearest the error and says some were left out; one with no mark keeps its end', () => {
  const long = [...Array(500).fill('noise'), 'the cause', '##[error]exit 1', 'cleanup'].map(line).join('\n');
  const x = failureExcerpt(long, 100);
  assert.ok(x.startsWith('(earlier lines left out)') && x.includes('the cause') && x.endsWith('##[error]exit 1'));
  assert.equal(failureExcerpt('one\ntwo'), 'one\ntwo');
});

const failingNow: CheckSummary = { state: 'failing', total: 2, open: true, failing: [{ name: 'lint', result: 'failure', url: 'l' }, { name: 'deploy', result: 'failure' }] };
async function setup(checks: Lookup<CheckSummary> = { kind: 'found', value: failingNow }, prState: 'open' | 'merged' = 'open') {
  const store = SqliteStore.open(':memory:');
  const starts: AgentStart[] = [], prepared: WorkspaceRequest[] = [], published: object[] = [];
  const runner: AgentRunner = { start: (s) => {
    starts.push(s);
    const events = parseStream(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: block(said) }));
    const r: AgentResult = { outcome: classifyOutcome({ exitCode: 0, events }), exitCode: 0, signalled: false, events, finalMessage: closingResult(events)!.text };
    return { done: Promise.resolve(r), stop: () => {} };
  } };
  const workspace: Workspace = {
    prepare: async (r) => { prepared.push(r); return { ok: true, cwd: '/w', notes: [] }; },
    publish: async (r) => { published.push(r); return { ok: true, commits: 1, notes: [], files: ['src/a.ts'] }; },
  };
  const absent = async () => ({ kind: 'absent' as const });
  const ref = { repo: 'acme/widgets', number: 7, url: 'https://github.com/acme/widgets/pull/7' };
  const ended: string[] = [];
  const svc = new RunService({ onRunEnd: (r) => ended.push(`${r.status} ${!!readFixes(r.findings)}`), store, runner, workspace, allowedModes: ['bypassPermissions'], streamPath: (id) => id, forge: {
    getPullRequest: async () => ({ kind: 'found', value: { ...ref, title: 't', body: '', headBranch: 'feat', baseBranch: 'main', headSha: 'a', state: prState, draft: false, mergeable: 'mergeable', reviewDecision: null } }),
    changedFiles: absent, readFileAtBase: absent, unresolvedThreads: absent, findPullRequestByBranch: absent, openPullRequest: async () => ({ ok: false, error: '' }),
    checks: async () => checks, checkLog: async (_r, c) => (c.url ? { kind: 'found', value: line('a.ts:3 unused') } : { kind: 'absent' }),
  } });
  store.createWorkItem({ id: 'w', title: 't', ticket: { provider: 'github', key: 'acme/widgets#7', url: ref.url }, createdAt: '2026-01-01T00:00:00Z' });
  return { store, svc, starts, prepared, published, ended };
}
test('a fix reads the checks and logs now, works on the pull request\'s own branch, and pushes to it (C4)', async () => {
  const t = await setup();
  const r = await t.svc.startFixChecks('w');
  assert.ok(r.ok);
  assert.ok(!(await t.svc.startFixChecks('w')).ok, 'one fix at a time (A5)');
  await r.done;
  assert.deepEqual(t.ended, ['complete true'], 'the end is announced once, with the report already filed');
  assert.equal(t.prepared[0]!.continueBranch, 'feat');
  assert.match(t.starts[0]!.prompt, /a\.ts:3 unused/);
  assert.match(t.starts[0]!.prompt, /<check name="deploy" result="failure">\n\(Its log could not be read/);
  assert.equal((t.published[0] as { continueBranch: string }).continueBranch, 'feat');
  const report = readFixes(t.store.getRun(r.runId)!.findings)!;
  assert.deepEqual(report.checks.map((c) => [c.check, c.changed]), [['lint', true], ['deploy', false]]);
});
test('nothing starts when no check is failing, they cannot be read, or the pull request is over', async () => {
  const none: CheckSummary = { state: 'pending', total: 1, open: true, failing: [] };
  for (const [t, why] of [
    [await setup({ kind: 'found', value: none }), /still running/], [await setup({ kind: 'found', value: { ...none, state: 'passing' } }), /No check is failing/],
    [await setup({ kind: 'unavailable' }), /Could not read/], [await setup(undefined, 'merged'), /merged/],
  ] as const) {
    const r = await t.svc.startFixChecks('w');
    assert.ok(!r.ok && why.test(r.error), String(why));
    assert.equal(t.starts.length + t.prepared.length, 0);
  }
});
