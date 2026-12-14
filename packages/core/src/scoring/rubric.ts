import type { Ticket, TicketField, TicketType } from '../tickets.js';
import type { Check, CheckOutcome, Dimension } from './types.js';
import { BUILTIN_CHECKS } from './builtin.js';
import { sectionText } from './text.js';

/**
 * Extending the rubric (G10). Nothing about the criteria may be hard-wired to one team, project or
 * repository. Every extension is validated on the way in; a bad one is dropped and the reason is
 * collected in `problems`, because a check that silently did not run looks exactly like a check that passed.
 */

export interface DeclarativeCheck {
  id: string;
  dimension: Dimension;
  title: string;
  asks: string;
  convention: string;
  weight: number;
  appliesTo?: TicketType[];
  notFor?: TicketType[];
  /** Regex source or plain text, case-insensitive. */
  requireAny?: string[];
  requireAll?: string[];
  requireNone?: string[];
  /** A heading that must be present. */
  requireSection?: string;
  /** A field that must be set. Judged only if the field was fetched. */
  requireField?: 'priority' | 'assignee' | 'parent' | 'components' | 'labels' | 'estimate';
}

export interface RubricConfig {
  disable?: string[];
  /** 0 is legal: report the check but do not score it. */
  weights?: Record<string, number>;
  custom?: unknown[];
  /** Already-loaded module exports. Loading from disk is the caller's job. */
  modules?: unknown[];
}

export interface BuiltRubric {
  checks: Check[];
  problems: string[];
}

const DIMENSIONS: Dimension[] = ['readiness', 'hygiene'];

function compile(pattern: string): RegExp | undefined {
  try { return new RegExp(pattern, 'i'); } catch { return undefined; }
}

function fromDeclarative(spec: DeclarativeCheck, problems: string[]): Check | undefined {
  const tag = `custom check "${String((spec as { id?: unknown }).id)}"`;
  const reqStr = (k: keyof DeclarativeCheck) => typeof spec[k] === 'string' && (spec[k] as string).trim() !== '';
  if (!reqStr('id') || !reqStr('title') || !reqStr('asks') || !reqStr('convention')) { problems.push(`${tag}: id, title, asks and convention are required`); return undefined; }
  if (!DIMENSIONS.includes(spec.dimension)) { problems.push(`${tag}: dimension must be readiness or hygiene`); return undefined; }
  if (typeof spec.weight !== 'number' || spec.weight < 0) { problems.push(`${tag}: weight must be a non-negative number`); return undefined; }

  const compileList = (list: string[] | undefined, label: string): RegExp[] | undefined => {
    if (!list) return [];
    const out: RegExp[] = [];
    for (const p of list) {
      const r = typeof p === 'string' ? compile(p) : undefined;
      if (!r) { problems.push(`${tag}: ${label} pattern ${JSON.stringify(p)} does not compile`); return undefined; }
      out.push(r);
    }
    return out;
  };
  const any = compileList(spec.requireAny, 'requireAny');
  const all = compileList(spec.requireAll, 'requireAll');
  const none = compileList(spec.requireNone, 'requireNone');
  if (!any || !all || !none) return undefined;
  const section = spec.requireSection ? compile(spec.requireSection) : undefined;
  if (spec.requireSection && !section) { problems.push(`${tag}: requireSection pattern does not compile`); return undefined; }

  const check: Check = {
    id: spec.id, dimension: spec.dimension, title: spec.title, asks: spec.asks, convention: spec.convention, weight: spec.weight,
    evaluate: (t: Ticket): CheckOutcome => {
      const text = `${t.title}\n${t.description}`;
      if (spec.requireField) {
        const field = spec.requireField as TicketField;
        if (!t.fetched.includes(field)) return { status: 'skipped', detail: `${field} was not requested` };
        const set = field === 'priority' ? !!t.priority : field === 'assignee' ? !!t.assignee : field === 'parent' ? !!t.parentKey
          : field === 'components' ? t.components.length > 0 : field === 'labels' ? t.labels.length > 0 : t.estimate !== undefined;
        if (!set) return { status: 'fail', detail: `${field} is not set` };
      }
      if (any.length > 0 && !any.some((r) => r.test(text))) return { status: 'fail', detail: 'none of the expected phrases found' };
      if (all.length > 0 && !all.every((r) => r.test(text))) return { status: 'fail', detail: 'some expected phrases are missing' };
      if (none.some((r) => r.test(text))) return { status: 'fail', detail: 'contains something it should not' };
      if (section && sectionText(t.description, section) === undefined) return { status: 'fail', detail: 'required section is missing' };
      return { status: 'pass' };
    },
  };
  if (spec.appliesTo) check.appliesTo = spec.appliesTo;
  if (spec.notFor) check.notFor = spec.notFor;
  return check;
}

function fromModule(entry: unknown, index: number, problems: string[]): Check[] {
  const list = Array.isArray(entry) ? entry : Array.isArray((entry as { checks?: unknown })?.checks) ? (entry as { checks: unknown[] }).checks : undefined;
  if (!list) { problems.push(`module ${index}: must export an array of checks or { checks: [...] }`); return []; }
  const out: Check[] = [];
  for (const c of list) {
    const o = c as Partial<Check> | null;
    const ok = o && typeof o.id === 'string' && typeof o.title === 'string' && typeof o.asks === 'string' && typeof o.convention === 'string'
      && typeof o.weight === 'number' && o.weight >= 0 && (o.dimension === 'readiness' || o.dimension === 'hygiene') && typeof o.evaluate === 'function';
    if (!ok) { problems.push(`module ${index}: a check is missing id, title, asks, convention, weight, dimension or evaluate`); continue; }
    out.push(o as Check);
  }
  return out;
}

/** Built-ins, then configuration applied on top. Never throws. */
export function buildRubric(config: RubricConfig = {}): BuiltRubric {
  const problems: string[] = [];
  let checks = BUILTIN_CHECKS.map((c) => ({ ...c }));

  const known = new Set(checks.map((c) => c.id));
  for (const id of config.disable ?? []) {
    if (!known.has(id)) problems.push(`disable: no check named "${id}"`);
  }
  checks = checks.filter((c) => !(config.disable ?? []).includes(c.id));

  const extra: Check[] = [];
  for (const spec of config.custom ?? []) {
    const c = fromDeclarative(spec as DeclarativeCheck, problems);
    if (c) extra.push(c);
  }
  (config.modules ?? []).forEach((m, i) => extra.push(...fromModule(m, i, problems)));
  // An extension that reuses a built-in id replaces it outright.
  const replaced = new Set(extra.map((c) => c.id));
  checks = [...checks.filter((c) => !replaced.has(c.id)), ...extra];

  for (const [id, w] of Object.entries(config.weights ?? {})) {
    const c = checks.find((x) => x.id === id);
    if (!c) { problems.push(`weights: no check named "${id}"`); continue; }
    if (typeof w !== 'number' || w < 0) { problems.push(`weights: "${id}" must be a non-negative number`); continue; }
    c.weight = w;
  }
  return { checks, problems };
}
