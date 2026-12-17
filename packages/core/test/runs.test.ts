import { test } from 'node:test';
import assert from 'node:assert/strict';
import { activityLog, aggregateUsage, classifyOutcome, closingResult, extractQuestions, groupRuns, latestActivity, outcomePatch, parseStream } from '../src/runs.js';
import type { Run } from '../src/model.js';

const line = (o: object) => JSON.stringify(o);
const result = (over: Record<string, unknown> = {}) =>
  line({ type: 'result', subtype: 'success', is_error: false, result: 'done', total_cost_usd: 0.5, num_turns: 4,
    usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 50, output_tokens: 20 }, ...over });

test('a torn final line does not lose the events before it', () => {
  const events = parseStream(`${line({ type: 'assistant' })}\n{"type":"res`);
  assert.equal(events.length, 1);
});

test('input tokens include cache reads and writes, because they were sent and billed', () => {
  assert.equal(closingResult(parseStream(result()))?.tokensIn, 1050);
});

test('a run that ran out of turns is not a crash: it is resumable and says why (A1)', () => {
  const o = classifyOutcome({ exitCode: 1, events: parseStream(result({ subtype: 'error_max_turns', is_error: false })) });
  assert.equal(o.status, 'failed');
  assert.equal(o.reason, 'turn_limit');
  assert.equal(o.resumable, true);
});

test('an error flag overrules a success subtype: a failed call can report success and exit 1 (A1)', () => {
  const o = classifyOutcome({ exitCode: 1, events: parseStream(result({ subtype: 'success', is_error: true, api_error_status: 404 })) });
  assert.equal(o.status, 'failed');
  assert.equal(o.reason, 'api_error');
  assert.equal(o.apiStatus, 404);
  assert.equal(o.resumable, false, 'nothing ran, so a retry fails identically');
});

test('with no closing event the exit code decides, and a signal means stopped, not failed', () => {
  assert.equal(classifyOutcome({ exitCode: 0, events: [] }).status, 'complete');
  assert.equal(classifyOutcome({ exitCode: 2, events: [] }).reason, 'crashed');
  assert.equal(classifyOutcome({ exitCode: 143, events: [] }).status, 'stopped');
  assert.equal(classifyOutcome({ signalled: true }).status, 'stopped');
});

test('no evidence of an ending means still running', () => {
  assert.equal(classifyOutcome({ events: parseStream(line({ type: 'assistant' })) }).status, 'running');
});

test('a final message that ends on questions is blocked for a decision, not complete', () => {
  const o = classifyOutcome({ exitCode: 0, events: parseStream(result()), questionCount: 2 });
  assert.equal(o.status, 'blocked');
});

test('a clean exit with a closing success event is complete', () => {
  assert.deepEqual(classifyOutcome({ exitCode: 0, events: parseStream(result()) }), { status: 'complete', reason: 'success', resumable: false });
});

test('settling a run that finished while the app was closed yields complete with its usage, and an empty answer is still captured (A4, F1)', () => {
  const patch = outcomePatch({ exitCode: 0, events: parseStream(result({ result: '' })) }, '2026-01-01T00:00:00Z');
  assert.equal(patch.status, 'complete');
  assert.equal(patch.findings, '');
  assert.equal(patch.findingsCapturedAt, '2026-01-01T00:00:00Z');
  assert.equal(patch.usage?.turns, 4);
});

test('a run still going yields no patch at all', () => {
  assert.deepEqual(outcomePatch({}, 'now'), {});
});

const R = (id: string, startedAt: string, usage?: Run['usage'], over: Partial<Run> = {}): Run =>
  ({ id, workItemId: 'w', kind: 'implement', status: 'complete', startedAt, usage, ...over });

test('task cost is summed across runs; turns are not; absent stays absent (A2)', () => {
  const total = aggregateUsage([R('a', '1', { costUsd: 1, tokensIn: 10, turns: 5 }), R('b', '2', undefined), R('c', '3', { costUsd: 0.25, turns: 7 })]);
  assert.deepEqual(total, { costUsd: 1.25, tokensIn: 10 });
  assert.equal(aggregateUsage([R('a', '1')]), undefined, 'no run recorded anything, so no figure, not zero');
});

test('continues, retries and resumes on one branch are one task headed by the newest run (A2)', () => {
  const groups = groupRuns([
    R('r1', '2026-01-01', undefined, { repo: '/r', branch: 'feat/a' }),
    R('r2', '2026-01-03', undefined, { repo: '/r', branch: 'feat/a' }),
    R('r3', '2026-01-02', undefined, { repo: '/r', branch: 'feat/b' }),
  ]);
  assert.equal(groups.length, 2);
  assert.equal(groups[0]!.newest.id, 'r2');
  assert.equal(groups[0]!.runs.length, 2);
});

test('work that landed elsewhere groups where it landed, not where it started (A3)', () => {
  const groups = groupRuns([
    R('r1', '1', undefined, { repo: '/a', branch: 'x', effectiveRepo: '/b', effectiveBranch: 'y' }),
    R('r2', '2', undefined, { repo: '/b', branch: 'y' }),
  ]);
  assert.equal(groups.length, 1);
});

test('open decisions are read from a fenced block, stripped from the text, and bounded (F7)', () => {
  const msg = 'Plan.\n\n```jidoka-questions\n[{"question":"Which store?","options":[{"label":"A","recommended":true},{"label":"B","recommended":true},{"label":"C"}]}]\n```\n';
  const { questions, stripped } = extractQuestions(msg);
  assert.equal(stripped.includes('jidoka-questions'), false);
  assert.equal(questions.length, 1);
  assert.equal(questions[0]!.header, 'Which store?');
  assert.deepEqual(questions[0]!.options.map((o) => !!o.recommended), [true, false, false], 'at most one recommended');
});

test('a malformed questions block yields none rather than an error, and a question with one option is dropped', () => {
  assert.deepEqual(extractQuestions('x\n```jidoka-questions\n{nope\n```').questions, []);
  assert.deepEqual(extractQuestions('```jidoka-questions\n[{"question":"q","options":[{"label":"only"}]}]\n```').questions, []);
});

test('activity: the last readable thing a run did, and how many tool calls so far', () => {
  const line = (content: unknown[]) => JSON.stringify({ type: 'assistant', message: { content } });
  const none = latestActivity(parseStream(''));
  assert.deepEqual(none, { steps: 0 });
  const a = latestActivity(parseStream([
    line([{ type: 'text', text: 'Let me look at the layout.' }]),
    line([{ type: 'tool_use', name: 'Read', input: { file_path: 'src/App.tsx' } }]),
    line([{ type: 'tool_use', name: 'Bash', input: { command: 'npm   run\ntypecheck' } }]),
  ].join('\n')));
  assert.deepEqual(a, { line: 'Running: npm run typecheck', steps: 2 });
  assert.equal(latestActivity(parseStream(line([{ type: 'text', text: 'x'.repeat(300) }]))).line!.length, 120);
  assert.equal(latestActivity(parseStream(line([{ type: 'tool_use', name: 'Edit', input: { file_path: 'a.ts' } }]))).line, 'Editing a.ts');
  assert.equal(latestActivity(parseStream(line([{ type: 'tool_use', name: 'Mystery', input: null }]))).line, 'Using Mystery');
});

test('the log keeps every readable step in order, and its last line is what the live card shows', () => {
  const said = (content: object[]) => line({ type: 'assistant', message: { content } });
  const events = parseStream([
    line({ type: 'user', message: { content: 'the seeded prompt' } }),
    said([{ type: 'text', text: 'Looking.' }, { type: 'tool_use', name: 'Read', input: { file_path: 'a.ts' } }]),
    said([{ type: 'text', text: 'Done.' }]),
  ].join('\n'));
  assert.deepEqual(activityLog(events), { lines: ['Looking.', 'Reading a.ts', 'Done.'], steps: 1 });
  assert.equal(latestActivity(events).line, 'Done.');
});
