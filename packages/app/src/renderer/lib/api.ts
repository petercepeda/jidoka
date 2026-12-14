import { buildInbox } from '@jidoka/core/inbox';
import { demoData } from '@jidoka/core/demo';
import { reviewDraftViews } from '@jidoka/core/review';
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
      return row ? { row, reviews: reviewDraftViews(d.drafts.filter((x) => x.workItemId === id)) } : undefined;
    },
    sendReview: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    discardDraft: async () => {},
    resetSampleData: async () => inbox(),
    startReview: async () => ({ ok: false, error: 'Demo mode: not connected to GitHub.' }),
    getSettings: async () => ({ settings: demoSettings, problems: [] }),
    saveSettings: async (next) => { demoSettings = next; return { ok: true }; },
    pickFolder: async () => undefined,
    checkPath: async (p) => ({ exists: !!p, isGitRepo: !!p }),
    testTool: async (tool) => ({ ok: true, detail: `${tool} (demo mode)` }),
    onChange: () => () => {},
  };
}

export const api: JidokaApi = window.jidoka ?? browserDemo();
