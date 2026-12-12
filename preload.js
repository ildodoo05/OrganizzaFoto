'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('api', {
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (_) { return ''; }
  },
  getDefaults: () => ipcRenderer.invoke('get-defaults'),
  chooseFiles: () => ipcRenderer.invoke('choose-files'),
  chooseFolders: () => ipcRenderer.invoke('choose-folders'),
  chooseDestination: (current) => ipcRenderer.invoke('choose-destination', current),
  analyzePaths: (paths) => ipcRenderer.invoke('analyze-paths', paths),
  previewOrganize: (payload) => ipcRenderer.invoke('preview-organize', payload),
  executeOrganize: (payload) => ipcRenderer.invoke('execute-organize', payload),
  cancelOrganize: () => ipcRenderer.invoke('cancel-organize'),
  scanLibrary: (root) => ipcRenderer.invoke('scan-library', root),
  thumbnail: (p) => ipcRenderer.invoke('thumbnail', p),
  openInExplorer: (p) => ipcRenderer.invoke('open-in-explorer', p),
  checkUpdatesNow: () => ipcRenderer.invoke('check-updates-now'),
  onOrganizeProgress: (cb) => ipcRenderer.on('organize-progress', (_e, data) => cb(data)),
  onUpdateStatus: (cb) => ipcRenderer.on('update-status', (_e, data) => cb(data))
});
