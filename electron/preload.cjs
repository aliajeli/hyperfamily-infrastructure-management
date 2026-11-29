const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('hyperfamilyDatabase', {
  listBranches: () => ipcRenderer.invoke('db:branches:list'),
  saveBranch: branch => ipcRenderer.invoke('db:branches:save', branch),
  deleteBranch: id => ipcRenderer.invoke('db:branches:delete', id),
  resetBranches: () => ipcRenderer.invoke('db:branches:reset'),
  importLegacyBranches: records => ipcRenderer.invoke('db:branches:import-legacy', records),
  listDevices: () => ipcRenderer.invoke('db:devices:list'),
  saveDevice: device => ipcRenderer.invoke('db:devices:save', device),
  deleteDevice: id => ipcRenderer.invoke('db:devices:delete', id),
  importLegacyDevices: records => ipcRenderer.invoke('db:devices:import-legacy', records),
  resetDevices: records => ipcRenderer.invoke('db:devices:reset', records),
  listSwitchPorts: deviceId => ipcRenderer.invoke('db:switch-ports:list', deviceId),
  saveSwitchPort: port => ipcRenderer.invoke('db:switch-ports:save', port),
  deleteSwitchPort: id => ipcRenderer.invoke('db:switch-ports:delete', id),
  getStatus: () => ipcRenderer.invoke('db:status')
});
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
