import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import type { Proc, Spawn } from './agent-cli.js';

/** On Windows a command-line tool installed through npm is a .cmd shim, which needs a shell; arguments with spaces then need quoting. */
/** The one line a shell receives: what Node built itself from a file and an argument list, now built here so no shell is given a separate argument list (deprecated, and it only joined them anyway). */
export const commandLine = (bin: string, args: string[]): string => [quoteArg(bin), ...args.map(quoteArg)].join(' ');

export const quoteArg = (a: string): string => (/[\s"&|<>^()]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a);

export const spawnProcess: Spawn = (bin, args, opts): Proc => {
  const win = process.platform === 'win32';
  const child = win ? nodeSpawn(commandLine(bin, args), { cwd: opts.cwd, shell: true, windowsHide: true }) : nodeSpawn(bin, args, { cwd: opts.cwd });
  let spawnError: Error | undefined;
  const exited = new Promise<{ code: number | null; signalled: boolean }>((resolve) => {
    child.on('error', (e) => { spawnError = e; resolve({ code: 127, signalled: false }); });
    child.on('close', (code, signal) => resolve({ code, signalled: signal !== null }));
  });
  child.stderr?.resume(); // never let an unread pipe stall the run
  return {
    onStdout: (cb) => { child.stdout?.setEncoding('utf8'); child.stdout?.on('data', cb); },
    writeStdin: (t) => { child.stdin?.end(t); },
    kill: () => {
      // On Windows the child is the shell, and ending it leaves the agent itself running and still writing to the checkout. End the whole tree,
      // and wait for it: when the app is closing, Windows would end a helper left running along with the app, before it had done anything.
      if (!win || child.pid === undefined) { child.kill(); return; }
      if (spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore', timeout: 5_000 }).status !== 0) child.kill();
    },
    exited: exited.then((r) => (spawnError ? { code: 127, signalled: false } : r)),
  };
};
