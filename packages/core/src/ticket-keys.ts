/** Which tracker a ticket key belongs to, and what the person may paste to name a ticket. Pure, so the page can use it too. */

export type TicketSource = 'jira' | 'github';

const JIRA_KEY = /^[A-Z][A-Z0-9_]*-[1-9]\d*$/;
const GITHUB_KEY = /^[\w.-]+\/[\w.-]+#\d+$/;

/** `PROJ-123` is Jira and `owner/repo#12` is GitHub. Anything else belongs to neither, and nobody is asked about it. */
export function sourceOfKey(key: string): TicketSource | undefined {
  return JIRA_KEY.test(key) ? 'jira' : GITHUB_KEY.test(key) ? 'github' : undefined;
}

/** A typed Jira key, in the capitals Jira uses. */
export function parseJiraKey(text: string): string | undefined {
  const k = text.trim().toUpperCase();
  return JIRA_KEY.test(k) ? k : undefined;
}

export const projectOfKey = (key: string): string | undefined => (JIRA_KEY.test(key) ? key.slice(0, key.lastIndexOf('-')) : undefined);

/** The site a Jira address points at, without the page that was open when it was copied. Only https, except on this computer. */
export function jiraSite(url: string | undefined): string | undefined {
  let u: URL;
  try { u = new URL((url ?? '').trim()); } catch { return undefined; }
  if (u.username || u.password) return undefined;
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  return u.protocol === 'https:' || (u.protocol === 'http:' && local) ? u.origin : undefined;
}

/** A ticket's own page (`/browse/PROJ-123`), or a board with one selected (`?selectedIssue=PROJ-123`). */
export function parseJiraUrl(text: string): { site: string; key: string } | undefined {
  const site = jiraSite(text);
  if (!site || site === 'https://github.com') return undefined;
  const u = new URL(text.trim());
  const key = parseJiraKey(/^\/browse\/([^/]+)\/?$/.exec(u.pathname)?.[1] ?? u.searchParams.get('selectedIssue') ?? '');
  return key ? { site, key } : undefined;
}
