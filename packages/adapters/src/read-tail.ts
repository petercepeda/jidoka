import fs from 'node:fs';
import type { Lookup } from '@jidoka/core';

/** The end of a file, in whole lines. `truncated` says there was more before it. */
export interface Tail { text: string; truncated: boolean }

/**
 * Reads at most the last `maxBytes` of a file, so a long run's log never has to be loaded whole. The cut usually
 * lands inside a line, so that first piece is dropped. "No such file" is absent; any other failure is unavailable (I1).
 */
export function readTail(path: string, maxBytes: number): Lookup<Tail> {
  let fd: number | undefined;
  try {
    fd = fs.openSync(path, 'r');
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return { kind: 'unavailable', error: 'not a file' }; // Windows opens a folder as if it were empty
    const size = stat.size;
    const want = Math.min(size, maxBytes);
    const buf = Buffer.alloc(want);
    const got = fs.readSync(fd, buf, 0, want, size - want);
    const text = buf.toString('utf8', 0, got);
    const truncated = want < size;
    if (!truncated) return { kind: 'found', value: { text, truncated } };
    const cut = text.indexOf('\n');
    return { kind: 'found', value: { text: cut < 0 ? '' : text.slice(cut + 1), truncated } };
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'unavailable', error: (e as Error).message };
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
