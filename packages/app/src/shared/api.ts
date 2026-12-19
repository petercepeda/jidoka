import type { InboxRow } from '@jidoka/core/inbox';
import type { JiraSettings, Settings } from '@jidoka/core/settings';
import type { ReviewDraftContent, ReviewDraftView, SendReviewResult } from '@jidoka/core/review';
import type { ReplyDraftContent, ReplyDraftView, SendRepliesResult } from '@jidoka/core/replies';
import type { Composition } from '@jidoka/core/composition';
import type { Resolution } from '@jidoka/core/resolution';
import type { FixReport } from '@jidoka/core/check-fixes';
import type { CheckSummary, TicketUpdatePreview, TicketUpdateResult } from '@jidoka/core';
import type { SplitPreview, SplitResult, SplitView } from '@jidoka/core/split';
import type { CommentPreview, CommentResult, FindingsView } from '@jidoka/core/spike';
export type { CommentPreview, SplitPreview, TicketUpdatePreview };
import type { HistoryRow } from '@jidoka/core/history';
import type { BuildPlan } from '@jidoka/core/plan';
import type { NamedFile } from '@jidoka/core/products';
import type { Decision, RefinementView } from '@jidoka/core/refinement';
import type { QueueState } from '@jidoka/core/run-queue';

import type { RunKind, RunStatus } from '@jidoka/core/model';

/** How ready the ticket is to build, from the rubric. Only what could be decided is scored (G3). */
export interface AuditView {
  readiness: { score?: number; grade?: 'ready' | 'needs_pass' | 'not_ready'; label?: string };
  hygiene: { score?: number; grade?: 'ready' | 'needs_pass' | 'not_ready'; label?: string };
  /** What to add to make it ready, from the failed readiness checks, the weightiest first. */
  asks: AskView[];
  /** The failed hygiene checks. They never stop a build (G1). */
  gaps: AskView[];
  /** The files it names and where each was found. */
  files?: NamedFile[];
  /** It names files, but they were not looked up, and why (G3). */
  filesUnchecked?: string;
}
/** `why` is the practice the check comes from (G4). */
export interface AskView { title: string; asks: string; why: string; detail?: string }
export interface TicketView { key: string; title: string; description: string; url?: string; labels: string[]; audit?: AuditView; /** The configured product it belongs to, and that product's repositories. */ product?: { name: string; repos: string[] }; error?: string }
export interface BuildView { runId: string; status: RunStatus; startedAt: string; branch?: string; prUrl?: string; /** What happened after the run, in words. */ note?: string }
/** A run that is working now, of any kind, so a review in progress is not mistaken for the build. */
export interface ActiveRun { runId: string; kind: RunKind; startedAt: string }
/** One unresolved conversation on the pull request, with the words in it. */
export interface ThreadView { id: string; path?: string; line?: number; outdated: boolean; /** Already answered in Jidoka: a reply is drafted, or posted. */ replied?: 'drafted' | 'posted'; comments: { author: string; body: string; createdAt: string }[] }
/** The pull request's checks as GitHub has them now. */
export type ChecksView = ({ ok: true } & CheckSummary) | { ok: false; error: string };
/** What the person wants different in the next proposal. */
export interface RefineChanges { decisions?: Decision[]; note?: string }
export interface WorkItemView {
  row: InboxRow;
  reviews: ReviewDraftView[];
  /** Present for work items that came from an issue or a Jira ticket. */
  ticket?: TicketView;
  /** For a Jira ticket, which does not say where its code lives: its product's repositories, or every configured one when it is in no product, and the one it was last built in. */
  buildRepos?: { options: string[]; last?: string };
  builds: BuildView[];
  /** The last build stopped partway and its checkout is still there. */
  canContinue: boolean;
  /** The plan a build stopped with: waiting for the person, or already approved by them. */
  plan?: BuildPlan & { waiting: boolean };
  /** The newest proposed text for the ticket, and how ready the checks would find the ticket with it. */
  refinement?: RefinementView & { readiness?: AuditView['readiness'] };
  /** How the last refinement ended, when it proposed nothing. */
  refineNote?: string;
  /** What the last spike found. */
  findings?: FindingsView;
  /** How the last spike ended, when it said nothing. */
  spikeNote?: string;
  /** The newest proposal for cutting the ticket into smaller ones. */
  split?: SplitView;
  /** How the last split ended, when it proposed nothing. */
  splitNote?: string;
  /** Every run on this work item, newest first. Their logs are read one at a time, when opened. */
  history: HistoryRow[];
  active?: ActiveRun;
  /** The pull request this work item is about, when there is one. */
  prUrl?: string;
  /** Drafted replies to review comments, waiting to go into the person's pending review. */
  replies: ReplyDraftView[];
  /** How the last address-comments run ended, when it did not produce replies. */
  addressNote?: string;
  /** How the last conflict-resolving run decided each file, and when it finished. */
  resolution?: { at: string; result: Resolution };
  /** How the last conflict-resolving run ended, when it pushed nothing. */
  resolveNote?: string;
  /** What the last fix-checks run did about each failing check. */
  fixes?: { at: string; result: FixReport };
  /** What went wrong, when the last fix-checks run did not finish or could not push. */
  fixNote?: string;
}
/** What a run did, in the live card's words. No log kept, and a log that could not be read, are different answers. */
export type RunLogView = { kind: 'found'; lines: string[]; /** Only the end of a long log was read. */ truncated: boolean } | { kind: 'absent' } | { kind: 'unavailable'; error?: string };
/** One open issue or pull request on a configured repository, or one open ticket in the Jira project, for choosing from a list. */
export interface Candidate {
  kind: 'issue' | 'pr' | 'ticket';
  number: number;
  /** A Jira ticket's full key. */
  key?: string;
  status?: string;
  title: string;
  url: string;
  labels: string[];
  author?: string;
  draft?: boolean;
  updatedAt?: string;
  /** Set when it is already a work item, so the picker can open it instead of adding it twice. */
  workItemId?: string;
}
/** One open ticket in the backlog, with its scores. */
export interface BacklogRow extends AuditView { key: string; title: string; url?: string; type?: string; status?: string; assignee?: string; product?: string; /** For a Jira ticket, which does not say where its code lives: the repositories it could be about. */ repos?: string[] }
/** A ticket to refine, and the repository to read for it when the ticket does not name one. */
export interface RefinePick { key: string; repo?: string }
export type { QueueState };
/** The source that stands for every product and project, or every repository when there is no Jira. */
export const EVERYTHING = 'everything';
export type BacklogView = { ok: true; items: BacklogRow[]; /** Epics, which hold work and are not work themselves. */ skipped: number; /** Sources whose limit was reached, so they may hold others. */ more: string[]; /** Sources that could not be read. */ failed: { label: string; error: string }[] } | { ok: false; error: string };
export type AddResult = { ok: true; kind: 'issue' | 'review'; workItemId?: string; notes: string[] } | { ok: false; error: string };

import type { CheckoutCandidate, CleanupResult } from '@jidoka/adapters';
export type { CheckoutCandidate, CleanupResult };

/** Whether an API token is kept for the configured Jira site. The page learns only this, never the token. */
export type JiraTokenState = 'saved' | 'none' | 'unreadable';

/** The only surface the page can reach. Everything crosses as plain data (design I3). */
export interface JidokaApi {
  /** Every work item, the hidden ones marked. */
  inbox(): Promise<InboxRow[]>;
  workItem(id: string): Promise<WorkItemView | undefined>;
  /** Creates a pending review on the code host from the (possibly edited) draft. Never submits it. */
  sendReview(draftId: string, content: ReviewDraftContent, replace?: boolean): Promise<SendReviewResult>;
  discardDraft(draftId: string): Promise<void>;
  /** An issue URL, or a Jira key or address, files the ticket as a work item. A pull request URL (or owner/repo#number) starts a read-only review. */
  addLink(text: string): Promise<AddResult>;
  /** Opens a ticket from the backlog. A new one stays out of the inbox until something is started on it. */
  openTicket(key: string): Promise<{ ok: true; workItemId: string } | { ok: false; error: string }>;
  /** Takes a work item out of the inbox or puts it back. Nothing about it is deleted. */
  setInInbox(workItemId: string, on: boolean): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Open issues or pull requests on one of the configured repositories, or open tickets in the configured Jira project. */
  listCandidates(source: string, kind: Candidate['kind']): Promise<{ ok: true; items: Candidate[]; /** There are more than were fetched. */ more?: boolean } | { ok: false; error: string }>;
  /** The open tickets of one product, Jira project or configured repository, each scored. */
  listBacklog(source: string): Promise<BacklogView>;
  /** Adds the tickets to the inbox and refines them, a couple at a time. Changes nothing in the tracker. */
  refineTickets(picks: RefinePick[]): Promise<void>;
  /** The tickets that batch has yet to reach, and those it could not start. */
  refineQueue(): Promise<QueueState>;
  /** Drops the tickets that have not started. The running ones carry on. */
  clearRefineQueue(): Promise<void>;
  /** Adds one issue (files it) or pull request (starts a review) by number, on a configured repository. */
  addItem(repo: string, kind: 'issue' | 'pr', number: number): Promise<AddResult>;
  /** Picks up the last build where it stopped, on the same branch. */
  continueBuild(workItemId: string): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** Approves the plan a build stopped with and builds it. `note` is anything the person wants done differently. */
  approvePlan(workItemId: string, note?: string): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  dismissPlan(workItemId: string): Promise<void>;
  /** Reads the code and proposes clearer text for the ticket. Changes nothing in the tracker. */
  startRefine(workItemId: string, repo?: string, changes?: RefineChanges): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** Reads the ticket now and says exactly what updating it with the proposal would leave there. Writes nothing. */
  previewTicketUpdate(draftId: string): Promise<TicketUpdatePreview>;
  /** Writes the proposal to the ticket. Called only from the confirmation that showed the preview. */
  updateTicket(draftId: string): Promise<TicketUpdateResult>;
  /** Puts the proposed text on the clipboard, after which it no longer waits for the person. */
  copyRefinement(draftId: string): Promise<void>;
  /** Reads the code and answers what the ticket asks, or the person's follow-up. Changes nothing. */
  startSpike(workItemId: string, repo?: string, changes?: RefineChanges): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** Changes the findings before they are posted. */
  editFindings(draftId: string, text: string): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Says exactly what posting the findings would add to the ticket. Posts nothing. */
  previewComment(draftId: string): Promise<CommentPreview>;
  /** Posts the findings as a comment. Called only from the confirmation that showed the preview. */
  postComment(draftId: string): Promise<CommentResult>;
  /** Puts the findings on the clipboard, after which they no longer wait for the person. */
  copyFindings(draftId: string): Promise<void>;
  /** Reads the code and proposes smaller tickets to cut this one into. Creates none of them. */
  startSplit(workItemId: string, repo?: string, changes?: RefineChanges): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** Changes one proposed ticket before it is created. `index` is its place in the split. */
  editPiece(draftId: string, index: number, to: { title: string; text: string }): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Says exactly what creating these pieces would add to the tracker now. Creates nothing. */
  previewSplit(draftId: string, picks: number[]): Promise<SplitPreview>;
  /** Creates the chosen pieces under the ticket. Called only from the confirmation that showed the preview. */
  createSplit(draftId: string, picks: number[]): Promise<SplitResult>;
  /** Implements the work item's ticket on its own branch and opens a draft pull request, or stops with a plan when it needs approval first. `repo` is for a Jira ticket, which does not name one. */
  startBuild(workItemId: string, repo?: string): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** For a build that finished and pushed but whose pull request did not open: tries opening it again, without rebuilding. */
  retryPullRequest(workItemId: string): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** Reviews the pull request a build opened, on the same work item. */
  reviewPullRequest(workItemId: string, prUrl: string): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** What GitHub says about the pull request now: whether it still merges, and into what. */
  prStatus(workItemId: string): Promise<{ ok: true; state: 'open' | 'closed' | 'merged'; mergeable: 'mergeable' | 'conflicting' | 'unknown'; baseBranch: string } | { ok: false; error: string }>;
  prChecks(workItemId: string): Promise<ChecksView>;
  /** Fixes the failing checks on the pull request's branch and pushes the commits. */
  fixChecks(workItemId: string): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  resolveConflicts(workItemId: string): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** The makeup of the pull request as it is on GitHub now, so it follows new commits. */
  prMakeup(workItemId: string): Promise<{ ok: true; makeup: Composition } | { ok: false; error: string }>;
  /** The pull request's unresolved comment threads, read live from GitHub. */
  listThreads(workItemId: string): Promise<{ ok: true; threads: ThreadView[] } | { ok: false; error: string }>;
  /** Works through the chosen threads on the pull request's own branch, pushes the commits, and drafts a reply per thread. */
  addressThreads(workItemId: string, threadIds: string[]): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  /** Posts the (possibly edited) replies on their threads. For a draft whose automatic post failed. */
  sendReplies(draftId: string, content: ReplyDraftContent): Promise<SendRepliesResult>;
  stopRun(runId: string): Promise<boolean>;
  /** What a running run is doing right now, read from its event stream. */
  runActivity(runId: string): Promise<{ line?: string; steps: number }>;
  /** Reads one run's log. Opening a finished run also records that the person has seen it, so a failure stops asking for attention. */
  openRun(runId: string): Promise<RunLogView>;
  getSettings(): Promise<{ settings: Settings; problems: string[]; jiraToken: JiraTokenState }>;
  /** `jiraToken` is a newly typed token, encrypted apart from the settings. Left out, the saved one is kept. Saving without a Jira section forgets it. */
  saveSettings(s: Settings, jiraToken?: string): Promise<{ ok: true; note?: string; jiraToken: JiraTokenState } | { ok: false; problems: string[] }>;
  /** Native folder picker. Opens beside `current`, else where the last one was chosen, else beside `other`. Undefined when cancelled. */
  pickFolder(title: string, current?: string, other?: string): Promise<string | undefined>;
  /** `repo` is what the folder's origin names on the GitHub host, when it names one. `host` is the one typed in Settings, saved or not. */
  checkPath(p: string, host?: string): Promise<{ exists: boolean; isGitRepo: boolean; repo?: string }>;
  /** Clones of the GitHub host's repositories under the home folder. `host` is the one typed in Settings, saved or not. */
  findClones(host?: string): Promise<ClonesFound>;
  /** Runs the tool's own version or login check, so a wrong path is found before a run fails. */
  testTool(tool: 'claude' | 'gh', bin: string, host?: string): Promise<{ ok: boolean; detail: string }>;
  /** Signs in to Jira with what is typed. Without a token, the saved one is used, and only for the site it was saved for. */
  testJira(jira: JiraSettings, token?: string): Promise<{ ok: boolean; detail: string }>;
  /** The site's number fields, to choose the estimate from by name. */
  jiraFields(jira: JiraSettings, token?: string): Promise<JiraFields>;
  /** Opens a terminal window running the agent program's own sign-in. This app never sees the credential. */
  signIn(bin: string): Promise<{ ok: boolean; detail: string }>;
  /** Lists run checkouts that are safe to remove (PR merged/closed or run finished >7 days ago). */
  listCleanupCandidates(): Promise<{ ok: true; candidates: CheckoutCandidate[] } | { ok: false; error: string }>;
  /** Removes the checkouts for the given run IDs. Reports how many were removed and any that were skipped. */
  removeCheckouts(runIds: string[]): Promise<{ ok: true } & CleanupResult | { ok: false; error: string }>;
  /** Why GitHub could not be asked about the pull requests at the last look, if it could not. */
  watchError(): Promise<string | undefined>;
  /** Called with a work item's id when the person clicks a notification about it. Returns an unsubscribe function. */
  onOpenItem(cb: (workItemId: string) => void): () => void;
  /** Called whenever stored state changes in the background. Returns an unsubscribe function. */
  onChange(cb: () => void): () => void;
}

export type JiraFields = { ok: true; fields: { id: string; name: string; likely: boolean }[] } | { ok: false; error: string };
export interface ClonesFound { host: string; /** What ~ stands for in the paths. */ home?: string; clones: { repo: string; path: string }[]; complete: boolean; error?: string }

export const IPC = { jiraFields: 'jidoka:jira-fields', findClones: 'jidoka:find-clones', inbox: 'jidoka:inbox', workItem: 'jidoka:work-item', sendReview: 'jidoka:send-review', discard: 'jidoka:discard', addLink: 'jidoka:add-link', openTicket: 'jidoka:open-ticket', setInInbox: 'jidoka:set-in-inbox', listCandidates: 'jidoka:list-candidates', listBacklog: 'jidoka:list-backlog', refineTickets: 'jidoka:refine-tickets', refineQueue: 'jidoka:refine-queue', clearRefineQueue: 'jidoka:clear-refine-queue', addItem: 'jidoka:add-item', startBuild: 'jidoka:start-build', continueBuild: 'jidoka:continue-build', startRefine: 'jidoka:start-refine', copyRefinement: 'jidoka:copy-refinement', previewTicketUpdate: 'jidoka:preview-ticket-update', updateTicket: 'jidoka:update-ticket', startSplit: 'jidoka:start-split', startSpike: 'jidoka:start-spike', editFindings: 'jidoka:edit-findings', previewComment: 'jidoka:preview-comment', postComment: 'jidoka:post-comment', copyFindings: 'jidoka:copy-findings', editPiece: 'jidoka:edit-piece', previewSplit: 'jidoka:preview-split', createSplit: 'jidoka:create-split', approvePlan: 'jidoka:approve-plan', dismissPlan: 'jidoka:dismiss-plan', reviewPr: 'jidoka:review-pr', retryPr: 'jidoka:retry-pr', stopRun: 'jidoka:stop-run', listThreads: 'jidoka:list-threads', prMakeup: 'jidoka:pr-makeup', prStatus: 'jidoka:pr-status', resolveConflicts: 'jidoka:resolve-conflicts', prChecks: 'jidoka:pr-checks', fixChecks: 'jidoka:fix-checks', addressThreads: 'jidoka:address-threads', sendReplies: 'jidoka:send-replies', runActivity: 'jidoka:run-activity', openRun: 'jidoka:open-run', getSettings: 'jidoka:get-settings', saveSettings: 'jidoka:save-settings', pickFolder: 'jidoka:pick-folder', checkPath: 'jidoka:check-path', testTool: 'jidoka:test-tool', testJira: 'jidoka:test-jira', signIn: 'jidoka:sign-in', changed: 'jidoka:changed', openItem: 'jidoka:open-item', watchError: 'jidoka:watch-error', listCleanupCandidates: 'jidoka:list-cleanup-candidates', removeCheckouts: 'jidoka:remove-checkouts' } as const;
