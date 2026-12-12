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
  thumbnail: (p) => ipcRenderer.invoke('thumbnail', p),
  openInExplorer: (p) => ipcRenderer.invoke('open-in-explorer', p),
  checkUpdatesNow: () => ipcRenderer.invoke('check-updates-now'),
  onOrganizeProgress: (cb) => ipcRenderer.on('organize-progress', (_e, data) => cb(data)),
  onUpdateStatus: (cb) => ipcRenderer.on('update-status', (_e, data) => cb(data)),
  // Riorganizza archivio
  archiveAnalyze: (sourceRoot) => ipcRenderer.invoke('archive-analyze', sourceRoot),
  archiveCancel: () => ipcRenderer.invoke('archive-cancel'),
  archiveRecompute: (payload) => ipcRenderer.invoke('archive-recompute', payload),
  archiveTree: (payload) => ipcRenderer.invoke('archive-tree', payload),
  archiveCopy: (payload) => ipcRenderer.invoke('archive-copy', payload),
  archiveDestStatus: (payload) => ipcRenderer.invoke('archive-dest-status', payload),
  archiveResolveRemembered: (kind) => ipcRenderer.invoke('archive-resolve-remembered', kind),
  onArchiveProgress: (cb) => ipcRenderer.on('archive-progress', (_e, data) => cb(data)),
  // Galleria
  galleryScan: (root) => ipcRenderer.invoke('gallery-scan', root),
  galleryThumbnail: (payload) => ipcRenderer.invoke('gallery-thumbnail', payload),
  galleryOpenImage: (p) => ipcRenderer.invoke('gallery-open-image', p),
  galleryMove: (payload) => ipcRenderer.invoke('gallery-move', payload),
  galleryVerify: (root) => ipcRenderer.invoke('gallery-verify', root),
  galleryFindDuplicates: (root) => ipcRenderer.invoke('gallery-find-duplicates', root),
  galleryDeleteCopies: (payload) => ipcRenderer.invoke('gallery-delete-copies', payload),
  galleryExportCsv: (payload) => ipcRenderer.invoke('gallery-export-csv', payload)
});
