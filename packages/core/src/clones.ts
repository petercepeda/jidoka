/** Which repository a local clone is of, read from its git config. Pure, so it is tested without any folders. */

/**
 * The "owner/name" a remote address points at, when it is on the given GitHub host. Every form git accepts:
 * https://host/owner/name(.git), git@host:owner/name(.git) and ssh://git@host[:port]/owner/name(.git).
 * A remote on another host is not one of this GitHub's repositories, however the path reads.
 */
export function remoteRepo(url: string, host = 'github.com'): string | undefined {
  const u = url.trim();
  const m = /^(?:https?:\/\/(?:[^@/]+@)?([^/]+)\/|ssh:\/\/(?:[^@/]+@)?([^/]+)\/|[^@/\s]+@([^:/\s]+):)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(u);
  if (!m) return undefined;
  const at = (m[1] ?? m[2] ?? m[3] ?? '').toLowerCase().replace(/:\d+$/, '');
  return at === host.toLowerCase().replace(/:\d+$/, '') ? `${m[4]}/${m[5]}` : undefined;
}

/** The address of "origin", or of the only remote when there is no origin. Several remotes and no origin say nothing for sure. */
export function originUrl(gitConfig: string): string | undefined {
  const remotes = new Map<string, string>();
  let current: string | undefined;
  for (const raw of gitConfig.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[\s*remote\s+"([^"]+)"\s*\]$/.exec(line);
    if (section) { current = section[1]; continue; }
    if (line.startsWith('[')) { current = undefined; continue; }
    const kv = current && /^url\s*=\s*(.+)$/.exec(line);
    if (kv && current && !remotes.has(current)) remotes.set(current, kv[1]!.trim());
  }
  return remotes.get('origin') ?? (remotes.size === 1 ? [...remotes.values()][0] : undefined);
}

/** The repository a clone's git config names on the given host, if it names one. */
export const cloneRepo = (gitConfig: string, host?: string): string | undefined => {
  const url = originUrl(gitConfig);
  return url ? remoteRepo(url, host) : undefined;
};
