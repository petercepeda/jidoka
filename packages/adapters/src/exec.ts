import { execFile } from 'node:child_process';
import { quoteArg } from './spawn.js';

export interface ExecResult { code: number; stdout: string; stderr: string }
/** Everything that shells out goes through one injectable function (I1), so adapters are testable offline. */
export type Exec = (args: string[], opts?: { input?: string; cwd?: string }) => Promise<ExecResult>;

/**
 * `shell` is for tools installed as .cmd shims on Windows. A shell joins the arguments into one line, so
 * each is quoted here: otherwise a title with spaces would arrive as several arguments.
 */
export function execCommand(bin: string, timeoutMs = 30_000, flags: { shell?: boolean } = {}): Exec {
  return (args, opts) =>
    new Promise((resolve) => {
      const done = (err: Error | null, stdout: string | Buffer, stderr: string | Buffer) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : 127) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err ? err.message : '') });
      };
      const base = { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, ...(opts?.cwd ? { cwd: opts.cwd } : {}) };
      const child = flags.shell
        ? execFile(quoteArg(bin), args.map(quoteArg), { ...base, shell: true, windowsHide: true }, done)
        : execFile(bin, args, base, done);
      if (opts?.input !== undefined) child.stdin?.end(opts.input);
    });
}
