import type { Exec } from './exec.js';

const MARK = '__JIDOKA_PATH__';

/** Where command-line tools usually live on a Mac, for when the login shell does not say: Homebrew on Apple and Intel chips, and the agent's own installer. */
const usual = (home: string) => ['/opt/homebrew/bin', '/usr/local/bin', `${home}/.local/bin`, `${home}/.claude/local`];

/**
 * An app opened from the Dock or Finder starts with a bare PATH (/usr/bin:/bin:/usr/sbin:/sbin), so the agent, gh and a
 * Homebrew git are not found, although they work in Terminal. The person's own login shell knows the real PATH; ask it once.
 * Its entries come first, then what the app already had, then the usual places. A shell that says nothing, fails or is slow
 * only loses its own entries: the app still starts (degrade, never break).
 */
export async function loginPath(shell: Exec | undefined, current: string, home: string): Promise<string> {
  let fromShell = '';
  if (shell) {
    // Startup files may print things of their own; the markers pick out just the PATH.
    const r = await shell(['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`]);
    fromShell = new RegExp(`${MARK}(.*?)${MARK}`, 's').exec(r.stdout)?.[1] ?? '';
  }
  const parts = [fromShell, current].flatMap((p) => p.split(':')).concat(usual(home)).map((p) => p.trim()).filter(Boolean);
  return [...new Set(parts)].join(':');
}
