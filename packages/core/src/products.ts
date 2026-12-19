import { newPaths } from './scoring/text.js';
import type { PathResolution } from './scoring/types.js';
import type { Product, Settings } from './settings.js';
import { projectOfKey } from './ticket-keys.js';

/** One choice of tickets to list. A product's id can never be a project key or a repository's name, since neither holds a colon. */
export interface TicketSourceChoice { id: string; label: string; project: string; components?: string[] }

/** What can be listed when adding work: each product, and each project unless a product already covers all of it. */
export function ticketSources(s: Pick<Settings, 'jira' | 'products'>): TicketSourceChoice[] {
  if (!s.jira) return [];
  const products = s.products ?? [];
  return [
    ...products.map((p) => ({ id: `product:${p.name}`, label: p.name, project: p.project, ...(p.components ? { components: p.components } : {}) })),
    ...(s.jira.projectKeys ?? []).filter((key) => !products.some((p) => p.project === key && !p.components)).map((key) => ({ id: key, label: `${key} (Jira)`, project: key })),
  ];
}

/**
 * The products a Jira ticket belongs to: those of its project that share a component with it, else those that
 * cover the whole project. A ticket matching none belongs to none. It is never handed to the first in the list (G9).
 */
export function productsForTicket(products: readonly Product[] | undefined, ticket: { key: string; components: readonly string[] }): Product[] {
  const project = projectOfKey(ticket.key);
  const own = (products ?? []).filter((p) => p.project === project);
  const has = new Set(ticket.components.map((c) => c.toLowerCase()));
  const byComponent = own.filter((p) => p.components?.some((c) => has.has(c.toLowerCase())));
  return byComponent.length ? byComponent : own.filter((p) => !p.components?.length);
}

/** Where one path a ticket names was found. No repository when it is in none. */
export interface LocatedPath { path: string; repo?: string; /** Held only by a repository other than the ticket's own. */ elsewhere: boolean }

/**
 * Looks up the paths a ticket names in the files each repository tracks. One run works in one repository, so the
 * candidate holding most of them is taken as the ticket's own, and what only another one holds is said to be elsewhere (G9).
 * A repository whose files could not be read is undefined: "not found" is then not known, so nothing is answered (G3).
 */
export function locatePaths(paths: readonly string[], candidates: readonly string[], files: ReadonlyMap<string, readonly string[] | undefined>): LocatedPath[] | undefined {
  if (!candidates.length || candidates.some((r) => !files.get(r))) return undefined;
  const holds = new Map([...files].map(([repo, list]) => [repo, new Set(paths.filter((p) => {
    const want = p.replace(/^(\.?\/)+/, '');
    return list?.some((f) => f === want || f.endsWith(`/${want}`)); // tickets often leave off the leading folders
  }))]));
  const own = [...candidates].sort((a, b) => holds.get(b)!.size - holds.get(a)!.size)[0]!;
  const located = paths.map((path): LocatedPath => {
    const repo = holds.get(own)!.has(path) ? own : [...holds.keys()].find((r) => holds.get(r)!.has(path));
    return { path, ...(repo ? { repo } : {}), elsewhere: !!repo && repo !== own };
  });
  return located.some((p) => !p.repo) && [...files.values()].some((l) => !l) ? undefined : located;
}

/** The same answer in the shape the readiness check asks for. */
export function resolveNamedPaths(...args: Parameters<typeof locatePaths>): PathResolution | undefined {
  const located = locatePaths(...args);
  return located && { missing: located.filter((p) => !p.repo).map((p) => p.path), onlyElsewhere: located.filter((p) => p.elsewhere).map((p) => p.path) };
}

export interface NamedFile { path: string; state: 'found' | 'elsewhere' | 'new' | 'missing'; repo?: string }

/** Where each file a ticket names was found. One that is nowhere is missing, unless the ticket says it is to be created. */
export function namedFiles(text: string, located: readonly LocatedPath[]): NamedFile[] {
  const fresh = newPaths(text);
  return located.map(({ path, repo, elsewhere }) => (repo ? { path, repo, state: elsewhere ? 'elsewhere' : 'found' } : { path, state: fresh.has(path) ? 'new' : 'missing' }));
}
