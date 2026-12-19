import type {
  ChangedFile, CheckAnnotation, CheckSummary, FailedCheck, Forge, Lookup, PrNews, PullRequest, PullRequestRef, PullRequestSummary, ReviewThread, ReviewThreadDetail,
} from '@jidoka/core';
import type { Exec } from './exec.js';

const PR_FIELDS = 'number,url,title,body,headRefName,baseRefName,headRefOid,state,isDraft,mergeable,reviewDecision';
const NOT_FOUND = /could not resolve to a (pullrequest|repository)|not found|no pull requests? found|HTTP 404/i;

const unavailable = (error: string): Lookup<never> => ({ kind: 'unavailable', error: error.trim().slice(0, 300) || 'command failed' });

interface RawPr {
  number: number; url: string; title: string; body: string; headRefName: string; baseRefName: string;
  headRefOid: string; state: string; isDraft: boolean; mergeable: string; reviewDecision: string | null;
}

function toPr(repo: string, r: RawPr): PullRequest {
  const state = r.state === 'MERGED' ? 'merged' : r.state === 'CLOSED' ? 'closed' : 'open';
  const mergeable = r.mergeable === 'MERGEABLE' ? 'mergeable' : r.mergeable === 'CONFLICTING' ? 'conflicting' : 'unknown';
  const rd = r.reviewDecision === 'APPROVED' ? 'approved' : r.reviewDecision === 'CHANGES_REQUESTED' ? 'changes_requested' : r.reviewDecision === 'REVIEW_REQUIRED' ? 'review_required' : null;
  return { repo, number: r.number, url: r.url, title: r.title, body: r.body ?? '', headBranch: r.headRefName, baseBranch: r.baseRefName, headSha: r.headRefOid, state, draft: r.isDraft, mergeable, reviewDecision: rd };
}

export class GitHubForge implements Forge {
  constructor(private readonly gh: Exec) {}

  /** Runs `gh`, parses JSON. Failure is "unavailable", never an empty answer (I1, E2). */
  private async json<T>(args: string[], input?: string): Promise<{ ok: true; value: T } | { ok: false; notFound: boolean; error: string }> {
    const r = await this.gh(args, input === undefined ? undefined : { input });
    if (r.code !== 0) return { ok: false, notFound: NOT_FOUND.test(r.stderr), error: r.stderr };
    try { return { ok: true, value: JSON.parse(r.stdout) as T }; } catch { return { ok: false, notFound: false, error: 'unparseable output' }; }
  }

  private graphql<T>(query: string, variables: Record<string, unknown>) {
    return this.json<{ data?: T; errors?: { message: string }[] }>(['api', 'graphql', '--input', '-'], JSON.stringify({ query, variables }));
  }

  async getPullRequest(ref: PullRequestRef): Promise<Lookup<PullRequest>> {
    const r = await this.json<RawPr>(['pr', 'view', String(ref.number), '--repo', ref.repo, '--json', PR_FIELDS]);
    if (r.ok) return { kind: 'found', value: toPr(ref.repo, r.value) };
    return r.notFound ? { kind: 'absent' } : unavailable(r.error);
  }

  async findPullRequestByBranch(repo: string, branch: string): Promise<Lookup<PullRequest>> {
    const r = await this.json<RawPr[]>(['pr', 'list', '--repo', repo, '--head', branch, '--state', 'all', '--limit', '10', '--json', PR_FIELDS]);
    if (!r.ok) return unavailable(r.error);
    if (r.value.length === 0) return { kind: 'absent' };
    // An open pull request for the branch beats an older closed one.
    const pick = r.value.find((p) => p.state === 'OPEN') ?? r.value[0]!;
    return { kind: 'found', value: toPr(repo, pick) };
  }

  /** A search hit is a candidate, not proof (C1): callers must still check it names the ticket. */
  async searchPullRequests(repo: string, text: string): Promise<Lookup<PullRequest[]>> {
    const r = await this.json<RawPr[]>(['pr', 'list', '--repo', repo, '--search', text, '--state', 'all', '--limit', '20', '--json', PR_FIELDS]);
    return r.ok ? { kind: 'found', value: r.value.map((p) => toPr(repo, p)) } : unavailable(r.error);
  }

  async listOpenPullRequests(repo: string, limit = 50): Promise<Lookup<PullRequestSummary[]>> {
    const r = await this.json<{ number: number; title: string; url: string; author?: { login?: string } | null; isDraft: boolean; updatedAt?: string }[]>(['pr', 'list', '--repo', repo, '--state', 'open', '--limit', String(limit), '--json', 'number,title,url,author,isDraft,updatedAt']);
    if (!r.ok) return r.notFound ? { kind: 'absent' } : unavailable(r.error);
    return { kind: 'found', value: r.value.map((p) => ({ number: p.number, title: p.title, url: p.url, draft: p.isDraft, ...(p.author?.login ? { author: p.author.login } : {}), ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}) })) };
  }

  async changedFiles(ref: PullRequestRef): Promise<Lookup<ChangedFile[]>> {
    const r = await this.json<{ files: ChangedFile[] }>(['pr', 'view', String(ref.number), '--repo', ref.repo, '--json', 'files']);
    if (!r.ok) return r.notFound ? { kind: 'absent' } : unavailable(r.error);
    return { kind: 'found', value: r.value.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions })) };
  }

  /** A huge diff makes `gh` refuse; that is "unavailable", and the caller then checks nothing rather than guessing. */
  async pullRequestDiff(ref: PullRequestRef): Promise<Lookup<string>> {
    const r = await this.gh(['pr', 'diff', String(ref.number), '--repo', ref.repo]);
    if (r.code !== 0) return NOT_FOUND.test(r.stderr) ? { kind: 'absent' } : unavailable(r.stderr);
    return { kind: 'found', value: r.stdout };
  }

  async prNews(ref: PullRequestRef): Promise<Lookup<PrNews>> {
    const [owner, name] = ref.repo.split('/');
    const q = `query($o:String!,$n:String!,$num:Int!){repository(owner:$o,name:$n){pullRequest(number:$num){state mergeable viewerDidAuthor commits(last:1){nodes{commit{committedDate statusCheckRollup{state}}}}latestOpinionatedReviews(last:50){nodes{state submittedAt}}reviewThreads(last:100){nodes{isResolved comments(last:50){nodes{createdAt state viewerDidAuthor}}}}}}}`;
    const r = await this.graphql<any>(q, { o: owner, n: name, num: ref.number });
    if (!r.ok) return r.notFound ? { kind: 'absent' } : unavailable(r.error);
    if (r.value.errors?.length) { const e = r.value.errors.map((x) => x.message).join('; '); return NOT_FOUND.test(e) ? { kind: 'absent' } : unavailable(e); }
    const pr: any = (r.value.data as any)?.repository?.pullRequest;
    if (!pr) return { kind: 'absent' };
    const own = !!pr.viewerDidAuthor;
    const head = pr.commits.nodes[0]?.commit;
    const rollup = head?.statusCheckRollup?.state;
    const newest = (times: string[]) => times.filter(Boolean).sort().pop();
    const asked = newest(pr.latestOpinionatedReviews.nodes.filter((v: any) => v.state === 'CHANGES_REQUESTED').map((v: any) => v.submittedAt));
    const waiting = newest(pr.reviewThreads.nodes.filter((t: any) => !t.isResolved).map((t: any) => {
      const said = t.comments.nodes.filter((c: any) => c.state !== 'PENDING');
      const last = said[said.length - 1];
      return last && !last.viewerDidAuthor && (own || said.some((c: any) => c.viewerDidAuthor)) ? last.createdAt : '';
    }));
    return { kind: 'found', value: {
      own, state: pr.state === 'MERGED' ? 'merged' : pr.state === 'CLOSED' ? 'closed' : 'open',
      checks: !rollup ? 'none' : rollup === 'SUCCESS' ? 'passing' : rollup === 'FAILURE' || rollup === 'ERROR' ? 'failing' : 'pending',
      mergeable: pr.mergeable === 'MERGEABLE' ? 'mergeable' : pr.mergeable === 'CONFLICTING' ? 'conflicting' : 'unknown',
      ...(asked && !(head?.committedDate > asked) ? { changesRequestedAt: asked } : {}),
      ...(waiting ? { waitingCommentAt: waiting } : {}),
    } };
  }

  /** Unresolved state needs the graph API; the simple view cannot answer it (C2). */
  async reviewThreads(ref: PullRequestRef): Promise<Lookup<ReviewThread[]>> {
    const [owner, name] = ref.repo.split('/');
    const q = `query($o:String!,$n:String!,$num:Int!,$after:String){repository(owner:$o,name:$n){pullRequest(number:$num){reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{id isResolved path first:comments(first:1){nodes{author{login}}} last:comments(last:1){nodes{createdAt author{login}}}}}}}}`;
    const out: ReviewThread[] = [];
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const r = await this.graphql<any>(q, { o: owner, n: name, num: ref.number, after });
      if (!r.ok) return unavailable(r.error);
      if (r.value.errors?.length) return unavailable(r.value.errors.map((e) => e.message).join('; '));
      const conn: any = (r.value.data as any)?.repository?.pullRequest?.reviewThreads;
      if (!conn) return { kind: 'absent' };
      for (const t of conn.nodes) {
        const last = t.last.nodes[0], first = t.first.nodes[0];
        out.push({ id: t.id, ...(t.path ? { path: t.path } : {}), resolved: !!t.isResolved, lastCommentAt: last?.createdAt ?? '', lastCommentAuthor: last?.author?.login ?? '', firstCommentAuthor: first?.author?.login ?? '' });
      }
      if (!conn.pageInfo.hasNextPage) return { kind: 'found', value: out };
      after = conn.pageInfo.endCursor;
    }
    return unavailable('too many review threads to page through'); // never return a silently truncated list
  }

  /** The conversations still open, with the words in them. The person's own unsent replies are left out. */
  async unresolvedThreads(ref: PullRequestRef): Promise<Lookup<ReviewThreadDetail[]>> {
    const [owner, name] = ref.repo.split('/');
    const q = `query($o:String!,$n:String!,$num:Int!,$after:String){repository(owner:$o,name:$n){pullRequest(number:$num){reviewThreads(first:50,after:$after){pageInfo{hasNextPage endCursor}nodes{id isResolved isOutdated path line comments(first:30){nodes{author{login} body createdAt state}}}}}}}`;
    const out: ReviewThreadDetail[] = [];
    let after: string | null = null;
    for (let page = 0; page < 20; page++) {
      const r = await this.graphql<any>(q, { o: owner, n: name, num: ref.number, after });
      if (!r.ok) return unavailable(r.error);
      if (r.value.errors?.length) return unavailable(r.value.errors.map((e) => e.message).join('; '));
      const conn: any = (r.value.data as any)?.repository?.pullRequest?.reviewThreads;
      if (!conn) return { kind: 'absent' };
      for (const t of conn.nodes) {
        if (t.isResolved) continue;
        const comments = (t.comments.nodes as any[]).filter((c) => c.state !== 'PENDING').map((c) => ({ author: c.author?.login ?? '', body: String(c.body ?? ''), createdAt: c.createdAt ?? '' }));
        if (!comments.length) continue;
        out.push({ id: t.id, ...(t.path ? { path: t.path } : {}), ...(t.line ? { line: t.line } : {}), outdated: !!t.isOutdated, comments });
      }
      if (!conn.pageInfo.hasNextPage) return { kind: 'found', value: out };
      after = conn.pageInfo.endCursor;
    }
    return unavailable('too many review threads to page through'); // never a silently truncated list
  }

  /** Posts a reply on a review thread now. Without a pending review attached, the reply is public as soon as it is created. */
  async replyToThread(threadId: string, body: string): Promise<{ ok: true } | { ok: false; error: string }> {
    const r = await this.graphql<any>(`mutation($input:AddPullRequestReviewThreadReplyInput!){addPullRequestReviewThreadReply(input:$input){comment{id state}}}`, { input: { pullRequestReviewThreadId: threadId, body } });
    if (!r.ok) return { ok: false, error: r.error.trim() || 'could not post the reply' };
    if (r.value.errors?.length) return { ok: false, error: r.value.errors.map((e) => e.message).join('; ') };
    const state = (r.value.data as any)?.addPullRequestReviewThreadReply?.comment?.state;
    return state === 'SUBMITTED' ? { ok: true } : { ok: false, error: `the reply was created in state ${state ?? 'unknown'}, expected SUBMITTED` };
  }

  async annotations(ref: PullRequestRef): Promise<Lookup<CheckAnnotation[]>> {
    const pr = await this.getPullRequest(ref);
    if (pr.kind !== 'found') return pr.kind === 'absent' ? { kind: 'absent' } : pr;
    const runs = await this.json<{ check_runs: { id: number; name: string; output?: { annotations_count?: number } }[] }>(['api', `repos/${ref.repo}/commits/${pr.value.headSha}/check-runs?per_page=100`]);
    if (!runs.ok) return unavailable(runs.error);
    const out: CheckAnnotation[] = [];
    for (const run of runs.value.check_runs) {
      if (!run.output?.annotations_count) continue;
      const a = await this.json<{ path: string; start_line: number; annotation_level: string; title?: string; message: string }[]>(['api', `repos/${ref.repo}/check-runs/${run.id}/annotations?per_page=100`]);
      if (!a.ok) return unavailable(a.error); // one failed read must not look like "no annotations"
      for (const x of a.value) {
        if (x.annotation_level !== 'warning' && x.annotation_level !== 'failure') continue;
        out.push({ check: run.name, path: x.path, line: x.start_line, level: x.annotation_level, title: x.title || x.message.slice(0, 120) });
      }
    }
    return { kind: 'found', value: out };
  }

  async checks(ref: PullRequestRef): Promise<Lookup<CheckSummary>> {
    const r = await this.json<{ state?: string; statusCheckRollup: { __typename: string; name?: string; context?: string; status?: string; conclusion?: string; state?: string; detailsUrl?: string; targetUrl?: string }[] }>(['pr', 'view', String(ref.number), '--repo', ref.repo, '--json', 'state,statusCheckRollup']);
    if (!r.ok) return r.notFound ? { kind: 'absent' } : unavailable(r.error);
    const failing: FailedCheck[] = [];
    let pending = false;
    for (const c of r.value.statusCheckRollup ?? []) {
      const url = c.detailsUrl || c.targetUrl;
      const failed = (result = '') => failing.push({ name: c.name ?? c.context ?? 'unnamed check', result: result.toLowerCase(), ...(url ? { url } : {}) });
      if (c.__typename === 'StatusContext') {
        if (c.state === 'FAILURE' || c.state === 'ERROR') failed(c.state);
        else if (c.state === 'PENDING' || c.state === 'EXPECTED') pending = true;
      } else if (c.status !== 'COMPLETED') pending = true;
      else if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE', 'ACTION_REQUIRED'].includes(c.conclusion ?? '')) failed(c.conclusion);
    }
    return { kind: 'found', value: { state: failing.length ? 'failing' : pending ? 'pending' : 'passing', failing, total: r.value.statusCheckRollup?.length ?? 0, open: r.value.state === 'OPEN' } };
  }

  /** Only a check that ran as a GitHub Actions job has a log here. The job number is the end of its link. */
  async checkLog(ref: PullRequestRef, check: FailedCheck): Promise<Lookup<string>> {
    const job = /\/actions\/runs\/\d+\/job\/(\d+)/.exec(check.url ?? '')?.[1];
    if (!job) return { kind: 'absent' };
    const r = await this.gh(['run', 'view', '--job', job, '--repo', ref.repo, '--log-failed']);
    return r.code === 0 ? { kind: 'found', value: r.stdout } : unavailable(r.stderr);
  }

  /** Reads from the base branch, never the head, so a change cannot edit the rules it is graded by (E2). */
  async readFileAtBase(ref: PullRequestRef, path: string): Promise<Lookup<string>> {
    const pr = await this.getPullRequest(ref);
    if (pr.kind !== 'found') return pr.kind === 'absent' ? { kind: 'absent' } : pr;
    const enc = path.split('/').map(encodeURIComponent).join('/');
    const r = await this.gh(['api', '-H', 'Accept: application/vnd.github.raw', `repos/${ref.repo}/contents/${enc}?ref=${encodeURIComponent(pr.value.baseBranch)}`]);
    if (r.code === 0) return { kind: 'found', value: r.stdout };
    return /HTTP 404|not found/i.test(r.stderr) ? { kind: 'absent' } : unavailable(r.stderr);
  }

  /** Opens a DRAFT pull request; marking it ready is the person's act. */
  async openPullRequest(repo: string, o: { head: string; base: string; title: string; body: string }): Promise<{ ok: true; ref: PullRequestRef } | { ok: false; error: string }> {
    const r = await this.gh(['pr', 'create', '--repo', repo, '--head', o.head, '--base', o.base, '--title', o.title, '--body-file', '-', '--draft'], { input: o.body });
    if (r.code !== 0) return { ok: false, error: r.stderr.trim().slice(0, 300) || 'gh pr create failed' };
    const url = r.stdout.trim().split(/\s+/).pop() ?? '';
    const m = /^https:\/\/[^/\s]+\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(url); // gh's own answer, so it is on the GitHub it was pointed at
    return m ? { ok: true, ref: { repo: m[1]!, number: Number(m[2]), url } } : { ok: false, error: `The pull request may have been created, but its address could not be read from: ${r.stdout.trim().slice(0, 200)}` };
  }

  /** Creates a pending review (no event), so only the person can see and submit it (D2). Replaces an existing pending review only when asked to (the person confirmed it). */
  async createPendingReview(ref: PullRequestRef, summary: string, comments: { path: string; line: number; body: string }[], opts: { replace?: boolean } = {}): Promise<{ ok: true } | { ok: false; error: string; existingPending?: boolean }> {
    const [owner, name] = ref.repo.split('/');
    const look = await this.graphql<any>(`query($o:String!,$n:String!,$num:Int!){repository(owner:$o,name:$n){pullRequest(number:$num){id reviews(states:PENDING,first:1){nodes{id}}}}}`, { o: owner, n: name, num: ref.number });
    if (!look.ok) return { ok: false, error: look.error.trim() || 'could not look up the pull request' };
    const pr = (look.value.data as any)?.repository?.pullRequest;
    if (!pr) return { ok: false, error: 'pull request not found' };
    const existing = pr.reviews.nodes[0]?.id as string | undefined;
    if (existing && !opts.replace) return { ok: false, error: 'a pending review already exists; submit or discard it first', existingPending: true };
    if (existing) {
      // GitHub allows one pending review per person, so the old one has to go first.
      const gone = await this.graphql<any>(`mutation($id:ID!){deletePullRequestReview(input:{pullRequestReviewId:$id}){pullRequestReview{id}}}`, { id: existing });
      if (!gone.ok || gone.value.errors?.length) return { ok: false, error: `could not remove your pending review, so nothing was changed: ${gone.ok ? gone.value.errors!.map((e) => e.message).join('; ') : gone.error.trim()}` };
    }
    const made = await this.graphql<any>(
      `mutation($input:AddPullRequestReviewInput!){addPullRequestReview(input:$input){pullRequestReview{id state}}}`,
      { input: { pullRequestId: pr.id, body: summary, threads: comments.map((c) => ({ path: c.path, line: c.line, body: c.body })) } },
    );
    const hint = (m: string) => (/line could not be resolved/i.test(m) ? `${m} A comment points at a line that is not in the pull request's diff. Untick it and try again.` : m);
    if (!made.ok) return { ok: false, error: hint(made.error.trim() || 'could not create the review') };
    if (made.value.errors?.length) return { ok: false, error: hint(made.value.errors.map((e) => e.message).join('; ')) };
    const state = (made.value.data as any)?.addPullRequestReview?.pullRequestReview?.state;
    if (state !== 'PENDING') return { ok: false, error: `review was created in state ${state ?? 'unknown'}, expected PENDING` };
    return { ok: true };
  }
}
