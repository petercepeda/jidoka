import type {
  ChangedFile, CheckAnnotation, CheckSummary, Forge, Lookup, PullRequest, PullRequestRef, ReviewThread,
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

  async changedFiles(ref: PullRequestRef): Promise<Lookup<ChangedFile[]>> {
    const r = await this.json<{ files: ChangedFile[] }>(['pr', 'view', String(ref.number), '--repo', ref.repo, '--json', 'files']);
    if (!r.ok) return r.notFound ? { kind: 'absent' } : unavailable(r.error);
    return { kind: 'found', value: r.value.files.map((f) => ({ path: f.path, additions: f.additions, deletions: f.deletions })) };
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
    const r = await this.json<{ statusCheckRollup: { __typename: string; name?: string; context?: string; status?: string; conclusion?: string; state?: string }[] }>(['pr', 'view', String(ref.number), '--repo', ref.repo, '--json', 'statusCheckRollup']);
    if (!r.ok) return r.notFound ? { kind: 'absent' } : unavailable(r.error);
    const failing: string[] = [];
    let pending = false;
    for (const c of r.value.statusCheckRollup ?? []) {
      const label = c.name ?? c.context ?? 'unnamed check';
      if (c.__typename === 'StatusContext') {
        if (c.state === 'FAILURE' || c.state === 'ERROR') failing.push(label);
        else if (c.state === 'PENDING' || c.state === 'EXPECTED') pending = true;
      } else if (c.status !== 'COMPLETED') pending = true;
      else if (['FAILURE', 'TIMED_OUT', 'CANCELLED', 'STARTUP_FAILURE', 'ACTION_REQUIRED'].includes(c.conclusion ?? '')) failing.push(label);
    }
    return { kind: 'found', value: { state: failing.length ? 'failing' : pending ? 'pending' : 'passing', failing } };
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

  /** Creates a pending review (no event), so only the person can see and submit it (D2). Never replaces an existing one. */
  async createPendingReview(ref: PullRequestRef, summary: string, comments: { path: string; line: number; body: string }[]): Promise<{ ok: true } | { ok: false; error: string; existingPending?: boolean }> {
    const [owner, name] = ref.repo.split('/');
    const look = await this.graphql<any>(`query($o:String!,$n:String!,$num:Int!){repository(owner:$o,name:$n){pullRequest(number:$num){id reviews(states:PENDING,first:1){nodes{id}}}}}`, { o: owner, n: name, num: ref.number });
    if (!look.ok) return { ok: false, error: look.error.trim() || 'could not look up the pull request' };
    const pr = (look.value.data as any)?.repository?.pullRequest;
    if (!pr) return { ok: false, error: 'pull request not found' };
    if (pr.reviews.nodes.length) return { ok: false, error: 'a pending review already exists; submit or discard it first', existingPending: true };
    const made = await this.graphql<any>(
      `mutation($input:AddPullRequestReviewInput!){addPullRequestReview(input:$input){pullRequestReview{id state}}}`,
      { input: { pullRequestId: pr.id, body: summary, threads: comments.map((c) => ({ path: c.path, line: c.line, body: c.body })) } },
    );
    if (!made.ok) return { ok: false, error: made.error.trim() || 'could not create the review' };
    if (made.value.errors?.length) return { ok: false, error: made.value.errors.map((e) => e.message).join('; ') };
    const state = (made.value.data as any)?.addPullRequestReview?.pullRequestReview?.state;
    if (state !== 'PENDING') return { ok: false, error: `review was created in state ${state ?? 'unknown'}, expected PENDING` };
    return { ok: true };
  }
}
