import type { Forge, Lookup, PullRequestRef } from '../forge.js';
import { compileGlob } from './glob.js';

export const POLICY_PATH = '.jidoka/sensitive-paths';

/** Short on purpose (E2): if everything is sensitive the grade says nothing. */
export const BUILTIN_SENSITIVE: readonly string[] = [
  'migrations/',
  'db/migrate/',
  'auth/',
  '.github/workflows/',
  'Dockerfile',
  'docker-compose*.{yml,yaml}',
  'terraform/',
  '*.tf',
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'Gemfile.lock',
  '.env*',
];

export type ListSource =
  | { kind: 'repo'; path: string } // team policy, read from the base branch
  | { kind: 'builtin'; reason: 'no-policy-file' | 'policy-file-empty' }
  | { kind: 'builtin'; reason: 'lookup-failed'; error?: string }; // could not ask: never say "no file"

export interface SkippedEntry {
  entry: string;
  reason: string;
}

export interface SensitiveList {
  source: ListSource;
  patterns: string[];
  skipped: SkippedEntry[];
  matches: (path: string) => boolean;
}

export function parsePolicy(text: string): { patterns: string[]; skipped: SkippedEntry[] } {
  const patterns: string[] = [];
  const skipped: SkippedEntry[] = [];
  for (const line of text.split(/\r?\n/)) {
    const entry = line.replace(/\s+#.*$/, '').trim();
    if (!entry || entry.startsWith('#')) continue;
    const g = compileGlob(entry);
    if (g.ok) patterns.push(entry);
    else skipped.push({ entry, reason: g.reason });
  }
  return { patterns, skipped };
}

function build(source: ListSource, patterns: string[], skipped: SkippedEntry[]): SensitiveList {
  const tests = patterns.flatMap((p) => {
    const g = compileGlob(p);
    return g.ok ? [g.test] : [];
  });
  return { source, patterns, skipped, matches: (path) => tests.some((t) => t(path)) };
}

/** Reads the list from the pull request's BASE branch only (E2). */
export async function resolveSensitiveList(forge: Pick<Forge, 'readFileAtBase'>, ref: PullRequestRef): Promise<SensitiveList> {
  const found: Lookup<string> = await forge.readFileAtBase(ref, POLICY_PATH);
  if (found.kind === 'unavailable') {
    return build({ kind: 'builtin', reason: 'lookup-failed', ...(found.error ? { error: found.error } : {}) }, [...BUILTIN_SENSITIVE], []);
  }
  if (found.kind === 'absent') return build({ kind: 'builtin', reason: 'no-policy-file' }, [...BUILTIN_SENSITIVE], []);
  const { patterns, skipped } = parsePolicy(found.value);
  if (patterns.length === 0) return build({ kind: 'builtin', reason: 'policy-file-empty' }, [...BUILTIN_SENSITIVE], skipped);
  return build({ kind: 'repo', path: POLICY_PATH }, patterns, skipped);
}

export function describeSource(s: ListSource): string {
  if (s.kind === 'repo') return `team policy (${s.path} on the base branch)`;
  if (s.reason === 'lookup-failed') return 'built-in default list; the policy file could not be checked, so a team list may exist';
  if (s.reason === 'policy-file-empty') return 'built-in default list; the policy file has no usable entries';
  return 'built-in default list; the repository has no policy file';
}
