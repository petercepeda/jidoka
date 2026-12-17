import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type JidokaApi } from '../shared/api';

const api: JidokaApi = {
  inbox: () => ipcRenderer.invoke(IPC.inbox),
  loadSampleData: () => ipcRenderer.invoke(IPC.sample),
  workItem: (id) => ipcRenderer.invoke(IPC.workItem, id),
  sendReview: (draftId, content, replace) => ipcRenderer.invoke(IPC.sendReview, draftId, content, replace),
  discardDraft: (draftId) => ipcRenderer.invoke(IPC.discard, draftId),
  resetSampleData: () => ipcRenderer.invoke(IPC.reset),
  addLink: (text) => ipcRenderer.invoke(IPC.addLink, text),
  listCandidates: (repo, kind) => ipcRenderer.invoke(IPC.listCandidates, repo, kind),
  addItem: (repo, kind, number) => ipcRenderer.invoke(IPC.addItem, repo, kind, number),
  startBuild: (id) => ipcRenderer.invoke(IPC.startBuild, id),
  retryPullRequest: (id) => ipcRenderer.invoke(IPC.retryPr, id),
  reviewPullRequest: (id, url) => ipcRenderer.invoke(IPC.reviewPr, id, url),
  listThreads: (id) => ipcRenderer.invoke(IPC.listThreads, id),
  prMakeup: (id) => ipcRenderer.invoke(IPC.prMakeup, id),
  addressThreads: (id, threadIds) => ipcRenderer.invoke(IPC.addressThreads, id, threadIds),
  sendReplies: (draftId, content) => ipcRenderer.invoke(IPC.sendReplies, draftId, content),
  stopRun: (id) => ipcRenderer.invoke(IPC.stopRun, id),
  runActivity: (id) => ipcRenderer.invoke(IPC.runActivity, id),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  saveSettings: (s) => ipcRenderer.invoke(IPC.saveSettings, s),
  pickFolder: (title) => ipcRenderer.invoke(IPC.pickFolder, title),
  checkPath: (p) => ipcRenderer.invoke(IPC.checkPath, p),
  testTool: (tool, bin) => ipcRenderer.invoke(IPC.testTool, tool, bin),
  signIn: (bin) => ipcRenderer.invoke(IPC.signIn, bin),
  onChange: (cb) => { const h = () => cb(); ipcRenderer.on(IPC.changed, h); return () => { ipcRenderer.removeListener(IPC.changed, h); }; },
  listCleanupCandidates: () => ipcRenderer.invoke(IPC.listCleanupCandidates),
  removeCheckouts: (runIds) => ipcRenderer.invoke(IPC.removeCheckouts, runIds),
};
contextBridge.exposeInMainWorld('jidoka', api);
