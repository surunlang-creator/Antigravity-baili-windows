'use strict';
const {contextBridge, ipcRenderer} = require('electron');

contextBridge.exposeInMainWorld('bailiOverlay', {
  onInit: cb => ipcRenderer.on('overlay:init', (_e, payload) => cb(payload)),
  onApplyConfig: cb => ipcRenderer.on('overlay:apply', (_e, cfg) => cb(cfg)),
  onFinish: cb => ipcRenderer.on('overlay:finish', (_e, opts) => cb(opts)),
  notifyPhase: (phase, extra = {}) => ipcRenderer.send('overlay:phase', {phase, ...extra}),
  notifyLog: msg => ipcRenderer.send('overlay:log', String(msg))
});
