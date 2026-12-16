import { spawn as nodeSpawn } from 'node:child_process';
import type { Proc, Spawn } from './agent-cli.js';

/** On Windows a command-line tool installed through npm is a .cmd shim, which needs a shell; arguments with spaces then need quoting. */
export const quoteArg = (a: string): string => (/[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

export const spawnProcess: Spawn = (bin, args, opts): Proc => {
  const win = process.platform === 'win32';
  const child = win ? nodeSpawn(quoteArg(bin), args.map(quoteArg), { cwd: opts.cwd, shell: true, windowsHide: true }) : nodeSpawn(bin, args, { cwd: opts.cwd });
  let spawnError: Error | undefined;
  const exited = new Promise<{ code: number | null; signalled: boolean }>((resolve) => {
    child.on('error', (e) => { spawnError = e; resolve({ code: 127, signalled: false }); });
    child.on('close', (code, signal) => resolve({ code, signalled: signal !== null }));
  });
  child.stderr?.resume(); // never let an unread pipe stall the run
  return {
    onStdout: (cb) => { child.stdout?.setEncoding('utf8'); child.stdout?.on('data', cb); },
    writeStdin: (t) => { child.stdin?.end(t); },
    kill: () => { child.kill(); },
    exited: exited.then((r) => (spawnError ? { code: 127, signalled: false } : r)),
  };
};
