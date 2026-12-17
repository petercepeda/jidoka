import type { ChangedFile } from '../forge.js';
import { POLICY_PATH, describeSource, type SensitiveList } from './policy.js';

export type Level = 'low' | 'medium' | 'high';
const ORDER: Level[] = ['low', 'medium', 'high'];
const higher = (a: Level, b: Level): Level => (ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b);

export const DOC_PATH = /\.(md|txt|rst)$/i;
export const TEST_PATH = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|_test\.[a-z]+$/i;

/** Counted by software and handed to the run as facts (E1). */
export interface RiskFacts {
  filesChanged: number;
  linesChanged: number; // code lines only; documentation files are not counted
  areas: string[]; // top-level folders touched ('.' for root files)
  testFilesChanged: number;
  sourceFilesChanged: number;
  sensitiveHits: string[];
  policyFileChanged: boolean;
}

export interface RiskGrade {
  grade: Level;
  likelihood: Level;
  impact: Level;
  facts: RiskFacts;
  reasons: string[];
  listSource: string;
  skippedEntries: { entry: string; reason: string }[];
}

export function countFacts(files: ChangedFile[], list: SensitiveList): RiskFacts {
  const areas = new Set<string>();
  let lines = 0;
  let tests = 0;
  let source = 0;
  const hits: string[] = [];
  for (const f of files) {
    if (!DOC_PATH.test(f.path)) lines += f.additions + f.deletions; // prose size says little about breakage
    areas.add(f.path.includes('/') ? (f.path.split('/')[0] as string) : '.');
    if (TEST_PATH.test(f.path)) tests++;
    else if (!DOC_PATH.test(f.path)) source++;
    if (list.matches(f.path)) hits.push(f.path);
  }
  return {
    filesChanged: files.length,
    linesChanged: lines,
    areas: [...areas].sort(),
    testFilesChanged: tests,
    sourceFilesChanged: source,
    sensitiveHits: hits,
    policyFileChanged: files.some((f) => f.path === POLICY_PATH),
  };
}

export function gradeRisk(files: ChangedFile[], list: SensitiveList): RiskGrade {
  const facts = countFacts(files, list);
  const reasons: string[] = [];

  let points = 0;
  if (facts.linesChanged > 400) { points += 2; reasons.push(`${facts.linesChanged} lines changed`); }
  else if (facts.linesChanged > 150) { points += 1; reasons.push(`${facts.linesChanged} lines changed`); }
  if (facts.areas.length >= 4) { points += 2; reasons.push(`spreads across ${facts.areas.length} top-level areas`); }
  else if (facts.areas.length >= 2) { points += 1; reasons.push(`touches ${facts.areas.length} top-level areas`); }
  if (facts.sourceFilesChanged > 0 && facts.testFilesChanged === 0) { points += 1; reasons.push('source changed with no test files changed'); }
  const likelihood: Level = points >= 3 ? 'high' : points >= 1 ? 'medium' : 'low';

  let impact: Level = facts.sensitiveHits.length >= 3 ? 'high' : facts.sensitiveHits.length >= 1 ? 'medium' : 'low';
  if (facts.sensitiveHits.length) reasons.push(`touches sensitive paths: ${facts.sensitiveHits.slice(0, 5).join(', ')}`);

  let grade = higher(likelihood, impact);
  if (facts.policyFileChanged) {
    impact = 'high';
    grade = 'high';
    reasons.push(`changes the sensitive-path list itself (${POLICY_PATH})`);
  }
  return { grade, likelihood, impact, facts, reasons, listSource: describeSource(list.source), skippedEntries: list.skipped };
}
