/**
 * The plan a build stops with when it needs the person's approval before it writes code (B3). It carries the
 * choices the agent would make, so approving it answers everything and nothing has to be typed.
 */
export const PLAN_BLOCK = 'jidoka-plan';
const FENCE = new RegExp('```' + PLAN_BLOCK + '\\s*\\n([\\s\\S]*?)(?:\\n```|$)', 'g');

export interface BuildPlan {
  /** Why this could not just be built. */
  why: string;
  steps: string[];
  /** What the agent will do about each open question, unless told otherwise. */
  decisions: string[];
  /** What the person added when they approved it. */
  note?: string;
}

const text = (v: unknown, n: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const list = (v: unknown, max: number) => (Array.isArray(v) ? v : []).map((x) => text(x, 500)).filter(Boolean).slice(0, max);

/**
 * The plan in a run's closing message. A block that is there but cannot be read still means "stopped for
 * approval": taking it for a finished build would push work nobody agreed to, so its raw text is shown instead.
 */
export function parsePlan(message: string | undefined): BuildPlan | undefined {
  const blocks = message ? [...message.matchAll(FENCE)] : [];
  if (!blocks.length) return undefined;
  const raw = blocks[blocks.length - 1]![1] ?? '';
  let o: Record<string, unknown> = {};
  try { o = (JSON.parse(raw) ?? {}) as Record<string, unknown>; } catch { /* shown as it is, below */ }
  const steps = list(o.plan, 12);
  return {
    why: text(o.why, 500) || 'The agent stopped for your approval without saying why.',
    steps: steps.length ? steps : [raw.trim().slice(0, 4000) || 'The agent gave no plan.'],
    decisions: list(o.decisions, 8),
  };
}

/** Stored on the run that stopped. A plain string there is a message instead. */
export const serializePlan = (plan: BuildPlan): string => JSON.stringify({ plan });
export function readPlan(findings: string | undefined): BuildPlan | undefined {
  if (!findings?.startsWith('{"plan":')) return undefined;
  try { return (JSON.parse(findings) as { plan: BuildPlan }).plan; } catch { return undefined; }
}
