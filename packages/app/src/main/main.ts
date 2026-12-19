import { app, BrowserWindow, clipboard, dialog, ipcMain, Notification, safeStorage, shell } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { activityLog, autoSendReplies, composition, readFixes, readPlan, readResolution, refinementText, refinementView, previewTicketUpdate, updateTicket, createSplit, editPiece, previewSplit, splitView, editFindings, findingsText, findingsView, postComment, previewComment, DEFAULT_SETTINGS, expandHome, expandPaths, GRADE_LABELS, namedPaths, productsForTicket, resolveNamedPaths, locatePaths, namedFiles, joinSources, RunQueue, RunService, auditTicket, buildRubric, isIssueItem, jiraProblems, latestActivity, parseIssueRef, parseJiraKey, parseJiraUrl, parseStream, skipContainers, SqliteStore, allowedModesFor, gather, PrWatcher, runNotice, buildInbox, buildToContinue, normalizeSettings, cloneRepo, githubHostOf, githubLinkHost, parsePullRequestRef, repliedThreads, replyDraftViews, reviewDraftViews, runHistory, sendReplyDraft, sendReviewDraft, validateSettings, type ReplyDraftContent, type ReviewDraftContent, ticketSources, type JiraSettings, type Notice, type Settings, type Store, type SourceResult, type StartResult, type Ticket, type TicketSourceChoice, TicketRouter } from '@jidoka/core';
import { CliAgentRunner, GitHubForge, GitHubIssues, GitWorkspace, GitCheckoutCleaner, JiraTickets, TokenStore, execCommand, handedOn, httpFetch, loginPath, findClones, readTail, spawnProcess, trackedFiles } from '@jidoka/adapters';
import { EVERYTHING, IPC, type AddResult, type Candidate, type AuditView, type BacklogRow, type BacklogView, type BuildView, type CheckoutCandidate, type JiraFields, type JiraTokenState, type RefineChanges, type RefinePick, type RunLogView, type TicketView, type WorkItemView } from '../shared/api';

// The installed app keeps its data where the one run from source does, so settings, history and the Jira token carry over.
if (app.isPackaged) app.setPath('userData', path.join(app.getPath('appData'), '@jidoka', 'app'));
// One process owns the store and background work (A6).
if (!app.requestSingleInstanceLock()) app.quit();

let store: Store | undefined;
const dbPath = () => path.join(app.getPath('userData'), 'jidoka.db');
const getStore = (): Store => (store ??= SqliteStore.open(dbPath()));
const inbox = () => { const s = getStore(); return buildInbox({ workItems: s.listWorkItems(), runs: s.listRuns(), drafts: s.listWorkItems().flatMap((w) => s.draftsForWorkItem(w.id)), prs: s.listPrWatches() }); };

const runLogPath = (runId: string) => path.join(app.getPath('userData'), 'runs', `${runId.replace(/[^\w-]/g, '')}.jsonl`);
const settingsPath = () => path.join(app.getPath('userData'), 'settings.json');

/** Reads settings.json, keeping what is usable. A missing file is simply the defaults; a broken one is reported, never thrown. */
function loadSettings(): { settings: Settings; problems: string[] } {
  try {
    if (!fs.existsSync(settingsPath())) return { settings: { ...DEFAULT_SETTINGS }, problems: [] };
    return normalizeSettings(JSON.parse(fs.readFileSync(settingsPath(), 'utf8')));
  } catch { return { settings: { ...DEFAULT_SETTINGS }, problems: ['settings.json could not be read, so defaults are in use.'] }; }
}

/** Written atomically (A4): a reader never sees a half-written file. */
function writeSettings(s: Settings) {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  const tmp = settingsPath() + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2) + '\n');
  fs.renameSync(tmp, settingsPath());
}

/** The Jira token, encrypted by the operating system. On Linux without a keyring Electron only obscures it, which does not count. */
const jiraToken = () => new TokenStore(path.join(app.getPath('userData'), 'jira-token.bin'), {
  isEncryptionAvailable: () => safeStorage.isEncryptionAvailable() && !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text'),
  encryptString: (s) => safeStorage.encryptString(s),
  decryptString: (b) => safeStorage.decryptString(b),
});
const jiraTokenState = (s: Settings): JiraTokenState => {
  const t = s.jira ? jiraToken().read(s.jira.baseUrl) : undefined;
  return t?.kind === 'found' ? 'saved' : t?.kind === 'unavailable' ? 'unreadable' : 'none';
};

/** Jira, when it is fully set up. Otherwise why not, so a Jira ticket says that instead of "not found". */
function connectJira(j: JiraSettings | undefined, typedToken?: string): { jira: JiraTickets } | { jiraMissing: string } {
  if (!j) return { jiraMissing: 'Jira is not set up. Add it in Settings.' };
  const bad = jiraProblems(j);
  if (bad.length) return { jiraMissing: bad.join(' ') };
  const saved = typedToken ? undefined : jiraToken().read(j.baseUrl);
  if (saved?.kind === 'unavailable') return { jiraMissing: saved.error ?? 'The saved Jira token could not be read.' };
  const token = typedToken ?? (saved?.kind === 'found' ? saved.value : undefined);
  if (!token) return { jiraMissing: `There is no API token for ${new URL(j.baseUrl).host}. Add it in Settings.` };
  return { jira: new JiraTickets({ baseUrl: j.baseUrl, email: j.email, token, fetch: httpFetch(), ...(j.estimateField ? { estimateField: j.estimateField } : {}) }) };
}

const changed = () => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send(IPC.changed); };

/** Says it through the system, unless the person is already looking at Jidoka, where the inbox says it. */
function notify(notices: Notice[]) {
  if (!notices.length || !Notification.isSupported() || BrowserWindow.getFocusedWindow() || loadSettings().settings.notifications === false) return;
  for (const n of gather(notices)) {
    const shown = new Notification({ title: n.title, body: n.body });
    speaking.add(shown); // kept until it is done with: a collected notification loses its click
    const done = () => speaking.delete(shown);
    shown.on('click', () => {
      done();
      const w = BrowserWindow.getAllWindows()[0];
      if (!w) return;
      if (w.isMinimized()) w.restore();
      w.show(); w.focus();
      if (n.workItemId) w.webContents.send(IPC.openItem, n.workItemId);
    });
    shown.on('close', done);
    shown.show();
  }
}
const speaking = new Set<Notification>();

const WATCH_EVERY = 2 * 60_000;
let watcher: PrWatcher | undefined;
let watchError: string | undefined;
let lastWatch = 0;
/** Looks at the open pull requests now. Never throws: the next look is two minutes away. */
async function watchNow() {
  try {
    const st = getStore();
    lastWatch = Date.now();
    watcher ??= new PrWatcher({ store: st, forge: () => getCtx().forge, prRef: (id) => getCtx().service.prRef(id) });
    const r = await watcher.sweep();
    const was = watchError;
    watchError = r.error;
    if (r.changed || was !== watchError) changed();
    notify(r.notices);
  } catch { /* the store closed under it, as when the app quits */ }
}

interface Ctx { settings: Settings; forge: GitHubForge; github: GitHubIssues; tickets: TicketRouter; service: RunService }
let ctx: Ctx | undefined;
let dirty = true;
const isWin = process.platform === 'win32';

/** Everything that depends on settings or the open store is built here, and rebuilt when either changes, but never under a live run. */
function getCtx(): Ctx {
  if (ctx && (!dirty || ctx.service.busy())) return ctx;
  const settings = expandPaths(loadSettings().settings, os.homedir());
  const userData = app.getPath('userData');
  // gh and the agent both read GH_HOST, so this one setting points every GitHub call at the company's own GitHub.
  if (settings.githubHost) process.env.GH_HOST = settings.githubHost; else delete process.env.GH_HOST;
  // gh is a real program on Windows, so it needs no shell; only a .cmd or .bat shim does.
  const gh = execCommand(settings.ghPath ?? 'gh', 30_000, { shell: isWin && /\.(cmd|bat)$/i.test(settings.ghPath ?? '') });
  const forge = new GitHubForge(gh);
  const github = new GitHubIssues(gh);
  const tickets = new TicketRouter({ github, ...connectJira(settings.jira) });
  ticketCache.clear(); // a ticket read through the old connection says nothing about the new one
  const service = new RunService({
    store: getStore(),
    runner: new CliAgentRunner(settings.claudePath ?? 'claude', spawnProcess, { append: (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.appendFileSync(p, t); } }),
    workspace: new GitWorkspace({ repoDirs: settings.repos, workRoot: settings.workRoot ?? path.join(userData, 'work'), git: execCommand('git', 120_000), appendFile: (p, t) => fs.promises.appendFile(p, t) }),
    forge,
    tickets,
    allowedModes: allowedModesFor(settings.maxPermission),
    ...(settings.models ? { models: settings.models } : {}),
    streamPath: (id) => path.join(userData, 'runs', `${id}.jsonl`),
    // Replies to the threads the person chose are posted as soon as the run files them.
    onReplyDraft: (draftId) => autoSendReplies({ store: getStore(), forge, ...(settings.disclosure ? { disclosure: settings.disclosure } : {}) }, draftId),
    ...(settings.disclosure ? { disclosure: settings.disclosure } : {}),
    ...(settings.githubHost ? { githubHost: settings.githubHost } : {}),
    onChange: changed,
    onRunEnd: (run) => {
      const item = getStore().getWorkItem(run.workItemId);
      const n = item && runNotice(run, item);
      // A batch is told about once, when it is over, and not once for every ticket.
      if (n && run.kind === 'refine' && item?.ticket && refining.has(item.ticket.key)) batchNews.push(n);
      else if (n) notify([n]);
      setTimeout(() => void watchNow(), 5_000); // a push changes the pull request; GitHub needs a moment to say so
    },
  });
  service.settleOrphans((p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined)); // A4
  ctx = { settings, forge, github, tickets, service };
  dirty = false;
  return ctx;
}

/** The repository to read, and what the person typed, for a run that proposes something about a ticket. */
function proposalInput(chosen?: string, changes?: RefineChanges): { error: string } | (RefineChanges & { repo?: string }) {
  const repos = Object.keys(getCtx().settings.repos);
  const repo = chosen ?? (repos.length === 1 ? repos[0] : undefined);
  if (repo !== undefined && !repos.includes(String(repo))) return { error: `${String(repo)} is not one of your repositories. Add it in Settings.` };
  const decisions = (Array.isArray(changes?.decisions) ? changes.decisions : []).map((d) => ({ question: String(d.question), choice: String(d.choice) }));
  return { ...(repo ? { repo } : {}), decisions, ...(typeof changes?.note === 'string' ? { note: changes.note } : {}) };
}

async function refine(workItemId: string, chosen?: string, changes?: RefineChanges): Promise<StartResult> {
  const input = proposalInput(chosen, changes);
  if ('error' in input) return { ok: false, error: input.error };
  const key = getStore().getWorkItem(workItemId)?.ticket?.key;
  const gaps = key ? (await ticketView(key)).audit?.asks.map((a) => `${a.title}. ${a.asks}`) : undefined;
  return getCtx().service.startRefine(workItemId, { ...input, ...(gaps ? { gaps } : {}) });
}

const isTicketKey = (key: string) => /^[\w.-]+\/[\w.-]+#\d+$/.test(key) || parseJiraKey(key) === key;
/** Reads a ticket the backlog lists, without adding it to the inbox: a run on it does that. */
function lookAt(key: string) {
  const [from, number] = key.split('#');
  return getCtx().service.importTicket(number ? { provider: 'github', key, url: `https://${githubHost()}/${from}/issues/${number}` } : { provider: 'jira', key }, { look: true });
}

let batchNews: Notice[] = [];
/** The tickets picked in the backlog to refine. Each is in the inbox once its run starts. */
const refining = new RunQueue<RefinePick>({
  start: async ({ key, repo }) => {
    const added = await lookAt(key);
    if (!added.ok) return added;
    // Refined by hand while it waited: a second proposal would replace one nobody has read.
    const proposal = refinementView(getStore().draftsForWorkItem(added.workItemId));
    if (proposal && !proposal.taken) return { ok: false, error: 'It already has proposed text for you to read.' };
    return refine(added.workItemId, repo);
  },
  onChange: changed,
  onIdle: () => { const news = batchNews; batchNews = []; notify(news); },
});

const RUBRIC = buildRubric().checks;
const ticketCache = new Map<string, { at: number; view: TicketView; ticket?: Ticket }>();

type RepoFiles = Map<string, string[] | undefined>;
/** The files each configured repository tracks. One whose clone could not be read is undefined, not empty. */
const repoFiles = async (): Promise<RepoFiles> => new Map(await Promise.all(Object.entries(getCtx().settings.repos).map(async ([repo, dir]) => {
  const r = await trackedFiles(execCommand('git', 20_000), dir);
  return [repo, r.kind === 'found' ? r.value : undefined] as const;
})));

/**
 * Scores one ticket. The files it names are looked up only when it belongs to a product, in that product's repositories (G9).
 * `files` is asked only when a ticket needs it, so a list of tickets can share one reading.
 */
async function scoreTicket(t: Ticket, files: () => Promise<RepoFiles>): Promise<{ audit: AuditView; product?: NonNullable<TicketView['product']> }> {
  const products = productsForTicket(getCtx().settings.products, t);
  const repos = [...new Set(products.flatMap((p) => p.repos))];
  const text = `${t.title}\n${t.description}`;
  const named = namedPaths(text);
  const check = repos.length > 0 && named.length > 0 ? await files() : undefined;
  const a = auditTicket(t, RUBRIC, check ? { resolvePaths: (p) => resolveNamedPaths(p, repos, check) } : {});
  const located = check && locatePaths(named, repos, check);
  const failed = (dimension: 'readiness' | 'hygiene') => a.results.filter((r) => r.dimension === dimension && r.status === 'fail').sort((x, y) => y.weight - x.weight)
    .map((r) => ({ title: r.title, asks: r.asks, why: r.convention, ...(r.detail ? { detail: r.detail } : {}) }));
  const audit: AuditView = {
    readiness: { ...(a.readiness.score !== undefined ? { score: a.readiness.score } : {}), ...(a.readiness.grade ? { grade: a.readiness.grade, label: GRADE_LABELS.readiness[a.readiness.grade] } : {}) },
    hygiene: { ...(a.hygiene.score !== undefined ? { score: a.hygiene.score } : {}), ...(a.hygiene.grade ? { grade: a.hygiene.grade, label: GRADE_LABELS.hygiene[a.hygiene.grade] } : {}) },
    asks: failed('readiness'), gaps: failed('hygiene'), ...(located ? { files: namedFiles(text, located) } : {}),
    ...(named.length && !located ? { filesUnchecked: repos.length ? 'one of your repositories could not be read' : 'it is in none of your products' } : {}),
  };
  return { audit, ...(products.length ? { product: { name: products.map((p) => p.name).join(' + '), repos } } : {}) };
}

/** Where a Jira ticket's code could live: its product's repositories, or every configured one when it is in no product. */
const ticketRepos = (product?: { repos: string[] }) => (product?.repos.length ? [...product.repos] : Object.keys(getCtx().settings.repos)).sort();

/** The open tickets of one product, Jira project or configured repository, or of all of them, scored. */
async function listBacklog(id: string): Promise<BacklogView> {
  const c = getCtx();
  const tracker: TicketSourceChoice[] = ticketSources(c.settings);
  const repos: TicketSourceChoice[] = Object.keys(c.settings.repos).sort().map((r) => ({ id: r, label: r, project: r }));
  const sources = id === EVERYTHING ? (tracker.length ? tracker : repos) : [...tracker, ...repos].filter((s) => s.id === id);
  if (!sources.length) return { ok: false, error: 'Choose one of your products, projects or repositories.' };
  let files: Promise<RepoFiles> | undefined;
  const read = async (source: TicketSourceChoice): Promise<SourceResult<BacklogRow>> => {
    const all = await c.tickets.searchBacklog({ project: source.project, ...(source.components ? { components: source.components } : {}), limit: 100 });
    const { kept } = skipContainers(all);
    const items = await Promise.all(kept.map(async (t): Promise<BacklogRow> => {
      const { audit, product } = await scoreTicket(t, () => (files ??= repoFiles()));
      return { key: t.key, title: t.title, ...audit, ...(t.url ? { url: t.url } : {}), ...(t.typeLabel ? { type: t.typeLabel } : {}), ...(t.status ? { status: t.status } : {}), ...(t.assignee ? { assignee: t.assignee } : {}), ...(product ? { product: product.name } : {}), ...(t.key.includes('#') ? {} : { repos: ticketRepos(product) }) };
    }));
    return { label: source.label, items, skipped: all.filter((t) => !kept.includes(t)).map((t) => t.key), more: all.length >= 100 };
  };
  const results: SourceResult<BacklogRow>[] = [];
  // A few at a time: listing a repository starts a program.
  for (let i = 0; i < sources.length; i += 4) {
    results.push(...await Promise.all(sources.slice(i, i + 4).map((s) => read(s).catch((e: unknown) => ({ label: s.label, error: e instanceof Error ? e.message : String(e) })))));
  }
  const joined = joinSources(results);
  if (joined.failed.length === sources.length) return { ok: false, error: `Could not list the open tickets: ${[...new Set(joined.failed.map((f) => f.error))].join(' ')}` };
  return { ok: true, ...joined };
}

/** Reads the ticket live (briefly cached) and scores it. A failed read says so; it never looks like an empty ticket. */
async function ticketView(key: string, fresh = false): Promise<TicketView> {
  const hit = ticketCache.get(key);
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.view;
  let view: TicketView;
  let ticket: Ticket | undefined;
  try {
    const t = await getCtx().tickets.getTicket(key);
    ticket = t;
    if (!t) view = { key, title: key, description: '', labels: [], error: 'This ticket was not found, or you no longer have access to it.' };
    else {
      const { audit, product } = await scoreTicket(t, repoFiles);
      view = { key, title: t.title, description: t.description, labels: t.labels, audit, ...(t.url ? { url: t.url } : {}), ...(product ? { product } : {}) };
    }
  } catch (e) {
    view = { key, title: key, description: '', labels: [], error: `Could not read the ticket: ${(e as Error).message}` };
    return view; // not cached: the next look should try again
  }
  ticketCache.set(key, { at: Date.now(), view, ...(ticket ? { ticket } : {}) });
  return view;
}

async function workItem(id: string): Promise<WorkItemView | undefined> {
  const row = inbox().find((r) => r.id === id);
  if (!row) return undefined;
  const st = getStore();
  const item = st.getWorkItem(id);
  const builds: BuildView[] = st.runsForWorkItem(id).filter((r) => r.kind === 'implement').reverse().map((r) => ({
    runId: r.id, status: r.status, startedAt: r.startedAt,
    ...(r.effectiveBranch ?? r.branch ? { branch: (r.effectiveBranch ?? r.branch)! } : {}),
    ...(r.prUrl ? { prUrl: r.prUrl } : {}),
    ...(r.findings && !readPlan(r.findings) ? { note: r.findings } : {}),
  }));
  const planned = item && item.planState !== 'none' ? getCtx().service.planOf(id) : undefined;
  const unfinished = buildToContinue(st.runsForWorkItem(id));
  const live = st.runsForWorkItem(id).filter((r) => r.status === 'running').pop();
  const ticket = item?.ticket && isIssueItem(item) ? await ticketView(item.ticket.key) : undefined;
  const lastRepo = st.runsForWorkItem(id).filter((r) => ['implement', 'refine', 'decompose', 'spike'].includes(r.kind) && r.repo).pop()?.repo;
  const buildRepos = item?.ticket?.provider === 'jira' ? { options: ticketRepos(ticket?.product), ...(lastRepo ? { last: lastRepo } : {}) } : undefined;
  const proposal = refinementView(st.draftsForWorkItem(id));
  // Scored the same way as the ticket itself, so "better" is counted and not claimed (E1).
  const source = proposal && item?.ticket ? ticketCache.get(item.ticket.key)?.ticket : undefined;
  const readiness = proposal && source ? (await scoreTicket({ ...source, title: proposal.content.title ?? source.title, description: refinementText(proposal.content) }, repoFiles)).audit.readiness : undefined;
  const proposalNote = (kind: 'refine' | 'decompose' | 'spike', name: string, nothing = 'proposing anything') => {
    const last = st.runsForWorkItem(id).filter((r) => r.kind === kind).pop();
    return last?.status === 'failed' ? last.findings?.trim() || `The ${name} did not finish.` : last?.status === 'complete' && !last.findings?.trim() ? `The ${name} ended without ${nothing}.` : undefined;
  };
  const refineNote = proposalNote('refine', 'refinement'), splitNote = proposalNote('decompose', 'split'), spikeNote = proposalNote('spike', 'spike', 'saying anything');
  const findings = findingsView(st.draftsForWorkItem(id));
  const split = splitView(st.draftsForWorkItem(id));
  const pr = getCtx().service.prRef(id);
  const lastAddress = st.runsForWorkItem(id).filter((r) => r.kind === 'address_comments').pop();
  const addressNote = lastAddress && lastAddress.status !== 'running' && lastAddress.status !== 'stopped'
    ? (lastAddress.status === 'complete' ? lastAddress.findings?.trim() : `The run ${lastAddress.status}${lastAddress.findings?.trim() ? `: ${lastAddress.findings.trim()}` : '.'}`) || undefined
    : undefined;
  const lastResolve = st.runsForWorkItem(id).filter((r) => r.kind === 'resolve_conflicts').pop();
  const resolution = lastResolve?.status === 'complete' ? readResolution(lastResolve.findings) : undefined;
  const resolveNote = lastResolve && lastResolve.status !== 'running' && !resolution
    ? (lastResolve.status === 'complete' ? lastResolve.findings?.trim() : lastResolve.status === 'stopped' ? undefined : `The run ${lastResolve.status}${lastResolve.findings?.trim() ? `: ${lastResolve.findings.trim()}` : '.'}`) || undefined
    : undefined;
  const lastFix = st.runsForWorkItem(id).filter((r) => r.kind === 'fix_checks').pop();
  const fixes = lastFix?.status === 'complete' ? readFixes(lastFix.findings) : undefined;
  const fixNote = lastFix && lastFix.status !== 'running' && lastFix.status !== 'stopped' && !fixes
    ? (lastFix.status === 'complete' ? lastFix.findings?.trim() : `The run ${lastFix.status}${lastFix.findings?.trim() ? `: ${lastFix.findings.trim()}` : '.'}`) || undefined
    : undefined;
  return { row, reviews: reviewDraftViews(st.draftsForWorkItem(id)), replies: replyDraftViews(st.draftsForWorkItem(id)), builds, history: runHistory(st.runsForWorkItem(id)), canContinue: !!unfinished && fs.existsSync(unfinished.checkoutPath), ...(planned ? { plan: { ...planned.plan, waiting: item!.planState === 'awaiting_approval' } } : {}), ...(proposal ? { refinement: { ...proposal, ...(readiness ? { readiness } : {}) } } : {}), ...(refineNote ? { refineNote } : {}), ...(split ? { split } : {}), ...(splitNote ? { splitNote } : {}), ...(findings ? { findings } : {}), ...(spikeNote ? { spikeNote } : {}), ...(pr ? { prUrl: pr.url } : {}), ...(addressNote ? { addressNote } : {}), ...(resolution && lastResolve?.finishedAt ? { resolution: { at: lastResolve.finishedAt, result: resolution } } : {}), ...(resolveNote ? { resolveNote } : {}), ...(fixes && lastFix?.finishedAt ? { fixes: { at: lastFix.finishedAt, result: fixes } } : {}), ...(fixNote ? { fixNote } : {}), ...(live ? { active: { runId: live.id, kind: live.kind, startedAt: live.startedAt } } : {}), ...(ticket ? { ticket } : {}), ...(buildRepos ? { buildRepos } : {}) };
}

/**
 * Opens a real terminal running the program's own sign-in. The sign-in is interactive and needs a real
 * terminal (a keyboard, a way to open the browser), and this way the app never sees a credential.
 */
function openSignInTerminal(name: string): { ok: boolean; detail: string } {
  if (!isWin) return { ok: false, detail: `Open a terminal and run: ${name} auth login` };
  try {
    const line = /\s/.test(name) ? `""${name}" auth login"` : `${name} auth login`;
    const child = spawn('cmd.exe', ['/d', '/c', 'start', '"Sign in to Claude"', 'cmd.exe', '/k', line], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true });
    child.on('error', () => {});
    child.unref();
    return { ok: true, detail: 'A terminal window opened.' };
  } catch (e) { return { ok: false, detail: `Could not open a terminal: ${(e as Error).message}` }; }
}

/** Proves the agent program starts AND can sign in. A version check passes even when signed out, so ask for one tiny answer. */
async function testClaude(name: string): Promise<{ ok: boolean; detail: string }> {
  const lines = (t: string) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const v = await execCommand(name, 15_000, { shell: isWin })(['--version']);
  if (v.code !== 0) return { ok: false, detail: lines(v.stdout || v.stderr)[0] ?? `Could not run "${name}". Is it installed and on your PATH?` };
  const r = await execCommand(name, 90_000, { shell: isWin })(['-p', 'Reply with the single word OK.', '--output-format', 'json', '--max-turns', '1'], { input: '' });
  let parsed: { is_error?: boolean; result?: string } | undefined;
  try { parsed = JSON.parse(r.stdout.trim().split(/\r?\n/).pop() ?? '') as typeof parsed; } catch { /* not JSON */ }
  if (parsed && parsed.is_error !== true) return { ok: true, detail: `${lines(v.stdout)[0] ?? name} · signed in and answering` };
  const why = parsed?.result ?? lines(r.stderr || r.stdout)[0] ?? 'no answer';
  return { ok: false, detail: /authenticat|401|oauth|login|sign.?in/i.test(why) ? `Starts, but is not signed in (${why.slice(0, 120)}).` : `Starts, but did not answer: ${why.slice(0, 160)}` };
}

/** One place turns an issue or ticket address into a work item and a pull request address into a review. */
const githubHost = () => getCtx().settings.githubHost ?? 'github.com';

async function addByText(text: string): Promise<AddResult> {
  const host = githubHost(), linkHost = githubLinkHost(text);
  // "owner/repo" means the same on every GitHub, so a link to another one would be read against the wrong site.
  if (linkHost && linkHost !== host) return { ok: false, error: `That link is on ${linkHost}, but Settings has ${host}. Change the GitHub host in Settings to use it.` };
  const issue = parseIssueRef(text, host);
  const page = parseJiraUrl(text);
  const site = getCtx().settings.jira?.baseUrl;
  // Keys repeat between sites, so the same key on another site would be a different ticket.
  if (page && site && page.site !== site) return { ok: false, error: `That ticket is on ${new URL(page.site).host}, but Settings has ${new URL(site).host}.` };
  const jiraKey = page?.key ?? parseJiraKey(text);
  if (issue || jiraKey) {
    const r = issue ? await getCtx().service.importIssue(issue) : await getCtx().service.importTicket({ provider: 'jira', key: jiraKey! });
    if (!r.ok) return { ok: false, error: r.error };
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send(IPC.changed);
    return { ok: true, kind: 'issue', workItemId: r.workItemId, notes: r.existed ? ['That ticket was already in your inbox.'] : [] };
  }
  const ref = parsePullRequestRef(text, host);
  if (!ref) return { ok: false, error: 'Paste a GitHub issue URL, a Jira key or URL, a pull request URL, or owner/repo#number for a pull request.' };
  // Adding back one that was removed shows what was done before. Adding it again reviews it again.
  const removed = getStore().findWorkItemByTicket('github', `${ref.repo}#${ref.number}`);
  if (removed?.hidden) {
    getStore().setHidden(removed.id, false);
    changed();
    return { ok: true, kind: 'review', workItemId: removed.id, notes: ['Back in your inbox, with what was done before.'] };
  }
  const r = await getCtx().service.startReview(ref);
  return r.ok ? { ok: true, kind: 'review', workItemId: r.workItemId, notes: r.notes } : { ok: false, error: r.error };
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1280, height: 820, minWidth: 900, minHeight: 600, backgroundColor: '#0b0d12', title: 'Jidoka',
    webPreferences: { preload: path.join(__dirname, '../preload/preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  // The page never navigates away or opens windows; links go to the system browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(process.env.JIDOKA_DEV_URL ?? 'file:')) e.preventDefault(); });
  if (process.env.JIDOKA_DEV_URL) void win.loadURL(process.env.JIDOKA_DEV_URL);
  else void win.loadFile(path.join(__dirname, '../renderer/index.html'));
}

// Windows shows notifications only for a program it can name.
if (isWin) app.setAppUserModelId(app.isPackaged ? 'Jidoka' : process.execPath);

app.whenReady().then(async () => {
  // Opened from the Dock or Finder, a Mac app cannot see the tools Terminal can. Everything started later inherits the fixed PATH.
  if (!isWin) process.env.PATH = await loginPath(execCommand(process.env.SHELL || '/bin/zsh', 5_000), process.env.PATH ?? '', os.homedir());
  ipcMain.handle(IPC.inbox, () => inbox());
  ipcMain.handle(IPC.watchError, () => watchError);
  ipcMain.handle(IPC.workItem, (_e, id: string) => workItem(id));
  ipcMain.handle(IPC.sendReview, (_e, draftId: string, content: ReviewDraftContent, replace?: boolean) => sendReviewDraft({ store: getStore(), forge: getCtx().forge, ...(getCtx().settings.disclosure ? { disclosure: getCtx().settings.disclosure } : {}) }, draftId, content, replace ? { replace: true } : {}));
  ipcMain.handle(IPC.discard, (_e, draftId: string) => { getStore().setDraftStatus(draftId, 'discarded'); changed(); });
  ipcMain.handle(IPC.addLink, (_e, text: string) => addByText(String(text)));
  ipcMain.handle(IPC.openTicket, async (_e, key: string) => {
    if (!isTicketKey(String(key))) return { ok: false, error: 'That is not a ticket.' };
    const r = await lookAt(String(key));
    return r.ok ? { ok: true, workItemId: r.workItemId } : r;
  });
  ipcMain.handle(IPC.setInInbox, (_e, id: string, on: boolean) => {
    const st = getStore();
    if (!on && st.runsForWorkItem(String(id)).some((r) => r.status === 'running')) return { ok: false, error: 'A run is working on this. Stop it first.' };
    st.setHidden(String(id), !on);
    changed();
    return { ok: true };
  });
  ipcMain.handle(IPC.addItem, (_e, repo: string, kind: 'issue' | 'pr', number: number) => {
    // Built from a configured repository, never from free text, so the address can only point at one of them.
    if (!Object.hasOwn(getCtx().settings.repos, String(repo)) || !Number.isInteger(number) || number < 1) return { ok: false, error: 'Choose one of your configured repositories and an issue or pull request number.' } satisfies AddResult;
    return addByText(`https://${githubHost()}/${repo}/${kind === 'issue' ? 'issues' : 'pull'}/${number}`);
  });
  ipcMain.handle(IPC.listCandidates, async (_e, repo: string, kind: Candidate['kind']) => {
    const c = getCtx();
    if (kind === 'ticket') {
      const source = ticketSources(c.settings).find((s) => s.id === repo);
      if (!source) return { ok: false, error: 'Choose a product or Jira project in Settings first.' };
      try {
        // Epics hold work, they are not work themselves (G8). Left out here, because a query naming a type the site lacks fails.
        const all = await c.tickets.searchBacklog({ project: source.project, ...(source.components ? { components: source.components } : {}), limit: 100 });
        const { kept } = skipContainers(all);
        return { ok: true, more: all.length >= 100, items: kept.map((t): Candidate => {
          const item = getStore().findWorkItemByTicket('jira', t.key), known = item?.hidden ? undefined : item?.id;
          return { kind: 'ticket', key: t.key, number: Number(t.key.split('-').pop()), title: t.title, url: t.url ?? '', labels: t.labels, ...(t.status ? { status: t.status } : {}), ...(t.assignee ? { author: t.assignee } : {}), ...(known ? { workItemId: known } : {}) };
        }) };
      } catch (e) { return { ok: false, error: `Could not list tickets: ${(e as Error).message}` }; }
    }
    if (!Object.hasOwn(c.settings.repos, String(repo))) return { ok: false, error: `${repo} is not one of your repositories. Add it in Settings.` };
    const st = getStore();
    const tracked = (n: number) => { const w = st.findWorkItemByTicket('github', `${repo}#${n}`); return w?.hidden ? undefined : w?.id; };
    try {
      if (kind === 'issue') {
        const list = await c.github.listOpenIssues(repo);
        return { ok: true, items: list.map((i): Candidate => ({ kind: 'issue', ...i, ...(tracked(i.number) ? { workItemId: tracked(i.number)! } : {}) })) };
      }
      const list = await c.forge.listOpenPullRequests(repo);
      if (list.kind === 'absent') return { ok: false, error: `${repo} was not found on GitHub, or you do not have access to it.` };
      if (list.kind === 'unavailable') return { ok: false, error: `Could not reach GitHub${list.error ? `: ${list.error}` : ''}.` };
      return { ok: true, items: list.value.map((p): Candidate => ({ kind: 'pr', number: p.number, title: p.title, url: p.url, labels: [], draft: p.draft, ...(p.author ? { author: p.author } : {}), ...(p.updatedAt ? { updatedAt: p.updatedAt } : {}), ...(tracked(p.number) ? { workItemId: tracked(p.number)! } : {}) })) };
    } catch (e) { return { ok: false, error: `Could not list ${kind === 'issue' ? 'issues' : 'pull requests'}: ${(e as Error).message}` }; }
  });
  ipcMain.handle(IPC.listBacklog, (_e, source: string) => listBacklog(String(source)));
  ipcMain.handle(IPC.startBuild, async (_e, workItemId: string, chosen?: string) => {
    const repos = Object.keys(getCtx().settings.repos);
    const repo = chosen ?? (repos.length === 1 ? repos[0] : undefined); // with one repository there is nothing to choose
    if (repo !== undefined && !repos.includes(String(repo))) return { ok: false, error: `${String(repo)} is not one of your repositories. Add it in Settings.` };
    const r = await getCtx().service.startBuild(String(workItemId), repo ? { repo } : {});
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.startRefine, async (_e, workItemId: string, chosen?: string, changes?: RefineChanges) => {
    const r = await refine(String(workItemId), chosen, changes);
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.refineTickets, (_e, picks: RefinePick[]) => {
    const list = (Array.isArray(picks) ? picks : []).map((p) => ({ key: String(p?.key ?? ''), ...(p?.repo ? { repo: String(p.repo) } : {}) }));
    refining.add(list.filter((p) => isTicketKey(p.key)));
  });
  ipcMain.handle(IPC.refineQueue, () => refining.state());
  ipcMain.handle(IPC.clearRefineQueue, () => refining.clear());
  ipcMain.handle(IPC.startSpike, async (_e, workItemId: string, chosen?: string, changes?: RefineChanges) => {
    const input = proposalInput(chosen, changes);
    if ('error' in input) return { ok: false, error: input.error };
    const r = await getCtx().service.startSpike(String(workItemId), input);
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.editFindings, (_e, draftId: string, text: string) => { const r = editFindings(ticketWrites(), String(draftId), String(text ?? '')); changed(); return r; });
  ipcMain.handle(IPC.previewComment, async (_e, draftId: string) => {
    const p = await previewComment(ticketWrites(), String(draftId));
    if (!p.ok && p.already) changed();
    return p;
  });
  ipcMain.handle(IPC.postComment, async (_e, draftId: string) => { const r = await postComment(ticketWrites(), String(draftId)); changed(); return r; });
  ipcMain.handle(IPC.copyFindings, async (_e, draftId: string) => {
    const st = getStore();
    const found = st.listWorkItems().map((w) => findingsView(st.draftsForWorkItem(w.id))).find((v) => v?.id === draftId);
    if (!found) throw new Error('These findings are no longer open.');
    await clipboard.writeText(findingsText(found.content));
    st.setDraftStatus(found.id, 'submitted');
    changed();
  });
  ipcMain.handle(IPC.startSplit, async (_e, workItemId: string, chosen?: string, changes?: RefineChanges) => {
    const input = proposalInput(chosen, changes);
    if ('error' in input) return { ok: false, error: input.error };
    const r = await getCtx().service.startSplit(String(workItemId), input);
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  const ticketWrites = () => { const c = getCtx(); return { store: getStore(), tickets: c.tickets, ...(c.settings.disclosure ? { disclosure: c.settings.disclosure } : {}) }; };
  ipcMain.handle(IPC.previewTicketUpdate, async (_e, draftId: string) => {
    const p = await previewTicketUpdate(ticketWrites(), String(draftId));
    if (!p.ok && (p.already || p.changed)) { ticketCache.clear(); changed(); }
    return p;
  });
  ipcMain.handle(IPC.updateTicket, async (_e, draftId: string) => {
    const r = await updateTicket(ticketWrites(), String(draftId));
    ticketCache.clear(); // written, or found to have changed: either way what was read before is old
    changed();
    return r;
  });
  const picksOf = (picks: unknown) => (Array.isArray(picks) ? picks.filter((n): n is number => Number.isInteger(n)) : []);
  ipcMain.handle(IPC.editPiece, (_e, draftId: string, index: number, to: { title: string; text: string }) => editPiece(ticketWrites(), String(draftId), Number(index), { title: String(to?.title ?? ''), text: String(to?.text ?? '') }));
  ipcMain.handle(IPC.previewSplit, async (_e, draftId: string, picks: number[]) => {
    const p = await previewSplit(ticketWrites(), String(draftId), picksOf(picks));
    if (!p.ok && p.already) changed();
    return p;
  });
  ipcMain.handle(IPC.createSplit, async (_e, draftId: string, picks: number[]) => {
    const r = await createSplit(ticketWrites(), String(draftId), picksOf(picks));
    ticketCache.clear();
    changed();
    return r;
  });
  ipcMain.handle(IPC.copyRefinement, async (_e, draftId: string) => {
    const st = getStore();
    const found = st.listWorkItems().map((w) => refinementView(st.draftsForWorkItem(w.id))).find((v) => v?.id === draftId);
    if (!found) throw new Error('This proposal is no longer open.');
    await clipboard.writeText(refinementText(found.content));
    st.setDraftStatus(found.id, 'submitted');
    changed();
  });
  ipcMain.handle(IPC.continueBuild, async (_e, workItemId: string) => {
    const r = await getCtx().service.continueBuild(String(workItemId));
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.approvePlan, async (_e, workItemId: string, note?: string) => {
    const r = await getCtx().service.approvePlan(String(workItemId), typeof note === 'string' ? note : undefined);
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.dismissPlan, (_e, workItemId: string) => getCtx().service.dismissPlan(String(workItemId)));
  ipcMain.handle(IPC.retryPr, async (_e, workItemId: string) => {
    const r = await getCtx().service.retryPullRequest(String(workItemId));
    return r.ok ? { ok: true, notes: [] } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.reviewPr, async (_e, workItemId: string, prUrl: string) => {
    const ref = parsePullRequestRef(String(prUrl), githubHost());
    if (!ref) return { ok: false, error: 'That is not a pull request address.' };
    const r = await getCtx().service.startReview(ref, { workItemId: String(workItemId) });
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.listThreads, async (_e, workItemId: string) => {
    const c = getCtx();
    const ref = c.service.prRef(String(workItemId));
    if (!ref) return { ok: false, error: 'This work item has no pull request.' };
    const r = await c.forge.unresolvedThreads(ref);
    if (r.kind === 'absent') return { ok: false, error: 'The pull request was not found, or you do not have access to it.' };
    if (r.kind === 'unavailable') return { ok: false, error: `Could not reach GitHub${r.error ? `: ${r.error}` : ''}.` };
    const replied = repliedThreads(r.value, getStore().draftsForWorkItem(String(workItemId)));
    return { ok: true, threads: r.value.map((t) => (replied.has(t.id) ? { ...t, replied: replied.get(t.id)! } : t)) };
  });
  ipcMain.handle(IPC.prStatus, async (_e, workItemId: string) => {
    const c = getCtx();
    const ref = c.service.prRef(String(workItemId));
    if (!ref) return { ok: false, error: 'This work item has no pull request.' };
    const r = await c.forge.getPullRequest(ref);
    if (r.kind === 'absent') return { ok: false, error: 'The pull request was not found, or you do not have access to it.' };
    if (r.kind === 'unavailable') return { ok: false, error: `Could not reach GitHub${r.error ? `: ${r.error}` : ''}.` };
    return { ok: true, state: r.value.state, mergeable: r.value.mergeable, baseBranch: r.value.baseBranch };
  });
  ipcMain.handle(IPC.resolveConflicts, async (_e, workItemId: string) => {
    const r = await getCtx().service.startResolveConflicts(String(workItemId));
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.prChecks, async (_e, workItemId: string) => {
    const c = getCtx();
    const ref = c.service.prRef(String(workItemId));
    if (!ref) return { ok: false, error: 'This work item has no pull request.' };
    const r = await c.forge.checks(ref);
    if (r.kind === 'found') return { ok: true, ...r.value };
    return { ok: false, error: r.kind === 'absent' ? 'The checks could not be read: the pull request was not found, or you do not have access to it.' : `The checks could not be read${r.error ? `: ${r.error}` : ''}.` };
  });
  ipcMain.handle(IPC.fixChecks, async (_e, workItemId: string) => {
    const r = await getCtx().service.startFixChecks(String(workItemId));
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.prMakeup, async (_e, workItemId: string) => {
    const c = getCtx();
    const ref = c.service.prRef(String(workItemId));
    if (!ref) return { ok: false, error: 'This work item has no pull request.' };
    const r = await c.forge.changedFiles(ref);
    if (r.kind === 'absent') return { ok: false, error: 'The pull request was not found, or you do not have access to it.' };
    if (r.kind === 'unavailable') return { ok: false, error: `Could not reach GitHub${r.error ? `: ${r.error}` : ''}.` };
    return { ok: true, makeup: composition(r.value) };
  });
  ipcMain.handle(IPC.addressThreads, async (_e, workItemId: string, threadIds: string[]) => {
    const r = await getCtx().service.startAddressComments(String(workItemId), Array.isArray(threadIds) ? threadIds.map(String) : []);
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.sendReplies, (_e, draftId: string, content: ReplyDraftContent) => sendReplyDraft({ store: getStore(), forge: getCtx().forge, ...(getCtx().settings.disclosure ? { disclosure: getCtx().settings.disclosure } : {}) }, String(draftId), content));
  ipcMain.handle(IPC.stopRun, (_e, runId: string) => ctx?.service.stop(String(runId)) ?? false);
  ipcMain.handle(IPC.runActivity, (_e, runId: string) => {
    // Only the tail of the stream: a long run's file is large, and the last events are all that is shown.
    const tail = readTail(runLogPath(String(runId)), 256 * 1024);
    return tail.kind === 'found' ? latestActivity(parseStream(tail.value.text)) : { steps: 0 };
  });
  ipcMain.handle(IPC.openRun, (_e, runId: string): RunLogView => {
    const st = getStore();
    const run = st.getRun(String(runId));
    if (!run) return { kind: 'absent' };
    const tail = readTail(runLogPath(run.id), 2 * 1024 * 1024);
    if (run.status !== 'running') st.updateRun(run.id, { openedAt: new Date().toISOString() });
    return tail.kind === 'found' ? { kind: 'found', lines: activityLog(parseStream(tail.value.text)).lines, truncated: tail.value.truncated } : tail;
  });
  ipcMain.handle(IPC.getSettings, () => { const l = loadSettings(); return { ...l, jiraToken: jiraTokenState(l.settings) }; });
  ipcMain.handle(IPC.saveSettings, (_e, next: Settings, typedToken?: string) => {
    const { settings, problems: unusable } = normalizeSettings(next);
    const problems = [...unusable, ...validateSettings(settings)]; // dropping an entry is for reading a file, not for saving one
    if (problems.length) return { ok: false, problems };
    const token = typeof typedToken === 'string' ? typedToken.trim() : '';
    if (settings.jira && token) {
      const r = jiraToken().save(settings.jira.baseUrl, token);
      if (!r.ok) return { ok: false, problems: [r.error] };
    }
    writeSettings(settings);
    if (!settings.jira) jiraToken().clear(); // no connection left to use it with
    const tokenState = jiraTokenState(settings);
    dirty = true;
    const busy = !!ctx?.service.busy();
    if (!busy) getCtx();
    const note = [
      busy ? 'Saved. A run is in progress, so the new settings apply to the next run after it finishes.' : '',
      settings.jira && tokenState !== 'saved' ? `${busy ? '' : 'Saved. '}Jira still needs an API token.` : '',
    ].filter(Boolean).join(' ');
    return { ok: true, jiraToken: tokenState, ...(note ? { note } : {}) };
  });
  let lastPickedIn: string | undefined;
  ipcMain.handle(IPC.pickFolder, async (e, title: string, current?: string, other?: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    // Clones usually sit side by side, so the folder around the last one is the likely place for the next.
    const beside = (p?: string) => (typeof p === 'string' && p ? path.dirname(expandHome(p, os.homedir())) : undefined);
    const defaultPath = [beside(current), lastPickedIn, beside(other)].find((p) => p && path.isAbsolute(p) && fs.existsSync(p));
    const options: Electron.OpenDialogOptions = { title, properties: ['openDirectory', 'createDirectory'], ...(defaultPath ? { defaultPath } : {}) };
    const r = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options));
    const picked = r.canceled ? undefined : r.filePaths[0];
    if (picked) lastPickedIn = path.dirname(picked);
    return picked;
  });
  ipcMain.handle(IPC.checkPath, (_e, typed: string, typedHost?: string) => {
    const p = expandHome(String(typed), os.homedir());
    const isGitRepo = !!p && fs.existsSync(path.join(p, '.git'));
    let repo: string | undefined;
    try { if (isGitRepo) repo = cloneRepo(fs.readFileSync(path.join(p, '.git', 'config'), 'utf8'), (typeof typedHost === 'string' ? githubHostOf(typedHost) : getCtx().settings.githubHost) ?? undefined); } catch { /* a worktree or an unreadable config names nothing */ }
    return { exists: !!p && fs.existsSync(p), isGitRepo, ...(repo ? { repo } : {}) };
  });
  ipcMain.handle(IPC.findClones, async (_e, typedHost?: string) => {
    const s = getCtx().settings, home = os.homedir();
    const host = typeof typedHost === 'string' ? githubHostOf(typedHost) : s.githubHost;
    if (host === null) return { host: typedHost, clones: [], complete: true, error: 'The GitHub host is the address alone, like github.example.com.' };
    const r = await findClones({
      roots: [home], join: path.join, ...(host ? { host } : {}),
      // The app's own run checkouts are clones too, but never the one to work in.
      skip: [s.workRoot ?? path.join(app.getPath('userData'), 'work')],
      fs: {
        folders: async (d) => { try { return (await fs.promises.readdir(d, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name); } catch { return []; } },
        read: async (f) => { try { return await fs.promises.readFile(f, 'utf8'); } catch { return undefined; } },
      },
    });
    // Saved with ~, as Settings keeps paths, so the file still works on another computer.
    const tilde = (p: string) => (p.startsWith(home + path.sep) ? `~${p.slice(home.length)}` : p);
    return { host: host ?? 'github.com', home, complete: r.complete, clones: r.clones.map((c) => ({ repo: c.repo, path: tilde(c.path) })) };
  });
  ipcMain.handle(IPC.testTool, async (_e, tool: 'claude' | 'gh', bin: string, typedHost?: string) => {
    const name = expandHome(bin.trim(), os.homedir()) || (tool === 'claude' ? getCtx().settings.claudePath : getCtx().settings.ghPath) || tool;
    const lines = (t: string) => t.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (tool === 'gh') {
      // The host as typed, saved or not, so Test answers for what is on the screen.
      const host = typeof typedHost === 'string' ? githubHostOf(typedHost) : getCtx().settings.githubHost;
      if (host === null) return { ok: false, detail: 'The GitHub host is the address alone, like github.example.com.' };
      const r = await execCommand(name, 15_000, { shell: isWin })(['auth', 'status', '--hostname', host ?? 'github.com']);
      const detail = lines(r.stdout || r.stderr).slice(0, 2).join(' · ');
      return r.code === 0 ? { ok: true, detail } : { ok: false, detail: detail || `Could not run "${name}". Is it installed and on your PATH?` };
    }
    return testClaude(name);
  });
  ipcMain.handle(IPC.testJira, async (_e, jira: JiraSettings, typedToken?: string) => {
    const j = normalizeSettings({ jira }).settings.jira;
    const c = connectJira(j, typeof typedToken === 'string' && typedToken.trim() ? typedToken.trim() : undefined);
    return 'jira' in c ? c.jira.checkConnection(j?.projectKeys) : { ok: false, detail: c.jiraMissing };
  });
  ipcMain.handle(IPC.jiraFields, async (_e, jira: JiraSettings, typedToken?: string): Promise<JiraFields> => {
    const { estimateField: _, projectKeys: __, ...site } = jira; // what is being looked up cannot be what stops the lookup
    const c = connectJira(normalizeSettings({ jira: site }).settings.jira, typeof typedToken === 'string' && typedToken.trim() ? typedToken.trim() : undefined);
    if (!('jira' in c)) return { ok: false, error: c.jiraMissing };
    try { return { ok: true, fields: await c.jira.estimateFields() }; } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  ipcMain.handle(IPC.signIn, (_e, bin: string) => openSignInTerminal(expandHome(String(bin ?? '').trim(), os.homedir()) || getCtx().settings.claudePath || 'claude'));
  ipcMain.handle(IPC.listCleanupCandidates, async () => {
    try {
      const { settings, forge } = getCtx();
      const st = getStore();
      const runs = st.listRuns();
      // Fetch PR states for every unique prUrl in finished runs; failures are silently skipped (age check still applies).
      const urls = [...new Set(runs.filter((r) => r.status !== 'running' && r.prUrl).map((r) => r.prUrl!))];
      const prStates = new Map<string, 'merged' | 'closed' | 'open'>();
      await Promise.all(urls.map(async (url) => {
        const ref = parsePullRequestRef(url, githubHost());
        if (!ref) return;
        try {
          const result = await forge.getPullRequest(ref);
          if (result.kind === 'found') prStates.set(url, result.value.state);
        } catch { /* skip; run may still qualify by age */ }
      }));
      const cleanerCfg = { repoDirs: settings.repos, git: execCommand('git', 120_000), folderExists: (p: string) => fs.existsSync(p) };
      const cleaner = new GitCheckoutCleaner(cleanerCfg);
      const candidates = await cleaner.listCandidates(runs, prStates);
      return { ok: true, candidates } satisfies { ok: true; candidates: CheckoutCandidate[] };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  ipcMain.handle(IPC.removeCheckouts, async (_e, runIds: string[]) => {
    try {
      const { settings } = getCtx();
      const st = getStore();
      const runs = st.listRuns();
      // Rebuild the candidate list from the requested runIds to get checkoutPaths.
      const byId = new Map(runs.map((r) => [r.id, r]));
      const requested = (Array.isArray(runIds) ? runIds.map(String) : []).flatMap((id) => {
        const r = byId.get(id);
        if (!r || !r.checkoutPath || !r.finishedAt || handedOn(r, runs)) return [];
        return [{ runId: r.id, repo: r.repo ?? '', branch: r.branch, checkoutPath: r.checkoutPath, finishedAt: r.finishedAt, reason: 'old' as const }];
      });
      const cleanerCfg = { repoDirs: settings.repos, git: execCommand('git', 120_000), folderExists: (p: string) => fs.existsSync(p) };
      const cleaner = new GitCheckoutCleaner(cleanerCfg);
      const result = await cleaner.removeCheckouts(requested);
      return { ok: true, ...result };
    } catch (e) { return { ok: false, error: (e as Error).message }; }
  });
  getCtx(); // settles any run left over from a previous session
  createWindow();
  void watchNow();
  setInterval(() => void watchNow(), WATCH_EVERY);
  app.on('browser-window-focus', () => { if (Date.now() - lastWatch > 30_000) void watchNow(); });
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { refining.clear(); ctx?.service.stopAll(); store?.close(); if (process.platform !== 'darwin') app.quit(); });
