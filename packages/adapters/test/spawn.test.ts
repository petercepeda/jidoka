import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnProcess } from '../src/spawn.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// A real process on purpose: on Windows the agent runs under a shell, and a fake cannot show that ending the shell leaves the agent working.
test('stopping a run ends the agent itself, not only the shell it was started through', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jidoka-spawn-'));
  const beat = path.join(dir, 'beat.txt');
  fs.writeFileSync(path.join(dir, 'agent.cjs'), `let n = 0; const t = setInterval(() => { require('fs').writeFileSync(${JSON.stringify(beat)}, String(++n)); if (n > 100) clearInterval(t); }, 50);`);
  const p = spawnProcess(process.execPath, [path.join(dir, 'agent.cjs')], { cwd: dir });
  for (let i = 0; i < 100 && !fs.existsSync(beat); i++) await sleep(50);
  assert.ok(fs.existsSync(beat), 'the agent started');
  p.kill();
  await p.exited;
  const at = fs.readFileSync(beat, 'utf8');
  await sleep(400);
  assert.equal(fs.readFileSync(beat, 'utf8'), at, 'it did nothing more after it was reported as ended');
  fs.rmSync(dir, { recursive: true, force: true });
});
