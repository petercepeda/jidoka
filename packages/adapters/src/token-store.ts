import fs from 'node:fs';
import path from 'node:path';
import type { Lookup } from '@jidoka/core';

/** The part of Electron's safeStorage this needs: the operating system's own credential protection. */
export interface SafeStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(blob: Buffer): string;
}

/**
 * Keeps one API token as an encrypted file, and nowhere else (I5). The site it was entered for is sealed in with it,
 * so a token is never sent to an address the person did not type it for.
 */
export class TokenStore {
  constructor(private readonly file: string, private readonly safe: SafeStorage) {}

  /** Never falls back to plain text: where the system cannot encrypt, the token is not saved and the person is told. */
  save(site: string, token: string): { ok: true } | { ok: false; error: string } {
    try {
      if (!this.safe.isEncryptionAvailable()) return { ok: false, error: 'This computer cannot encrypt the token, so it was not saved.' };
      const blob = this.safe.encryptString(JSON.stringify({ site, token }));
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + '.tmp', blob, { mode: 0o600 });
      fs.renameSync(this.file + '.tmp', this.file);
      return { ok: true };
    } catch (e) { return { ok: false, error: `The token could not be saved: ${(e as Error).message}` }; }
  }

  /** Absent: none was saved for this site. Unavailable: there is one, and it could not be read. */
  read(site: string): Lookup<string> {
    let blob: Buffer;
    try { blob = fs.readFileSync(this.file); } catch (e) {
      return (e as NodeJS.ErrnoException).code === 'ENOENT' ? { kind: 'absent' } : { kind: 'unavailable', error: (e as Error).message };
    }
    const unreadable = { kind: 'unavailable', error: 'The saved Jira token could not be decrypted on this computer. Enter it again in Settings.' } as const;
    try {
      const o = JSON.parse(this.safe.decryptString(blob)) as { site?: unknown; token?: unknown };
      if (typeof o.token !== 'string' || !o.token) return unreadable;
      return o.site === site ? { kind: 'found', value: o.token } : { kind: 'absent' };
    } catch { return unreadable; }
  }

  clear(): void { fs.rmSync(this.file, { force: true }); }
}
