import { DOC_PATH, TEST_PATH } from './risk/grade.js';

/** What a changed file is for. Decided from its path alone, so it is a count and never a judgement (E1). */
export type Kind = 'code' | 'tests' | 'config' | 'docs';

const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock|go\.sum|composer\.lock)$/;
const CONFIG = /(^|\/)(package\.json|tsconfig[^/]*\.json|Dockerfile[^/]*|\.gitignore|\.gitattributes|\.editorconfig|\.nvmrc|\.npmrc|Makefile)$|(^|\/)\.github\/|(^|\/)\.[a-z]+rc(\.[a-z]+)?$|\.config\.[a-z]+$|\.(ya?ml|toml|ini|env|json)$/i;

export function classify(path: string): Kind | 'lockfile' {
  if (LOCKFILE.test(path)) return 'lockfile';
  if (TEST_PATH.test(path)) return 'tests';
  if (DOC_PATH.test(path) || /(^|\/)docs\//i.test(path)) return 'docs';
  if (CONFIG.test(path)) return 'config';
  return 'code';
}

export interface Slice { kind: Kind; files: number; lines: number; percent: number }
export interface Composition { slices: Slice[]; totalLines: number; lockfileLines: number }

const ORDER: Kind[] = ['code', 'tests', 'config', 'docs'];

/** Lines are additions plus deletions. Lockfiles are left out of the shares: they are generated and would drown everything else. Shares add up to exactly 100. */
export function composition(files: { path: string; additions: number; deletions: number }[]): Composition {
  const by = new Map<Kind, { files: number; lines: number }>();
  let lockfileLines = 0;
  for (const f of files) {
    const k = classify(f.path);
    const n = f.additions + f.deletions;
    if (k === 'lockfile') { lockfileLines += n; continue; }
    const cur = by.get(k) ?? { files: 0, lines: 0 };
    by.set(k, { files: cur.files + 1, lines: cur.lines + n });
  }
  const present = ORDER.filter((k) => by.has(k));
  const totalLines = present.reduce((n, k) => n + by.get(k)!.lines, 0);
  // Largest-remainder rounding, so the shares sum to 100 instead of 99 or 101.
  const raw = present.map((k) => (totalLines ? (by.get(k)!.lines * 100) / totalLines : 0));
  const floor = raw.map(Math.floor);
  let left = totalLines ? 100 - floor.reduce((a, b) => a + b, 0) : 0;
  const order = raw.map((r, i) => ({ i, rem: r - floor[i]! })).sort((a, b) => b.rem - a.rem);
  for (const o of order) { if (left <= 0) break; floor[o.i]!++; left--; }
  return { slices: present.map((k, i) => ({ kind: k, files: by.get(k)!.files, lines: by.get(k)!.lines, percent: floor[i]! })), totalLines, lockfileLines };
}

const LABEL: Record<Kind, string> = { code: '🧩 Code', tests: '🧪 Tests', config: '⚙️ Config', docs: '📝 Docs' };
const BAR = 20;
const bar = (pct: number, lines: number) => { const n = lines > 0 ? Math.max(1, Math.round((pct / 100) * BAR)) : 0; return '█'.repeat(n) + '░'.repeat(BAR - n); };

/** A table for a pull request description. Plain markdown, so it renders anywhere GitHub does. Empty when there is nothing to show. */
export function renderComposition(files: { path: string; additions: number; deletions: number }[]): string {
  const c = composition(files);
  if (c.slices.length === 0) return '';
  const rows = c.slices.map((s) => `| ${LABEL[s.kind]} | ${s.files} | ${s.lines} | \`${bar(s.percent, s.lines)}\` ${s.lines > 0 && s.percent === 0 ? '<1' : s.percent}% |`);
  const note = c.lockfileLines ? `\n\n_Lockfile changes (${c.lockfileLines} lines) are not counted._` : '';
  return `| Makeup | Files | Lines | Share |\n|---|---:|---:|---|\n${rows.join('\n')}${note}`;
}
