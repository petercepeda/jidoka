import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type JidokaApi } from '../shared/api';

const api: JidokaApi = {
  inbox: () => ipcRenderer.invoke(IPC.inbox),
  loadSampleData: () => ipcRenderer.invoke(IPC.sample),
  workItem: (id) => ipcRenderer.invoke(IPC.workItem, id),
  sendReview: (draftId, content) => ipcRenderer.invoke(IPC.sendReview, draftId, content),
  discardDraft: (draftId) => ipcRenderer.invoke(IPC.discard, draftId),
  resetSampleData: () => ipcRenderer.invoke(IPC.reset),
  startReview: (text) => ipcRenderer.invoke(IPC.startReview, text),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  saveSettings: (s) => ipcRenderer.invoke(IPC.saveSettings, s),
  pickFolder: (title) => ipcRenderer.invoke(IPC.pickFolder, title),
  checkPath: (p) => ipcRenderer.invoke(IPC.checkPath, p),
  testTool: (tool, bin) => ipcRenderer.invoke(IPC.testTool, tool, bin),
  onChange: (cb) => { const h = () => cb(); ipcRenderer.on(IPC.changed, h); return () => { ipcRenderer.removeListener(IPC.changed, h); }; },
};
contextBridge.exposeInMainWorld('jidoka', api);
