import type { Outcome, OutcomeReason, Run, RunStatus, Usage } from './model.js';
import { groupKey } from './model.js';

/**
 * Reading what a run says about itself (A1). The agent program is run in a mode that emits one JSON
 * event per line; the closing "result" event states why it stopped and what it spent. Status is
 * derived from that, never from prose.
 */

export interface ResultEvent {
  type: 'result';
  subtype?: string;
  isError: boolean;
  apiStatus?: number;
  /** The final message. For prose runs this is the deliverable. */
  text: string;
  costUsd?: number;
  tokensIn?: number;
  tokensOut?: number;
  turns?: number;
}

export interface StreamEvent {
  type: string;
  raw: Record<string, unknown>;
}

const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Parse a JSONL stream. A line that is not JSON is skipped: a torn final line must not lose the rest. */
export function parseStream(text: string): StreamEvent[] {
  const out: StreamEvent[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const raw = JSON.parse(trimmed) as Record<string, unknown>;
      if (raw && typeof raw === 'object' && typeof raw.type === 'string') out.push({ type: raw.type, raw });
    } catch {
      // torn or non-JSON line
    }
  }
  return out;
}

/**
 * The closing result event, if any. Events marked as the seeded prompt are never evidence of what
 * the run did, so they are ignored here and by any scan for what a run did (A1).
 */
export function closingResult(events: StreamEvent[]): ResultEvent | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const e = events[i]!;
    if (e.type !== 'result') continue;
    const r = e.raw;
    const usage = (r.usage ?? {}) as Record<string, unknown>;
    // Input tokens include cache reads and writes: they were sent, and they were billed.
    const parts = [num(usage.input_tokens), num(usage.cache_read_input_tokens), num(usage.cache_creation_input_tokens)];
    const tokensIn = parts.some((p) => p !== undefined) ? parts.reduce<number>((a, p) => a + (p ?? 0), 0) : undefined;
    const ev: ResultEvent = {
      type: 'result',
      isError: r.is_error === true,
      text: typeof r.result === 'string' ? r.result : '',
    };
    if (typeof r.subtype === 'string') ev.subtype = r.subtype;
    const api = num(r.api_error_status);
    if (api !== undefined) ev.apiStatus = api;
    const cost = num(r.total_cost_usd);
    if (cost !== undefined) ev.costUsd = cost;
    if (tokensIn !== undefined) ev.tokensIn = tokensIn;
    const out = num(usage.output_tokens);
    if (out !== undefined) ev.tokensOut = out;
    const turns = num(r.num_turns);
    if (turns !== undefined) ev.turns = turns;
    return ev;
  }
  return undefined;
}

export interface Evidence {
  /** Exit code, if the process has ended. Says the run is OVER; the result event says WHY. */
  exitCode?: number;
  /** True when the process was ended by a signal (stopped by the person or the system). */
  signalled?: boolean;
  events?: StreamEvent[];
  /** Number of structured questions parsed from the final message (see extractQuestions). */
  questionCount?: number;
}

/**
 * Classify how a run ended. Returns "running" only when there is no evidence it has ended.
 *
 * - An error flag overrules a "success" subtype: a run whose call failed can report success and exit 1.
 * - Running out of turns is not a crash: it is resumable, and a retry would repeat nothing useful.
 * - A signalled exit is "stopped", not "failed".
 */
export function classifyOutcome(ev: Evidence): Outcome {
  const result = ev.events ? closingResult(ev.events) : undefined;
  const ended = ev.exitCode !== undefined || ev.signalled === true || result !== undefined;
  if (!ended) return { status: 'running', reason: 'unknown', resumable: false };

  if (ev.signalled) return { status: 'stopped', reason: 'signalled', resumable: true };

  if (result) {
    if (result.isError) {
      if (result.apiStatus !== undefined) {
        // Nothing ran. A retry fails identically, so it is not offered as resumable.
        return { status: 'failed', reason: 'api_error', apiStatus: result.apiStatus, resumable: false };
      }
      return { status: 'failed', reason: 'error', resumable: true };
    }
    if (result.subtype === 'error_max_turns') return { status: 'failed', reason: 'turn_limit', resumable: true };
    if (result.subtype && result.subtype !== 'success') return { status: 'failed', reason: 'error', resumable: true };
    if (ev.exitCode !== undefined && ev.exitCode !== 0) return { status: 'failed', reason: 'error', resumable: true };
    // A final message that ends on questions is a stop for a decision, not a completion.
    if ((ev.questionCount ?? 0) > 0) return { status: 'blocked', reason: 'success', resumable: true };
    return { status: 'complete', reason: 'success', resumable: false };
  }

  // No closing event: all we have is the exit code.
  if (ev.exitCode === 0) return { status: 'complete', reason: 'unknown', resumable: false };
  if (ev.exitCode !== undefined && ev.exitCode >= 128) return { status: 'stopped', reason: 'signalled', resumable: true };
  return { status: 'failed', reason: 'crashed', resumable: true };
}

/** What to write to a run record once the evidence is in. Used live and when settling on startup (A4). */
export function outcomePatch(ev: Evidence, now: string): Partial<Run> {
  const outcome = classifyOutcome(ev);
  if (outcome.status === 'running') return {};
  const result = ev.events ? closingResult(ev.events) : undefined;
  const patch: Partial<Run> = { status: outcome.status as RunStatus, reason: outcome.reason as OutcomeReason, finishedAt: now };
  if (ev.exitCode !== undefined) patch.exitCode = ev.exitCode;
  if (result) {
    const usage: Usage = {};
    if (result.costUsd !== undefined) usage.costUsd = result.costUsd;
    if (result.tokensIn !== undefined) usage.tokensIn = result.tokensIn;
    if (result.tokensOut !== undefined) usage.tokensOut = result.tokensOut;
    if (result.turns !== undefined) usage.turns = result.turns;
    if (Object.keys(usage).length > 0) patch.usage = usage;
    // Captured even when empty, so a finished empty answer differs from a run still going (F1).
    patch.findings = result.text;
    patch.findingsCapturedAt = now;
  }
  return patch;
}

/**
 * The build a Continue picks up (A2): the newest one, when it stopped partway and its branch and checkout are on
 * record. A call the model refused on the first turn did nothing and fails the same way again, so only one that had
 * got further counts. Once a pull request is open the build is over.
 */
export function buildToContinue(runs: Run[]): (Run & { repo: string; branch: string; checkoutPath: string }) | undefined {
  const builds = runs.filter((r) => r.kind === 'implement').sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
  const last = builds[builds.length - 1];
  if (!last || builds.some((r) => r.prUrl)) return undefined;
  const { repo, branch, checkoutPath } = last;
  if (!repo || !branch || !checkoutPath) return undefined;
  const partway = last.status === 'stopped' || (last.status === 'failed' && (last.reason !== 'api_error' || (last.usage?.turns ?? 0) > 1));
  return partway ? { ...last, repo, branch, checkoutPath } : undefined;
}

/** Sum what a task cost across all its runs. Absent figures stay absent; turns are never summed (A2). */
export function aggregateUsage(runs: Pick<Run, 'usage'>[]): Omit<Usage, 'turns'> | undefined {
  let any = false;
  const total: Omit<Usage, 'turns'> = {};
  for (const r of runs) {
    const u = r.usage;
    if (!u) continue;
    if (u.costUsd !== undefined) { total.costUsd = (total.costUsd ?? 0) + u.costUsd; any = true; }
    if (u.tokensIn !== undefined) { total.tokensIn = (total.tokensIn ?? 0) + u.tokensIn; any = true; }
    if (u.tokensOut !== undefined) { total.tokensOut = (total.tokensOut ?? 0) + u.tokensOut; any = true; }
  }
  return any ? total : undefined;
}

/** Group runs into logical tasks by where the work is, newest run heading each group (A2). */
export function groupRuns(runs: Run[]): { key: string; runs: Run[]; newest: Run }[] {
  const groups = new Map<string, Run[]>();
  for (const r of runs) {
    const k = groupKey(r);
    const list = groups.get(k) ?? [];
    list.push(r);
    groups.set(k, list);
  }
  const out = [...groups.entries()].map(([key, list]) => {
    const sorted = [...list].sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id));
    return { key, runs: sorted, newest: sorted[sorted.length - 1]! };
  });
  return out.sort((a, b) => b.newest.startedAt.localeCompare(a.newest.startedAt));
}

// ---------------------------------------------------------------- structured questions (F7)

export interface QuestionOption { label: string; detail?: string; recommended?: boolean }
export interface Question { header: string; question: string; options: QuestionOption[] }

const FENCE = /```jidoka-questions\s*\n([\s\S]*?)\n```/;

/**
 * Pull a machine-readable block of open decisions out of a final message. Malformed input yields no
 * questions rather than an error: the prose is still there for a person to read. At most one option
 * per question is recommended, and 2-5 options are kept.
 */
export function extractQuestions(finalMessage: string): { questions: Question[]; stripped: string } {
  const m = FENCE.exec(finalMessage);
  if (!m) return { questions: [], stripped: finalMessage };
  const stripped = finalMessage.replace(FENCE, '').replace(/\n{3,}/g, '\n\n').trimEnd();
  let parsed: unknown;
  try { parsed = JSON.parse(m[1]!); } catch { return { questions: [], stripped }; }
  const list = Array.isArray(parsed) ? parsed : (parsed as { questions?: unknown })?.questions;
  if (!Array.isArray(list)) return { questions: [], stripped };
  const questions: Question[] = [];
  for (const q of list) {
    if (!q || typeof q !== 'object') continue;
    const o = q as Record<string, unknown>;
    if (typeof o.question !== 'string' || !o.question.trim() || !Array.isArray(o.options)) continue;
    const options: QuestionOption[] = [];
    let recommendedSeen = false;
    for (const opt of o.options) {
      if (!opt || typeof opt !== 'object') continue;
      const p = opt as Record<string, unknown>;
      if (typeof p.label !== 'string' || !p.label.trim()) continue;
      const option: QuestionOption = { label: p.label.trim() };
      if (typeof p.detail === 'string' && p.detail.trim()) option.detail = p.detail.trim();
      if (p.recommended === true && !recommendedSeen) { option.recommended = true; recommendedSeen = true; }
      options.push(option);
    }
    if (options.length < 2) continue;
    const header = typeof o.header === 'string' && o.header.trim() ? o.header.trim() : o.question.trim().slice(0, 24);
    questions.push({ header, question: o.question.trim(), options: options.slice(0, 5) });
  }
  return { questions, stripped };
}

export interface Activity {
  /** One plain line on what the run did last. Absent until it has done something readable. */
  line?: string;
  /** Tool calls so far, so a person can tell a busy run from a stuck one. */
  steps: number;
}

const clip = (t: string, n = 120) => { const one = t.replace(/\s+/g, ' ').trim(); return one.length > n ? `${one.slice(0, n - 1)}…` : one; };
const str = (v: unknown) => (typeof v === 'string' ? v : undefined);

function describeTool(name: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const file = str(i.file_path) ?? str(i.path) ?? str(i.notebook_path);
  switch (name) {
    case 'Read': return file ? `Reading ${file}` : 'Reading a file';
    case 'Edit': case 'MultiEdit': case 'NotebookEdit': return file ? `Editing ${file}` : 'Editing a file';
    case 'Write': return file ? `Writing ${file}` : 'Writing a file';
    case 'Bash': return str(i.command) ? `Running: ${clip(str(i.command)!, 90)}` : 'Running a command';
    case 'Grep': case 'Glob': return str(i.pattern) ? `Searching for ${clip(str(i.pattern)!, 60)}` : 'Searching the code';
    case 'TodoWrite': return 'Updating its plan';
    default: return `Using ${name}`;
  }
}

/** Everything a run did, one plain line each, oldest first, read from its own event stream (A1). */
export function activityLog(events: StreamEvent[]): { lines: string[]; steps: number } {
  let steps = 0;
  const lines: string[] = [];
  for (const e of events) {
    if (e.type !== 'assistant') continue;
    const content = (e.raw.message as { content?: unknown } | undefined)?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content as Record<string, unknown>[]) {
      if (c?.type === 'tool_use') { steps++; lines.push(describeTool(String(c.name), c.input)); }
      else if (c?.type === 'text' && typeof c.text === 'string' && c.text.trim()) lines.push(clip(c.text));
    }
  }
  return { lines, steps };
}

/** What a run is doing now: the last line of its log, so the live card and the history never word it differently. */
export function latestActivity(events: StreamEvent[]): Activity {
  const { lines, steps } = activityLog(events);
  const line = lines[lines.length - 1];
  return line ? { line, steps } : { steps };
}
