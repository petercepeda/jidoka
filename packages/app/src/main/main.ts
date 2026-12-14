import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { DEFAULT_SETTINGS, RunService, SqliteStore, allowedModesFor, buildInbox, isSampleOnly, normalizeSettings, parsePullRequestRef, reviewDraftViews, seedDemo, sendReviewDraft, validateSettings, type ReviewDraftContent, type Settings, type Store } from '@jidoka/core';
import { CliAgentRunner, GitHubForge, GitWorkspace, execCommand, spawnProcess } from '@jidoka/adapters';
import { IPC, type WorkItemView } from '../shared/api';

// One process owns the store and background work (A6).
if (!app.requestSingleInstanceLock()) app.quit();

let store: Store | undefined;
const dbPath = () => path.join(app.getPath('userData'), 'jidoka.db');
const getStore = (): Store => (store ??= SqliteStore.open(dbPath()));
const inbox = () => { const s = getStore(); return buildInbox({ workItems: s.listWorkItems(), runs: s.listRuns(), drafts: s.listWorkItems().flatMap((w) => s.draftsForWorkItem(w.id)) }); };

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

interface Ctx { settings: Settings; forge: GitHubForge; service: RunService }
let ctx: Ctx | undefined;
let dirty = true;
const isWin = process.platform === 'win32';

/** Everything that depends on settings or the open store is built here, and rebuilt when either changes, but never under a live run. */
function getCtx(): Ctx {
  if (ctx && (!dirty || ctx.service.busy())) return ctx;
  const { settings } = loadSettings();
  const userData = app.getPath('userData');
  const forge = new GitHubForge(execCommand(settings.ghPath ?? 'gh', 30_000, { shell: isWin }));
  const service = new RunService({
    store: getStore(),
    runner: new CliAgentRunner(settings.claudePath ?? 'claude', spawnProcess, { append: (p, t) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.appendFileSync(p, t); } }),
    workspace: new GitWorkspace({ repoDirs: settings.repos, workRoot: settings.workRoot ?? path.join(userData, 'work'), git: execCommand('git', 120_000), appendFile: (p, t) => fs.promises.appendFile(p, t) }),
    forge,
    allowedModes: allowedModesFor(settings.maxPermission),
    streamPath: (id) => path.join(userData, 'runs', `${id}.jsonl`),
    ...(settings.disclosure ? { disclosure: settings.disclosure } : {}),
    onChange: () => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send(IPC.changed); },
  });
  service.settleOrphans((p) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : undefined)); // A4
  ctx = { settings, forge, service };
  dirty = false;
  return ctx;
}

function workItem(id: string): WorkItemView | undefined {
  const row = inbox().find((r) => r.id === id);
  return row ? { row, reviews: reviewDraftViews(getStore().draftsForWorkItem(id)) } : undefined;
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

app.whenReady().then(() => {
  ipcMain.handle(IPC.inbox, () => inbox());
  ipcMain.handle(IPC.sample, () => { seedDemo(getStore()); return inbox(); });
  ipcMain.handle(IPC.workItem, (_e, id: string) => workItem(id));
  ipcMain.handle(IPC.sendReview, (_e, draftId: string, content: ReviewDraftContent) => sendReviewDraft({ store: getStore(), forge: getCtx().forge, ...(getCtx().settings.disclosure ? { disclosure: getCtx().settings.disclosure } : {}) }, draftId, content));
  ipcMain.handle(IPC.discard, (_e, draftId: string) => getStore().setDraftStatus(draftId, 'discarded'));
  ipcMain.handle(IPC.startReview, async (_e, text: string) => {
    const ref = parsePullRequestRef(String(text));
    if (!ref) return { ok: false, error: 'Enter a GitHub pull request URL or owner/repo#number.' };
    const r = await getCtx().service.startReview(ref);
    return r.ok ? { ok: true, notes: r.notes } : { ok: false, error: r.error };
  });
  ipcMain.handle(IPC.getSettings, () => loadSettings());
  ipcMain.handle(IPC.saveSettings, (_e, next: Settings) => {
    const { settings } = normalizeSettings(next);
    const problems = validateSettings(settings);
    if (problems.length) return { ok: false, problems };
    writeSettings(settings);
    dirty = true;
    const busy = !!ctx?.service.busy();
    if (!busy) getCtx();
    return { ok: true, note: busy ? 'Saved. A run is in progress, so the new settings apply to the next run after it finishes.' : undefined };
  });
  ipcMain.handle(IPC.pickFolder, async (e, title: string) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const r = await (win ? dialog.showOpenDialog(win, { title, properties: ['openDirectory', 'createDirectory'] }) : dialog.showOpenDialog({ title, properties: ['openDirectory', 'createDirectory'] }));
    return r.canceled ? undefined : r.filePaths[0];
  });
  ipcMain.handle(IPC.checkPath, (_e, p: string) => ({ exists: !!p && fs.existsSync(p), isGitRepo: !!p && fs.existsSync(path.join(p, '.git')) }));
  ipcMain.handle(IPC.testTool, async (_e, tool: 'claude' | 'gh', bin: string) => {
    const r = await execCommand(bin.trim() || tool, 15_000, { shell: isWin })(tool === 'gh' ? ['auth', 'status'] : ['--version']);
    const detail = (r.stdout || r.stderr).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 2).join(' · ');
    return r.code === 0 ? { ok: true, detail } : { ok: false, detail: detail || `Could not run "${bin.trim() || tool}". Is it installed and on your PATH?` };
  });
  ipcMain.handle(IPC.reset, () => {
    if (!isSampleOnly(getStore())) throw new Error('Refusing to reset: this store holds real work, not just sample data.');
    store?.close(); store = undefined; ctx = undefined; dirty = true; // the service holds the old store
    for (const suffix of ['', '-wal', '-shm']) fs.rmSync(dbPath() + suffix, { force: true });
    seedDemo(getStore());
    return inbox();
  });
  getCtx(); // settles any run left over from a previous session
  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { store?.close(); if (process.platform !== 'darwin') app.quit(); });
