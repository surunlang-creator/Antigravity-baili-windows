'use strict';
const {contextBridge, ipcRenderer} = require('electron');
contextBridge.exposeInMainWorld('bailiSkip', {
  clicked: () => ipcRenderer.send('overlay:skip-clicked')
});
