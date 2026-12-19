import type { PermissionMode } from './agent.js';
import { RUN_KINDS, type RunKind } from './model.js';
import { jiraSite } from './ticket-keys.js';

/** How to reach the person's Jira. The API token is not here: it is kept encrypted, apart from the settings (I5). */
export interface JiraSettings {
  /** The site, e.g. https://example.atlassian.net */
  baseUrl: string;
  email: string;
  /** The custom field holding the estimate, if the site uses one. Without it the estimate is "not checked" (G3). */
  estimateField?: string;
  /** The projects whose open tickets are listed for picking. Any other ticket can still be added by its key. */
  projectKeys?: string[];
}

/** A part of a Jira project, and the repositories its tickets are built in. */
export interface Product {
  name: string;
  project: string;
  /** Only tickets with one of these components. None means the whole project. */
  components?: string[];
  /** "owner/name", each one of the configured repositories. */
  repos: string[];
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
  /** GitHub Enterprise: the company's own GitHub, as a host like github.example.com. Empty means github.com. */
  githubHost?: string;
  /** The most permissive mode unattended runs may use (A7). */
  maxPermission: PermissionMode;
  /** The one line that discloses agent speech (D1). Empty means the built-in line. */
  disclosure?: string;
  jira?: JiraSettings;
  products?: Product[];
  /** The model for each kind of run, as the agent program names it. A kind left out uses that program's own default. */
  models?: Partial<Record<RunKind, string>>;
  /** Only ever false: notifications are on unless the person turned them off. */
  notifications?: false;
}

export const DEFAULT_SETTINGS: Settings = { repos: {}, maxPermission: 'bypassPermissions' };

export const PERMISSION_ORDER: readonly PermissionMode[] = ['plan', 'default', 'acceptEdits', 'bypassPermissions'];
/** Everything at or below the chosen level is allowed; the run steps down and says so when it must (A7). */
export const allowedModesFor = (max: PermissionMode): PermissionMode[] => PERMISSION_ORDER.slice(0, PERMISSION_ORDER.indexOf(max) + 1);

const REPO = /^[\w.-]+\/[\w.-]+$/;
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);

/**
 * The host alone, from "github.example.com" or an address pasted from the browser. github.com is the default, so it comes
 * back as undefined and is never stored. null means it is not a host at all.
 */
export function githubHostOf(text: string): string | undefined | null {
  const t = text.trim().replace(/^https?:\/\//i, '').replace(/\/.*$/, '').toLowerCase();
  if (!t || t === 'github.com' || t === 'www.github.com') return undefined;
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d{1,5})?$/.test(t) ? t : null;
}

/** A leading ~ is the home folder, as in a shell. Nothing that opens a folder or starts a program would know that. */
export const expandHome = (p: string, home: string): string => (/^~(?=$|[\\/])/.test(p) ? home + p.slice(1) : p);

/** The settings as the app uses them. What is saved and shown keeps the ~, so it still works on another computer. */
export function expandPaths(s: Settings, home: string): Settings {
  const out: Settings = { ...s, repos: Object.fromEntries(Object.entries(s.repos).map(([k, v]) => [k, expandHome(v, home)])) };
  for (const k of ['workRoot', 'claudePath', 'ghPath'] as const) { const v = s[k]; if (v) out[k] = expandHome(v, home); }
  return out;
}

function normalizeProducts(raw: unknown, repos: Record<string, string>, problems: string[]): Product[] {
  const list = (v: unknown) => [...new Set((Array.isArray(v) ? v : []).map(str).filter((x): x is string => !!x))];
  return (Array.isArray(raw) ? raw : []).flatMap((r): Product[] => {
    const o = (r && typeof r === 'object' ? r : {}) as Record<string, unknown>;
    const name = str(o.name), project = str(o.project)?.toUpperCase();
    if (!name || !project) { problems.push(`Ignored the product "${name ?? project ?? ''}": it needs a name and a Jira project key.`); return []; }
    const components = list(o.components), named = list(o.repos);
    for (const x of named) if (!Object.hasOwn(repos, x)) problems.push(`The product ${name} names ${x}, which is not one of your repositories.`);
    return [{ name, project, ...(components.length ? { components } : {}), repos: named.filter((x) => Object.hasOwn(repos, x)) }];
  });
}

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
  const host = str(o.githubHost);
  if (host) {
    const h = githubHostOf(host);
    if (h) settings.githubHost = h;
    else if (h === null) problems.push(`"${host}" is not a GitHub address. Use the host alone, like github.example.com.`);
  }
  const j = (o.jira && typeof o.jira === 'object' ? o.jira : {}) as Record<string, unknown>;
  const url = str(j.baseUrl), email = str(j.email), estimateField = str(j.estimateField);
  // Older files hold one key, under projectKey.
  const projectKeys = [...new Set((Array.isArray(j.projectKeys) ? j.projectKeys : [j.projectKey]).map((k) => str(k)?.toUpperCase()).filter((k): k is string => !!k))];
  if (url || email || estimateField || projectKeys.length) settings.jira = { baseUrl: jiraSite(url) ?? url ?? '', email: email ?? '', ...(estimateField ? { estimateField } : {}), ...(projectKeys.length ? { projectKeys } : {}) };
  const products = normalizeProducts(o.products, repos, problems);
  if (products.length) settings.products = products;
  const models: Partial<Record<RunKind, string>> = {};
  for (const [k, v] of Object.entries(o.models && typeof o.models === 'object' ? o.models : {})) {
    const m = str(v);
    if (!m) continue;
    if (RUN_KINDS.includes(k as RunKind)) models[k as RunKind] = m;
    else problems.push(`Ignored the model for "${k}": there is no such kind of run.`);
  }
  if (Object.keys(models).length) settings.models = models;
  if (o.notifications === false) settings.notifications = false;
  return { settings, problems };
}

/** A short name or a full id. It becomes an argument on a command line, so it can neither look like an option nor hold spaces or quotes. */
const MODEL = /^[A-Za-z0-9][\w.:/@[\]-]*$/;
const PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/;

/** What is missing or wrong in the Jira connection. Empty means it can be used. */
export function jiraProblems(j: JiraSettings): string[] {
  const out: string[] = [];
  if (!jiraSite(j.baseUrl)) out.push('The Jira site needs an address like https://example.atlassian.net.');
  if (!/^[^\s@:]+@[^\s@:]+$/.test(j.email)) out.push('Jira needs the email you sign in with.');
  if (j.estimateField && !/^customfield_\d+$/.test(j.estimateField)) out.push('The Jira estimate field is an id like customfield_10016.');
  for (const k of j.projectKeys ?? []) if (!PROJECT_KEY.test(k)) out.push(`"${k}" is not a Jira project key. Use the letters before the dash in a ticket, like DEMO, with commas between several.`);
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
  for (const m of Object.values(s.models ?? {})) if (!MODEL.test(m)) out.push(`"${m}" is not a model name. Use one like sonnet, or a full model id.`);
  const seen = new Set<string>();
  for (const p of s.products ?? []) {
    if (seen.has(p.name.toLowerCase())) out.push(`The product ${p.name} is listed twice.`);
    seen.add(p.name.toLowerCase());
    if (!PROJECT_KEY.test(p.project)) out.push(`The product ${p.name} needs a Jira project key, like DEMO.`);
  }
  return out;
}
