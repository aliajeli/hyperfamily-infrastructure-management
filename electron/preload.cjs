const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hyperfamilyUpdates', {
  getSettings: () => ipcRenderer.invoke('updates:get-settings'),
  setChannel: channel => ipcRenderer.invoke('updates:set-channel', channel),
  setAuto: enabled => ipcRenderer.invoke('updates:set-auto', enabled),
  check: () => ipcRenderer.invoke('updates:check'),
  download: () => ipcRenderer.invoke('updates:download'),
  install: () => ipcRenderer.invoke('updates:install'),
  onStatus: callback => {
    const listener = (_event, status) => callback(status);
    ipcRenderer.on('updates:status', listener);
    return () => ipcRenderer.removeListener('updates:status', listener);
  }
});
