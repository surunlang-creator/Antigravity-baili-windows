'use strict';
const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('bailiSettings', {
  getState: () => ipcRenderer.invoke('settings:get-state'),
  onState: cb => ipcRenderer.on('settings:state', (_e, st) => cb(st)),
  updateConfig: patch => ipcRenderer.send('settings:update', patch),
  selectPreset: (role, key) => ipcRenderer.send('settings:select-preset', {role, key}),
  addAsset: role => ipcRenderer.send('settings:add-asset', role),
  deleteAsset: (role, key) => ipcRenderer.send('settings:delete-asset', {role, key}),
  action: name => ipcRenderer.send('settings:action', name)
});
