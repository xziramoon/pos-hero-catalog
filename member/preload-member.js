const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('memberApi', {
  getState: () => ipcRenderer.invoke('member:get-state'),
  setConfig: (next) => ipcRenderer.invoke('member:set-config', next),
  test: () => ipcRenderer.invoke('member:test'),
  retry: () => ipcRenderer.invoke('member:retry'),
  cancelSession: () => ipcRenderer.invoke('member:cancel-session'),
  onState: (cb) => ipcRenderer.on('member:state', (_e, s) => cb(s))
});
