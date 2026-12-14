import type { InboxRow } from '@jidoka/core/inbox';
import type { Settings } from '@jidoka/core/settings';
import type { ReviewDraftContent, ReviewDraftView, SendReviewResult } from '@jidoka/core/review';

export interface WorkItemView { row: InboxRow; reviews: ReviewDraftView[] }

/** The only surface the page can reach. Everything crosses as plain data (design I3). */
export interface JidokaApi {
  inbox(): Promise<InboxRow[]>;
  /** Fills an empty store with synthetic sample work so the app has something to show. */
  loadSampleData(): Promise<InboxRow[]>;
  workItem(id: string): Promise<WorkItemView | undefined>;
  /** Creates a pending review on the code host from the (possibly edited) draft. Never submits it. */
  sendReview(draftId: string, content: ReviewDraftContent): Promise<SendReviewResult>;
  discardDraft(draftId: string): Promise<void>;
  /** Rebuilds the sample data from scratch. Refuses if the store holds anything but sample data. */
  resetSampleData(): Promise<InboxRow[]>;
  /** Starts a read-only review of a pull request given as a GitHub URL or owner/repo#number. */
  startReview(text: string): Promise<{ ok: true; notes: string[] } | { ok: false; error: string }>;
  getSettings(): Promise<{ settings: Settings; problems: string[] }>;
  saveSettings(s: Settings): Promise<{ ok: true; note?: string } | { ok: false; problems: string[] }>;
  /** Native folder picker. Undefined when cancelled. */
  pickFolder(title: string): Promise<string | undefined>;
  checkPath(p: string): Promise<{ exists: boolean; isGitRepo: boolean }>;
  /** Runs the tool's own version or login check, so a wrong path is found before a run fails. */
  testTool(tool: 'claude' | 'gh', bin: string): Promise<{ ok: boolean; detail: string }>;
  /** Called whenever stored state changes in the background. Returns an unsubscribe function. */
  onChange(cb: () => void): () => void;
}

export const IPC = { inbox: 'jidoka:inbox', sample: 'jidoka:sample', workItem: 'jidoka:work-item', sendReview: 'jidoka:send-review', discard: 'jidoka:discard', reset: 'jidoka:reset-sample', startReview: 'jidoka:start-review', getSettings: 'jidoka:get-settings', saveSettings: 'jidoka:save-settings', pickFolder: 'jidoka:pick-folder', checkPath: 'jidoka:check-path', testTool: 'jidoka:test-tool', changed: 'jidoka:changed' } as const;
