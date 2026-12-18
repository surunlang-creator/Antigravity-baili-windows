'use strict';
const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('bailiTray', {
  getState: () => ipcRenderer.invoke('settings:get-state'),
  onState: cb => ipcRenderer.on('settings:state', (_e, st) => cb(st)),
  updateConfig: patch => ipcRenderer.send('settings:update', patch),
  selectPreset: (role, key) => ipcRenderer.send('settings:select-preset', {role, key}),
  addAsset: role => ipcRenderer.send('tray:add-asset', role),
  deleteAsset: (role, key) => ipcRenderer.send('settings:delete-asset', {role, key}),
  action: act => ipcRenderer.send('tray:action', act),
  resize: h => ipcRenderer.send('tray:resize', h),
  close: () => ipcRenderer.send('tray:close'),
  closeAndRun: fn => { ipcRenderer.send('tray:close'); fn(); }
});
