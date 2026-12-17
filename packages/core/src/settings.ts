import type { PermissionMode } from './agent.js';
import { jiraSite } from './ticket-keys.js';

/** How to reach the person's Jira. The API token is not here: it is kept encrypted, apart from the settings (I5). */
export interface JiraSettings {
  /** The site, e.g. https://example.atlassian.net */
  baseUrl: string;
  email: string;
  /** The custom field holding the estimate, if the site uses one. Without it the estimate is "not checked" (G3). */
  estimateField?: string;
  /** The project whose open tickets are listed for picking. */
  projectKey?: string;
}

/** Per-user settings. Profiles and sign-in come later; until then there is one set per person on this machine. */
export interface Settings {
  /** "owner/name" -> the person's local clone. Jidoka never clones on its own. */
  repos: Record<string, string>;
  /** Where run checkouts live. Empty means the app's own folder. */
  workRoot?: string;
  /** Command or path for the agent program. Empty means "claude" on the PATH. */
  claudePath?: string;
  /** Command or path for the GitHub CLI. Empty means "gh" on the PATH. */
  ghPath?: string;
  /** The most permissive mode unattended runs may use (A7). */
  maxPermission: PermissionMode;
  /** The one line that discloses agent speech (D1). Empty means the built-in line. */
  disclosure?: string;
  jira?: JiraSettings;
}

export const DEFAULT_SETTINGS: Settings = { repos: {}, maxPermission: 'bypassPermissions' };

export const PERMISSION_ORDER: readonly PermissionMode[] = ['plan', 'default', 'acceptEdits', 'bypassPermissions'];
/** Everything at or below the chosen level is allowed; the run steps down and says so when it must (A7). */
export const allowedModesFor = (max: PermissionMode): PermissionMode[] => PERMISSION_ORDER.slice(0, PERMISSION_ORDER.indexOf(max) + 1);

const REPO = /^[\w.-]+\/[\w.-]+$/;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/** Reads whatever is on disk, keeping what is usable and reporting what is not. Never throws. */
export function normalizeSettings(raw: unknown): { settings: Settings; problems: string[] } {
  const problems: string[] = [];
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const repos: Record<string, string> = {};
  for (const [k, v] of Object.entries((o.repos && typeof o.repos === 'object' ? o.repos : {}) as Record<string, unknown>)) {
    const p = str(v);
    if (REPO.test(k) && p) repos[k] = p;
    else problems.push(`Ignored the repository entry "${k}": it needs an owner/name and a folder.`);
  }
  let maxPermission: PermissionMode = DEFAULT_SETTINGS.maxPermission;
  if (PERMISSION_ORDER.includes(o.maxPermission as PermissionMode)) maxPermission = o.maxPermission as PermissionMode;
  else if (Array.isArray(o.allowedModes)) {
    // Older files listed the allowed modes: keep the strongest one that is still valid.
    const valid = o.allowedModes.filter((m): m is PermissionMode => PERMISSION_ORDER.includes(m as PermissionMode));
    if (valid.length) maxPermission = valid.reduce((a, b) => (PERMISSION_ORDER.indexOf(b) > PERMISSION_ORDER.indexOf(a) ? b : a));
  }
  const settings: Settings = { repos, maxPermission };
  for (const k of ['workRoot', 'claudePath', 'ghPath', 'disclosure'] as const) { const v = str(o[k]); if (v) settings[k] = v; }
  const j = (o.jira && typeof o.jira === 'object' ? o.jira : {}) as Record<string, unknown>;
  const url = str(j.baseUrl), email = str(j.email), estimateField = str(j.estimateField), projectKey = str(j.projectKey)?.toUpperCase();
  if (url || email || estimateField || projectKey) settings.jira = { baseUrl: jiraSite(url) ?? url ?? '', email: email ?? '', ...(estimateField ? { estimateField } : {}), ...(projectKey ? { projectKey } : {}) };
  return { settings, problems };
}

/** What is missing or wrong in the Jira connection. Empty means it can be used. */
export function jiraProblems(j: JiraSettings): string[] {
  const out: string[] = [];
  if (!jiraSite(j.baseUrl)) out.push('The Jira site needs an address like https://example.atlassian.net.');
  if (!/^[^\s@:]+@[^\s@:]+$/.test(j.email)) out.push('Jira needs the email you sign in with.');
  if (j.estimateField && !/^customfield_\d+$/.test(j.estimateField)) out.push('The Jira estimate field is an id like customfield_10016.');
  if (j.projectKey && !/^[A-Z][A-Z0-9_]*$/.test(j.projectKey)) out.push('The Jira project is its key, like DEMO.');
  return out;
}

/** What stops a save. Empty means the settings can be stored. */
export function validateSettings(s: Settings): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(s.repos)) {
    if (!REPO.test(k)) out.push(`"${k}" is not a repository name. Use owner/name.`);
    if (!v.trim()) out.push(`${k} needs a folder.`);
  }
  if (!PERMISSION_ORDER.includes(s.maxPermission)) out.push('Choose a permission level.');
  if (s.disclosure !== undefined && (/[\r\n]/.test(s.disclosure) || s.disclosure.length > 200)) out.push('The disclosure line must be one line of at most 200 characters.');
  if (s.jira) out.push(...jiraProblems(s.jira));
  return out;
}
