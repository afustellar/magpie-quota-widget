'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('magpie', {
  loadConfig: () => ipcRenderer.invoke('load-config'),
  saveConfig: (patch) => ipcRenderer.invoke('save-config', patch),
  testConnection: (args) => ipcRenderer.invoke('test-connection', args),
  fetchData: () => ipcRenderer.invoke('fetch-data'),
  openMagpieWeb: () => ipcRenderer.invoke('open-magpie-web'),
  resizeWindow: (size) => ipcRenderer.invoke('resize-window', size),
  setPinned: (value) => ipcRenderer.invoke('set-pinned', value),
  getSnapshot: () => ipcRenderer.invoke('get-snapshot'),
  getUiState: () => ipcRenderer.invoke('get-ui-state'),
  publishSnapshot: (snapshot) => ipcRenderer.send('publish-snapshot', snapshot),
  publishConfig: (config) => ipcRenderer.send('config-updated', config),
  openDashboard: (page = 'overview') => ipcRenderer.send('open-dashboard', page),
  openWidget: () => ipcRenderer.send('open-widget'),
  sendCommand: (command) => ipcRenderer.send('ui-command', command),
  trayMenuCommand: (command) => ipcRenderer.send('tray-menu-command', command),
  windowAction: (action) => ipcRenderer.invoke('dashboard-window-action', action),
  onWindowState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('dashboard-window-state', listener);
    return () => ipcRenderer.removeListener('dashboard-window-state', listener);
  },
  onCommand: (callback) => {
    const listener = (_event, command) => callback(command);
    ipcRenderer.on('app-command', listener);
    ipcRenderer.on('dashboard-command', listener);
    return () => {
      ipcRenderer.removeListener('app-command', listener);
      ipcRenderer.removeListener('dashboard-command', listener);
    };
  },
  onSnapshot: (callback) => {
    const listener = (_event, snapshot) => callback(snapshot);
    ipcRenderer.on('snapshot-updated', listener);
    return () => ipcRenderer.removeListener('snapshot-updated', listener);
  },
  onConfig: (callback) => {
    const listener = (_event, config) => callback(config);
    ipcRenderer.on('config-updated', listener);
    return () => ipcRenderer.removeListener('config-updated', listener);
  },
  onUiState: (callback) => {
    const listener = (_event, state) => callback(state);
    ipcRenderer.on('ui-state-updated', listener);
    return () => ipcRenderer.removeListener('ui-state-updated', listener);
  },
});
