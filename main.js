'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const core = require('./lib/core');
const { GeoNamesDB } = require('./lib/geonames');
const { hashFile, copyAndVerify } = require('./lib/copy');
const { parseExifFile, extractGps, toValidDate } = require('./lib/exif');

let mainWindow = null;
let geoDb = null;
let organizeSignal = { cancelled: false };

function geonamesPath() {
  const candidates = [];
  if (process.resourcesPath) candidates.push(path.join(process.resourcesPath, 'geonames.json.gz'));
  candidates.push(path.join(__dirname, 'resources', 'geonames.json.gz'));
  for (const c of candidates) if (fs.existsSync(c)) return c;
  return candidates[candidates.length - 1];
}

function loadGeoDb() {
  try {
    const p = geonamesPath();
    if (fs.existsSync(p)) {
      geoDb = new GeoNamesDB(GeoNamesDB.loadFromGz(p).cities);
      console.log(`Database GeoNames caricato: ${geoDb.cities.length} città da ${p}`);
    } else {
      console.warn('Database GeoNames non trovato:', p);
    }
  } catch (err) {
    console.error('Errore caricamento GeoNames:', err);
    geoDb = null;
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1220,
    height: 840,
    minWidth: 920,
    minHeight: 620,
    title: 'OrganizzaFoto',
    backgroundColor: '#f3f6f8',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.webContents.on('did-finish-load', () => {
    setupUpdater();
  });

  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  mainWindow.on('closed', () => { mainWindow = null; });
}

// ---------------- Aggiornamenti automatici ----------------
let updaterReady = false;
function setupUpdater() {
  if (updaterReady || !app.isPackaged) return;
  updaterReady = true;
  let autoUpdater;
  try {
    autoUpdater = require('electron-updater').autoUpdater;
  } catch (_) { return; }
  autoUpdater.autoDownload = false;
  autoUpdater.autoInstallOnAppQuit = true;

  const send = (msg) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('update-status', msg);
    }
  };

  autoUpdater.on('update-not-available', () => {
    send({ state: 'not-available' });
  });
  autoUpdater.on('error', (err) => {
    console.warn('Controllo aggiornamenti non riuscito:', err && err.message);
    send({ state: 'error', message: 'Impossibile controllare gli aggiornamenti (controllare la connessione).' });
  });
  autoUpdater.on('update-available', async (info) => {
    send({ state: 'available', version: info.version });
    if (!mainWindow) return;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['Scarica e installa', 'Più tardi'],
      defaultId: 0,
      cancelId: 1,
      title: 'OrganizzaFoto',
      message: `È disponibile la versione ${info.version} di OrganizzaFoto.`,
      detail: 'Vuoi scaricarla e installarla ora? Il programma si riavvierà per completare l\'aggiornamento. Le tue foto non vengono toccate.'
    });
    if (response === 0) {
      autoUpdater.downloadUpdate().catch((e) => console.warn('Download aggiornamento:', e));
    }
  });
  autoUpdater.on('download-progress', (p) => {
    send({ state: 'downloading', percent: Math.round(p.percent || 0) });
  });
  autoUpdater.on('update-downloaded', async (info) => {
    send({ state: 'downloaded', version: info.version });
    if (!mainWindow) return;
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['Installa e riavvia', 'Più tardi'],
      defaultId: 0,
      cancelId: 1,
      title: 'OrganizzaFoto',
      message: `La versione ${info.version} è pronta.`,
      detail: 'Installarla ora? OrganizzaFoto si chiuderà e si riavvierà aggiornato.'
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });

  // Controllo all'avvio (dopo qualche secondo, per non rallentare l'apertura)
  setTimeout(() => {
    autoUpdater.checkForUpdates().catch(() => { /* silenzioso: riproverà al prossimo avvio */ });
  }, 6000);
}

// ---------------- Utilità file/cartelle ----------------
function walkFiles(root, out) {
  let entries;
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch (_) { return out; }
  for (const e of entries) {
    const full = path.join(root, e.name);
    if (e.isDirectory()) walkFiles(full, out);
    else if (e.isFile()) out.push(full);
  }
  return out;
}

function hasSupportedExt(p) {
  return core.SUPPORTED_EXTENSIONS.has(path.extname(p).toLowerCase());
}

function expandPaths(inputs) {
  const seen = new Set();
  const files = [];
  for (const input of inputs || []) {
    if (!input) continue;
    let stat;
    try { stat = fs.statSync(input); } catch (_) { continue; }
    const candidates = stat.isDirectory() ? walkFiles(input, []) : [input];
    for (const f of candidates) {
      if (!hasSupportedExt(f)) continue;
      const key = path.resolve(f).toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      files.push(path.resolve(f));
    }
  }
  return files;
}

// Lettura EXIF centralizzata in lib/exif.js (parseExifFile / extractGps).

function placeFromGps(gps) {
  if (!gps || !geoDb) return gps ? `${gps.lat.toFixed(3)}, ${gps.lon.toFixed(3)}` : null;
  const city = geoDb.nearest(gps.lat, gps.lon, 100);
  if (city) return geoDb.placeLabel(city);
  return `${gps.lat.toFixed(3)}, ${gps.lon.toFixed(3)}`;
}

async function analyzeOne(filePath) {
  const stat = await fs.promises.stat(filePath);
  const exif = await parseExifFile(filePath);

  const dateFromExif =
    toValidDate(exif && (exif.DateTimeOriginal || exif.CreateDate || exif.DateCreated || exif.ModifyDate));
  const date = dateFromExif || stat.mtime;
  const gps = extractGps(exif);
  const hash = await hashFile(filePath).catch(() => null);
  const day = core.dayString(date);

  return {
    srcPath: filePath,
    fileName: path.basename(filePath),
    ext: path.extname(filePath).toLowerCase(),
    size: stat.size,
    mtimeISO: stat.mtime.toISOString(),
    atimeISO: stat.atime.toISOString(),
    dateISO: date.toISOString(),
    dateSource: dateFromExif ? 'exif' : 'file',
    day,
    year: core.yearOf(day),
    gps,
    place: gps ? placeFromGps(gps) : null,
    hash
  };
}

async function analyzePaths(inputs) {
  const files = expandPaths(inputs);
  const items = new Array(files.length);
  let next = 0;
  async function worker() {
    while (next < files.length) {
      const i = next++;
      try { items[i] = await analyzeOne(files[i]); }
      catch (err) {
        items[i] = { srcPath: files[i], fileName: path.basename(files[i]), error: err.message };
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return items.filter(Boolean);
}

// ---------------- Indice destinazioni / duplicati ----------------
function destCachePath() {
  return path.join(app.getPath('userData'), 'dest-index-cache.json');
}

function loadDestCache() {
  try { return JSON.parse(fs.readFileSync(destCachePath(), 'utf8')); } catch (_) { return {}; }
}
function saveDestCache(cache) {
  try { fs.writeFileSync(destCachePath(), JSON.stringify(cache)); } catch (_) { /* non bloccante */ }
}

async function buildDestIndex(destRoot, onProgress) {
  const byHash = new Map();       // hash -> primo percorso
  const byPath = new Map();       // percorso lower -> {hash,size}
  const entries = { hashes: new Map(), paths: new Map() };
  if (!destRoot || !fs.existsSync(destRoot)) return entries;
  const files = walkFiles(destRoot, []).filter(hasSupportedExt);
  const cacheAll = loadDestCache();
  const cache = cacheAll[destRoot] || {};
  let changed = false;
  let done = 0;
  for (const f of files) {
    let stat;
    try { stat = fs.statSync(f); } catch (_) { continue; }
    const key = path.resolve(f);
    const hit = cache[key];
    let hash;
    if (hit && hit.size === stat.size && hit.mtimeMs === stat.mtimeMs && hit.hash) {
      hash = hit.hash;
    } else {
      hash = await hashFile(f).catch(() => null);
      if (hash) { cache[key] = { size: stat.size, mtimeMs: stat.mtimeMs, hash }; changed = true; }
    }
    if (hash) byHash.set(hash, f);
    byPath.set(key.toLowerCase(), { hash, size: stat.size });
    done++;
    if (onProgress && done % 25 === 0) onProgress({ stage: 'indice', done, total: files.length });
  }
  if (changed) { cacheAll[destRoot] = cache; saveDestCache(cacheAll); }
  entries.hashes = byHash;
  entries.paths = byPath;
  entries.cache = cache;
  entries.cacheAll = cacheAll;
  return entries;
}

// Scelta azioni (copia / duplicato / rinomina) per i gruppi proposti dal renderer.
function planGroups(destRoot, groups, destIndex) {
  const batchSeen = new Map(); // hash -> primo fileName
  const plannedNames = new Map(); // cartella lower -> Set nomi lower
  const planned = [];

  for (const group of groups || []) {
    const folderRel = group.folderRel;
    const destAbs = folderRel ? path.join(destRoot, ...folderRel.split('/')) : destRoot;
    const lowerFolder = destAbs.toLowerCase();
    if (!plannedNames.has(lowerFolder)) {
      const names = new Set();
      try {
        for (const n of fs.readdirSync(destAbs)) names.add(n.toLowerCase());
      } catch (_) { /* cartella non ancora esistente */ }
      plannedNames.set(lowerFolder, names);
    }
    const usedNames = plannedNames.get(lowerFolder);
    const files = [];
    for (const item of group.items || []) {
      const entry = {
        srcPath: item.srcPath,
        fileName: item.fileName,
        size: item.size || 0,
        hash: item.hash || null,
        action: 'copy',
        finalName: item.fileName,
        reason: ''
      };
      if (item.hash && batchSeen.has(item.hash)) {
        entry.action = 'skip';
        entry.reason = 'Duplicato nella selezione';
      } else if (item.hash && destIndex.hashes.has(item.hash)) {
        entry.action = 'skip';
        entry.reason = 'Foto già presente nella destinazione';
      } else {
        if (usedNames.has(item.fileName.toLowerCase())) {
          entry.finalName = core.uniqueName(item.fileName, usedNames);
          entry.reason = 'Nome già usato nella cartella: verrà rinominata in ' + entry.finalName;
        }
        usedNames.add(entry.finalName.toLowerCase());
      }
      if (item.hash && !batchSeen.has(item.hash)) batchSeen.set(item.hash, item.fileName);
      files.push(entry);
    }
    planned.push({ folderRel, destAbs, eventName: group.eventName || '', day: group.day || '', place: group.place || '', files });
  }
  return planned;
}

// ---------------- Libreria (ricerca e mappa) ----------------
async function scanLibrary(root) {
  const files = expandPaths([root]);
  const items = [];
  const geoCache = new Map();
  let next = 0;
  async function process(file) {
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat) return;
    const rel = path.relative(root, file);
    const organized = core.parseOrganizedPath(rel);
    const exif = await parseExifFile(file);
    const gps = extractGps(exif);
    const dateExif = toValidDate(exif && (exif.DateTimeOriginal || exif.CreateDate || exif.ModifyDate));
    let place = organized ? organized.place : null;
    let lat = gps ? gps.lat : null;
    let lon = gps ? gps.lon : null;
    if (!place && gps) {
      const key = `${gps.lat.toFixed(3)},${gps.lon.toFixed(3)}`;
      if (!geoCache.has(key)) geoCache.set(key, placeFromGps(gps));
      place = geoCache.get(key);
    }
    if ((lat === null || lon === null) && place && geoDb) {
      const city = geoDb.searchByName(place);
      if (city) { lat = city.lat; lon = city.lon; }
    }
    const date = organized && organized.day ? new Date(organized.day + 'T12:00:00') : (dateExif || stat.mtime);
    items.push({
      srcPath: file,
      fileName: path.basename(file),
      size: stat.size,
      dateISO: date.toISOString(),
      day: organized ? organized.day : core.dayString(date),
      year: organized ? organized.year : core.yearOf(core.dayString(date)),
      place: place || '',
      eventName: organized ? organized.eventName : '',
      gps: (lat !== null && lon !== null) ? { lat, lon } : null,
      relative: rel
    });
  }
  async function worker() {
    while (next < files.length) {
      const i = next++;
      try { await process(files[i]); } catch (_) { /* ignora il singolo file */ }
    }
  }
  await Promise.all([worker(), worker(), worker()]);
  items.sort((a, b) => String(b.dateISO).localeCompare(String(a.dateISO)));
  return items;
}

// ---------------- IPC ----------------
function registerIpc() {
  ipcMain.handle('get-defaults', () => ({
    pictures: app.getPath('pictures'),
    defaultDest: path.join(app.getPath('pictures'), 'Foto Organizzate'),
    home: app.getPath('home')
  }));

  ipcMain.handle('choose-files', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Scegli le foto',
      properties: ['openFile', 'multiSelections'],
      filters: [{ name: 'Foto', extensions: [...core.SUPPORTED_EXTENSIONS].map((e) => e.slice(1)) }, { name: 'Tutti i file', extensions: ['*'] }]
    });
    return r.canceled ? [] : r.filePaths;
  });

  ipcMain.handle('choose-folders', async () => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Scegli le cartelle con le foto',
      properties: ['openDirectory', 'multiSelections']
    });
    return r.canceled ? [] : r.filePaths;
  });

  ipcMain.handle('choose-destination', async (_e, current) => {
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Scegli la cartella di destinazione',
      defaultPath: current || app.getPath('pictures'),
      properties: ['openDirectory', 'createDirectory']
    });
    return r.canceled ? null : r.filePaths[0];
  });

  ipcMain.handle('analyze-paths', async (_e, paths) => analyzePaths(paths));

  ipcMain.handle('preview-organize', async (event, payload) => {
    const destIndex = await buildDestIndex(payload.destRoot, (p) => {
      if (mainWindow) mainWindow.webContents.send('organize-progress', { stage: 'indice', ...p });
    });
    const planned = planGroups(payload.destRoot, payload.groups, destIndex);
    return { destRoot: payload.destRoot, groups: planned };
  });

  ipcMain.handle('cancel-organize', async () => { organizeSignal.cancelled = true; return true; });

  ipcMain.handle('execute-organize', async (event, payload) => {
    organizeSignal = { cancelled: false };
    const destIndex = await buildDestIndex(payload.destRoot, (p) => {
      event.sender.send('organize-progress', { stage: 'indice', ...p });
    });
    const planned = planGroups(payload.destRoot, payload.groups, destIndex);
    const toCopy = planned.reduce((s, g) => s + g.files.filter((f) => f.action === 'copy').length, 0);
    const skipped = planned.reduce((s, g) => s + g.files.filter((f) => f.action === 'skip').length, 0);
    let copied = 0;
    let current = 0;
    const errors = [];

    for (const group of planned) {
      for (const file of group.files) {
        if (organizeSignal.cancelled) break;
        if (file.action !== 'copy') continue;
        current++;
        event.sender.send('organize-progress', {
          stage: 'copia', current, total: toCopy, copied, skipped, errors: errors.length,
          fileName: file.fileName
        });
        const destAbs = path.join(group.destAbs, file.finalName);
        try {
          const result = await copyAndVerify(file.srcPath, destAbs, {
            expectedHash: file.hash,
            signal: organizeSignal
          });
          copied++;
          // Aggiorna l'indice locale subito (altri duplicati nella stessa esecuzione)
          destIndex.hashes.set(result.hash, destAbs);
          if (!destIndex.cache) destIndex.cache = {};
          try {
            const st = fs.statSync(destAbs);
            destIndex.cache[path.resolve(destAbs)] = { size: st.size, mtimeMs: st.mtimeMs, hash: result.hash };
          } catch (_) {}
        } catch (err) {
          if (organizeSignal.cancelled || /annullat/i.test(err.message)) {
            // copia parziale già rimossa da copyAndVerify
          } else {
            errors.push({ fileName: file.fileName, message: err.message });
          }
        }
      }
      if (organizeSignal.cancelled) break;
    }

    if (destIndex.cacheAll && destIndex.cache) {
      destIndex.cacheAll[payload.destRoot] = destIndex.cache;
      saveDestCache(destIndex.cacheAll);
    }

    const summary = {
      copied,
      skipped,
      errors,
      cancelled: organizeSignal.cancelled,
      total: toCopy
    };
    event.sender.send('organize-progress', { stage: 'fatto', ...summary });
    return summary;
  });

  ipcMain.handle('scan-library', async (_e, root) => scanLibrary(root));

  ipcMain.handle('thumbnail', async (_e, filePath) => {
    try {
      // Primo tentativo: miniatura del sistema operativo (veloce, è asincrona).
      let img = await nativeImage.createThumbnailFromPath(filePath, { width: 192, height: 192 });
      if (img.isEmpty()) {
        // Piano B: decodifica diretta (JPEG/PNG ecc.) e ridimensionamento.
        const full = nativeImage.createFromPath(filePath);
        if (!full.isEmpty()) img = full.resize({ width: 192, height: 192, quality: 'better' });
      }
      if (img.isEmpty()) return null;
      return img.toDataURL();
    } catch (_) { return null; }
  });

  ipcMain.handle('open-in-explorer', async (_e, p) => {
    if (!p) return false;
    if (fs.existsSync(p) && fs.statSync(p).isDirectory()) { await shell.openPath(p); return true; }
    shell.showItemInFolder(p);
    return true;
  });

  ipcMain.handle('check-updates-now', async () => {
    if (!app.isPackaged) return { checked: false, reason: 'dev' };
    try {
      const r = await require('electron-updater').autoUpdater.checkForUpdates();
      return { checked: true, version: r && r.updateInfo && r.updateInfo.version };
    } catch (err) {
      return { checked: false, reason: err.message };
    }
  });
}

// ---------------- Avvio ----------------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) { if (mainWindow.isMinimized()) mainWindow.restore(); mainWindow.focus(); }
  });

  app.whenReady().then(() => {
    loadGeoDb();
    registerIpc();
    createWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
