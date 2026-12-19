import type { Forge, PullRequestRef } from './forge.js';
import type { Run, WorkItem } from './model.js';
import { readPlan } from './plan.js';
import { newReviewComment } from './policies.js';
import type { Store } from './store.js';

/** What a pull request looks like from outside, read in one go. Only what the inbox and notifications need. */
export interface PrNews {
  /** The person opened it. On someone else's, its checks, conflicts and requested changes are that person's to deal with. */
  own: boolean;
  state: 'open' | 'merged' | 'closed';
  checks: 'passing' | 'failing' | 'pending' | 'none';
  mergeable: 'mergeable' | 'conflicting' | 'unknown';
  /** When changes were last requested, if nothing has been committed since. After a new commit it is the reviewer's turn. */
  changesRequestedAt?: string;
  /** The newest comment nobody has answered for the person, on their pull request or in a thread they took part in. */
  waitingCommentAt?: string;
}

/** The last look at a work item's pull request, kept so a change is noticed once, and after a restart too (A6). */
export interface PrWatch extends PrNews { workItemId: string; url: string }

export type PrChange = 'checks_failed' | 'conflicts' | 'changes_requested' | 'comment' | 'merged' | 'closed';

/**
 * What became true since the last look. Each is a transition, so a state that lasts is told once (A6). `prev` is
 * undefined at the first look, when nothing can be said to have changed.
 */
export function prChanges(prev: PrNews | undefined, now: PrNews): PrChange[] {
  if (!prev) return [];
  const out: PrChange[] = [];
  if (now.state !== 'open') return now.own && prev.state === 'open' ? [now.state] : [];
  if (now.own) {
    if (now.checks === 'failing' && prev.checks !== 'failing') out.push('checks_failed');
    if (now.mergeable === 'conflicting' && prev.mergeable !== 'conflicting') out.push('conflicts');
    if (now.changesRequestedAt && now.changesRequestedAt > (prev.changesRequestedAt ?? '')) out.push('changes_requested');
  }
  const seen = (n: PrNews) => ({ unresolvedCount: n.waitingCommentAt ? 1 : 0, ...(n.waitingCommentAt ? { newestCommentAt: n.waitingCommentAt } : {}) });
  if (newReviewComment(seen(prev), seen(now))) out.push('comment');
  return out;
}

/** What on an open pull request waits for the person, as short phrases for one line. Empty means nothing does. */
export function prNeeds(n: PrNews): string[] {
  if (n.state !== 'open') return [];
  return [
    n.own && n.checks === 'failing' && 'Checks are failing',
    n.own && n.mergeable === 'conflicting' && 'Conflicts with its base branch',
    n.own && !!n.changesRequestedAt && 'Changes requested',
    !!n.waitingCommentAt && (n.own ? 'A comment is waiting for you' : 'Someone answered your comment'),
  ].filter((x): x is string => !!x);
}

const SAID: Record<PrChange, string> = {
  checks_failed: 'Checks failed', conflicts: 'It now has conflicts', changes_requested: 'Changes were requested',
  comment: 'New review comment', merged: 'It was merged', closed: 'It was closed without merging',
};

export interface Notice { workItemId: string; title: string; body: string }

/** What to say when a run ends, or nothing: the person stopped it themselves, so they know. */
export function runNotice(run: Run, item: Pick<WorkItem, 'id' | 'title'>): Notice | undefined {
  const say = (body: string): Notice => ({ workItemId: item.id, title: item.title, body });
  const what: Partial<Record<Run['kind'], [doing: string, done: string]>> = {
    implement: ['The build', run.prUrl ? 'Built, and a draft pull request is open' : 'The build ended without a pull request'],
    refine: ['The refinement', run.findings?.trim() ? 'Proposed ticket text is ready to read' : 'The refinement ended without proposing anything'],
    spike: ['The spike', run.findings?.trim() ? 'Findings are ready to read' : 'The spike ended without saying anything'],
    decompose: ['The split', run.findings?.trim() ? 'A proposed split is ready to read' : 'The split ended without proposing anything'],
    review: ['The review', 'The review is ready to read'],
    address_comments: ['The run addressing comments', 'The comments have been worked through'],
    fix_checks: ['The run fixing checks', 'The failing checks have been worked through'],
    resolve_conflicts: ['The run resolving conflicts', 'The conflicts have been worked through'],
  };
  const [doing, done] = what[run.kind] ?? ['The run', 'The run has finished'];
  // These three leave a report, or nothing, when they worked. Plain words there are what went wrong, such as a refused push.
  const stuck = ['address_comments', 'fix_checks', 'resolve_conflicts'].includes(run.kind) && !!run.findings?.trim() && !run.findings.startsWith('{');
  if (run.status === 'complete') return say(stuck ? `${doing} could not deliver its work` : done);
  if (run.status === 'blocked') return say(readPlan(run.findings) ? 'It needs your approval before building' : `${doing} stopped to ask you something`);
  if (run.status === 'failed') return say(run.reason === 'turn_limit' ? `${doing} ran out of turns before it finished` : `${doing} failed`);
  return undefined;
}

/** More than a few at once, as after a night away, become one line instead of a pile. */
export function gather(notices: Notice[], max = 3): { workItemId?: string; title: string; body: string }[] {
  if (notices.length <= max) return notices;
  return [{ title: `News on ${notices.length} work items`, body: notices.map((n) => n.title).join(', ').slice(0, 180) }];
}

export interface PrWatcherDeps {
  store: Pick<Store, 'listWorkItems' | 'runsForWorkItem' | 'listPrWatches' | 'savePrWatch'>;
  forge: () => Pick<Forge, 'prNews'>;
  prRef: (workItemId: string) => PullRequestRef | undefined;
  now?: () => Date;
}

/** Looks at every open pull request in the inbox and says what changed. The only thing that polls (A6). */
export class PrWatcher {
  private readonly since: string;
  private looked = false;
  private going: Promise<SweepResult> | undefined;
  constructor(private readonly d: PrWatcherDeps) { this.since = (d.now?.() ?? new Date()).toISOString(); }

  /** A look already under way is shared, so two never overlap and tell the same thing twice. */
  sweep(): Promise<SweepResult> { return (this.going ??= this.look().finally(() => { this.going = undefined; })); }

  private async look(): Promise<SweepResult> {
    const { store } = this.d;
    const before = new Map(store.listPrWatches().map((w) => [w.workItemId, w]));
    const first = !this.looked;
    const out: SweepResult = { notices: [], changed: false };
    for (const item of store.listWorkItems()) {
      if (item.hidden) continue; // the person took it off their list, so it is not news
      const ref = this.d.prRef(item.id);
      if (!ref) continue;
      const known = before.get(item.id);
      const prev = known?.url === ref.url ? known : undefined;
      // Merged is final. A closed one can be reopened, which is rare enough to look for once, when the app starts.
      if (prev?.state === 'merged' || (prev?.state === 'closed' && !first)) continue;
      const r = await this.d.forge().prNews(ref);
      if (r.kind === 'unavailable') out.error = r.error || 'no answer'; // the last look stands; it is not news that GitHub did not answer
      if (r.kind !== 'found') continue;
      // GitHub answers "unknown" while it works this out. Taking that for a change would announce the same conflict again.
      const now: PrNews = { ...r.value, mergeable: r.value.mergeable === 'unknown' ? prev?.mergeable ?? 'unknown' : r.value.mergeable };
      const watch: PrWatch = { ...now, workItemId: item.id, url: ref.url };
      if (prev && JSON.stringify(sorted(prev)) === JSON.stringify(sorted(watch))) continue;
      store.savePrWatch(watch);
      out.changed = true;
      // A pull request a build opened a moment ago has no earlier look, yet checks failing on it are news.
      const justOpened = !prev && store.runsForWorkItem(item.id).some((x) => x.prUrl === ref.url && (x.finishedAt ?? '') >= this.since);
      const changes = prChanges(prev ?? (justOpened ? { own: now.own, state: 'open', checks: 'none', mergeable: 'unknown' } : undefined), now);
      if (changes.length) out.notices.push({ workItemId: item.id, title: item.title, body: changes.map((c) => SAID[c]).join('. ') });
    }
    this.looked = true;
    return out;
  }
}

export interface SweepResult { notices: Notice[]; /** Something stored changed, so the inbox should be drawn again. */ changed: boolean; /** GitHub could not be asked about at least one pull request. */ error?: string }

const sorted = (o: object) => Object.entries(o).sort(([a], [b]) => a.localeCompare(b));
