import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CliAgentRunner, buildArgs, type Proc, type Spawn } from '../src/index.js';
import type { AgentStart } from '@jidoka/core';

const start = (o: Partial<AgentStart> = {}): AgentStart => ({ runId: 'r1', workItemId: 'w1', kind: 'implement', prompt: 'DO THE THING', cwd: '/work', permissionMode: 'acceptEdits', streamPath: '/s/r1.jsonl', ...o });
const line = (o: object) => JSON.stringify(o) + '\n';

function fake(chunks: string[], exit: { code: number | null; signalled?: boolean; hang?: boolean }) {
  const written: string[] = [];
  let killed = false;
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const spawn: Spawn = () => {
    let cb: (c: string) => void = () => {};
    const proc: Proc = {
      onStdout: (f) => { cb = f; queueMicrotask(async () => { for (const c of chunks) cb(c); await gate; }); },
      writeStdin: (t) => written.push(t),
      kill: () => { killed = true; release(); },
      exited: (async () => { await Promise.resolve(); if (!exit.hang) release(); await gate; return { code: killed ? null : exit.code, signalled: killed || !!exit.signalled }; })(),
    };
    return proc;
  };
  return { spawn, written, wasKilled: () => killed };
}
const sink = () => { const lines: string[] = []; return { lines, append: (_p: string, t: string) => lines.push(t) }; };

test('args: stream-json, permission mode, resume; prompt travels on stdin, not argv', () => {
  const a = buildArgs(start({ resumeSessionId: 'S1', model: 'm', maxTurns: 30 }));
  assert.deepEqual(a.slice(0, 5), ['-p', '--output-format', 'stream-json', '--verbose', '--permission-mode']);
  assert.ok(a.includes('--resume') && a.includes('S1') && a.includes('--max-turns'));
  assert.ok(!a.some((x) => x.includes('DO THE THING')));
});
test('prose kinds have the editing tools withheld; implementation does not (F1)', () => {
  assert.ok(buildArgs(start({ kind: 'spike' })).join(' ').includes('--disallowedTools Edit Write NotebookEdit'));
  assert.ok(buildArgs(start({ kind: 'review' })).includes('--disallowedTools'), 'reviews read and write text only');
  assert.ok(!buildArgs(start({ kind: 'implement' })).includes('--disallowedTools'));
});
test('outcome comes from the closing event; stream is persisted line by line, including a torn last line', async () => {
  const s = sink();
  const f = fake([
    line({ type: 'system', subtype: 'init', cwd: '/work/co', session_id: 'S9' }),
    line({ type: 'assistant' }).slice(0, 10), line({ type: 'assistant' }).slice(10),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'all done', total_cost_usd: 0.5, num_turns: 3 }), // no trailing newline
  ], { code: 0 });
  const seen: string[] = [];
  const r = await new CliAgentRunner('claude', f.spawn, s).start(start({ onEvent: (e) => seen.push(e.type) })).done;
  assert.deepEqual(f.written, ['DO THE THING']);
  assert.equal(r.outcome.status, 'complete');
  assert.equal(r.finalMessage, 'all done');
  assert.equal(r.sessionId, 'S9');
  assert.equal(r.effectiveCwd, '/work/co');
  assert.deepEqual(seen, ['system', 'assistant', 'result']);
  assert.equal(s.lines.length, 3);
});
test('turn limit and error flag are told apart from success (A1)', async () => {
  const turn = fake([line({ type: 'result', subtype: 'error_max_turns', is_error: false, result: '' })], { code: 1 });
  const r1 = await new CliAgentRunner('c', turn.spawn, sink()).start(start()).done;
  assert.equal(r1.outcome.reason, 'turn_limit');
  assert.ok(r1.outcome.resumable);
  const bad = fake([line({ type: 'result', subtype: 'success', is_error: true, api_error_status: 404, result: 'no such model' })], { code: 1 });
  const r2 = await new CliAgentRunner('c', bad.spawn, sink()).start(start()).done;
  assert.equal(r2.outcome.reason, 'api_error');
  assert.equal(r2.outcome.resumable, false);
});
test('a program that cannot be started is reported as such, not as a failed run', async () => {
  const r = await new CliAgentRunner('nope', () => { throw new Error('spawn nope ENOENT'); }, sink()).start(start()).done;
  assert.match(r.startError!, /ENOENT/);
  assert.equal(r.outcome.status, 'failed');
  assert.equal(r.outcome.resumable, false);
});
test('stop() kills the process and the run ends as stopped, not failed', async () => {
  const f = fake([line({ type: 'system', subtype: 'init', cwd: '/w', session_id: 'S' })], { code: 0, hang: true });
  const h = new CliAgentRunner('c', f.spawn, sink()).start(start());
  await new Promise((r) => setTimeout(r, 5));
  h.stop();
  const r = await h.done;
  assert.ok(f.wasKilled());
  assert.equal(r.outcome.status, 'stopped');
  assert.ok(r.signalled);
});
test('a prose run that finishes with nothing to say keeps an empty final message (F1)', async () => {
  const f = fake([line({ type: 'result', subtype: 'success', is_error: false, result: '' })], { code: 0 });
  const r = await new CliAgentRunner('c', f.spawn, sink()).start(start({ kind: 'spike' })).done;
  assert.equal(r.outcome.status, 'complete');
  assert.equal(r.finalMessage, '');
});
