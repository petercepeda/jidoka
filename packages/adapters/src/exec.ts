import { execFile } from 'node:child_process';

export interface ExecResult { code: number; stdout: string; stderr: string }
/** Everything that shells out goes through one injectable function (I1), so adapters are testable offline. */
export type Exec = (args: string[], opts?: { input?: string; cwd?: string }) => Promise<ExecResult>;

/** `shell` is for tools installed as .cmd shims on Windows. */
export function execCommand(bin: string, timeoutMs = 30_000, flags: { shell?: boolean } = {}): Exec {
  return (args, opts) =>
    new Promise((resolve) => {
      const child = execFile(bin, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024, cwd: opts?.cwd, ...(flags.shell ? { shell: true } : {}) }, (err, stdout, stderr) => {
        const code = err ? (typeof (err as NodeJS.ErrnoException & { code?: unknown }).code === 'number' ? ((err as unknown as { code: number }).code) : 127) : 0;
        resolve({ code, stdout: String(stdout), stderr: String(stderr) || (err ? err.message : '') });
      });
      if (opts?.input !== undefined) child.stdin?.end(opts.input);
    });
}
