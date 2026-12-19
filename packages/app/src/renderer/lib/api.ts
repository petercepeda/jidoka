import { buildInbox } from '@jidoka/core/inbox';
import { demoData } from '@jidoka/core/demo';
import { reviewDraftViews } from '@jidoka/core/review';
import { runHistory } from '@jidoka/core/history';
import { DEFAULT_SETTINGS, type Settings } from '@jidoka/core/settings';
import type { JidokaApi } from '../../shared/api';

declare global { interface Window { jidoka?: JidokaApi } }

/** Inside Electron this is the real bridge. In a plain browser (design work) it serves sample data and cannot post. */
let demoSettings: Settings = { ...DEFAULT_SETTINGS, repos: { 'acme/widgets': 'C:\\code\\widgets' } };
function browserDemo(): JidokaApi {
  const d = demoData();
  const inbox = () => buildInbox(d);
  return {
    inbox: async () => inbox(),
    loadSampleData: async () => inbox(),
    workItem: async (id) => {
      const row = inbox().find((r) => r.id === id);
      return row ? { row, reviews: reviewDraftViews(d.drafts.filter((x) => x.workItemId === id)), builds: [], canContinue: false, history: runHistory(d.runs.filter((x) => x.workItemId === id)), replies: [] } : undefined;
    },
    sendReview: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    discardDraft: async () => {},
    resetSampleData: async () => inbox(),
    addLink: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    listCandidates: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    listBacklog: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    addItem: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    startBuild: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    startRefine: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    previewTicketUpdate: async () => ({ ok: false, error: 'Demo mode: not connected to a tracker.' }),
    updateTicket: async () => ({ ok: false, error: 'Demo mode: not connected to a tracker.' }),
    copyRefinement: async () => {},
    startSpike: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    editFindings: async () => ({ ok: false, error: 'Demo mode: not connected to a tracker.' }),
    previewComment: async () => ({ ok: false, error: 'Demo mode: not connected to a tracker.' }),
    postComment: async () => ({ ok: false, error: 'Demo mode: not connected to a tracker.' }),
    copyFindings: async () => {},
    startSplit: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    editPiece: async () => ({ ok: false, error: 'Demo mode: not connected to a tracker.' }),
    previewSplit: async () => ({ ok: false, error: 'Demo mode: not connected to a tracker.' }),
    createSplit: async () => ({ ok: false, error: 'Demo mode: not connected to a tracker.', created: 0 }),
    continueBuild: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    approvePlan: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    dismissPlan: async () => {},
    retryPullRequest: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    reviewPullRequest: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    prStatus: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    prChecks: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    fixChecks: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    resolveConflicts: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    prMakeup: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    listThreads: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    addressThreads: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    sendReplies: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    stopRun: async () => false,
    runActivity: async () => ({ steps: 0 }),
    openRun: async (id) => {
      const run = d.runs.find((r) => r.id === id);
      if (run) run.openedAt = new Date().toISOString();
      return { kind: 'absent' };
    },
    getSettings: async () => ({ settings: demoSettings, problems: [], jiraToken: 'none' }),
    saveSettings: async (next) => { demoSettings = next; return { ok: true, jiraToken: 'none' }; },
    pickFolder: async () => undefined,
    checkPath: async (p) => ({ exists: !!p, isGitRepo: !!p }),
    findClones: async () => ({ host: 'github.com', clones: [], complete: true, error: 'Demo mode: not looking at this computer.' }),
    testTool: async (tool) => ({ ok: true, detail: `${tool} (demo mode)` }),
    jiraFields: async () => ({ ok: false, error: 'Demo mode: not connected to Jira.' }),
    testJira: async () => ({ ok: false, detail: 'Demo mode: not connected to Jira.' }),
    signIn: async () => ({ ok: false, detail: 'Demo mode: sign-in is only available in the app.' }),
    watchError: async () => undefined,
    onOpenItem: () => () => {},
    onChange: () => () => {},
    listCleanupCandidates: async () => ({ ok: true, candidates: [] }),
    removeCheckouts: async () => ({ ok: true, removed: 0, skipped: [] }),
  };
}

export const api: JidokaApi = window.jidoka ?? browserDemo();
