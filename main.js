'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const core = require('./lib/core');
const { GeoNamesDB } = require('./lib/geonames');
const { hashFile, copyAndVerify } = require('./lib/copy');
const { parseExifFile, parseExifHeadFile, extractEmbeddedThumbnail, extractGps, toValidDate } = require('./lib/exif');
const archiveLib = require('./lib/archive');
const perceptual = require('./lib/perceptual');
const reportLib = require('./lib/report');
const crypto = require('crypto');
const { execFile } = require('child_process');

let mainWindow = null;
let geoDb = null;
let organizeSignal = { cancelled: false };
let archiveSignal = { cancelled: false };
const CONFIDENCE_SURE = 70;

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
    backgroundColor: '#ececec',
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

// (La vecchia scansione "Libreria" è stata rimossa: ora ricerca e mappa vivono nella Galleria.)

// ---------------- Riorganizza archivio, Galleria, memoria archivio ----------------
function userDataFile(name) { return path.join(app.getPath('userData'), name); }

function readJsonFile(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (_) { return fallback; }
}
function writeJsonAtomic(file, data) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.tmp-${process.pid}`;
    fs.writeFileSync(tmp, JSON.stringify(data));
    fs.renameSync(tmp, file);
  } catch (_) { /* cache non critica */ }
}

const serialCache = new Map();
function getVolumeSerial(rootPath) {
  const letter = String(rootPath || '').slice(0, 1).toUpperCase();
  if (!/^[A-Z]$/.test(letter)) return Promise.resolve(null);
  if (serialCache.has(letter)) return serialCache.get(letter);
  const promise = new Promise((resolve) => {
    execFile('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-Command',
      `$d = Get-CimInstance Win32_LogicalDisk -Filter "DeviceID='${letter}:'" -ErrorAction SilentlyContinue; if ($d) { $d.VolumeSerialNumber }`
    ], { timeout: 15000, windowsHide: true }, (err, stdout) => {
      if (err) return resolve(null);
      const v = String(stdout || '').trim();
      resolve(v || null);
    });
  });
  serialCache.set(letter, promise);
  return promise;
}

async function rememberPath(kind, rootPath, archiveId) {
  try {
    const resolved = path.resolve(rootPath);
    const root = path.parse(resolved).root;
    const volumeSerial = await getVolumeSerial(root);
    const mem = readJsonFile(userDataFile('archive-memory.json'), {});
    mem[kind] = {
      lastPath: resolved,
      volumeSerial,
      relFromRoot: path.relative(root, resolved),
      archiveId: archiveId || (mem[kind] && mem[kind].archiveId) || null,
      updatedAt: new Date().toISOString()
    };
    writeJsonAtomic(userDataFile('archive-memory.json'), mem);
    return mem[kind];
  } catch (_) { return null; }
}

async function resolveRemembered(kind) {
  const mem = readJsonFile(userDataFile('archive-memory.json'), {});
  const entry = mem[kind];
  if (!entry || !entry.lastPath) return null;
  if (fs.existsSync(entry.lastPath)) return { path: entry.lastPath, foundBySerial: false, entry };
  if (!entry.volumeSerial || !entry.relFromRoot) return null;
  for (let code = 65; code <= 90; code++) {
    const letter = String.fromCharCode(code);
    const root = `${letter}:\\`;
    let exists = false;
    try { exists = fs.statSync(root).isDirectory(); } catch (_) {}
    if (!exists) continue;
    const serial = await getVolumeSerial(root);
    if (serial && String(serial).trim().toUpperCase() === String(entry.volumeSerial).trim().toUpperCase()) {
      const candidate = path.join(root, entry.relFromRoot);
      if (fs.existsSync(candidate)) return { path: candidate, foundBySerial: true, entry, previousPath: entry.lastPath };
    }
  }
  return null;
}

function isInsideDir(child, parent) {
  const rel = path.relative(path.resolve(parent), path.resolve(child));
  return rel === '' || (!rel.startsWith('..' + path.sep) && rel !== '..' && !path.isAbsolute(rel));
}

function placeObjectFromCity(city, distanceKm) {
  if (!city || !geoDb) return null;
  return {
    city: geoDb.displayName(city),
    country: core.countryNameIt(city.cc),
    label: geoDb.placeLabel(city),
    lat: city.lat, lon: city.lon, population: city.p || 0,
    distanceKm: distanceKm != null ? distanceKm : null
  };
}

function mainCityPlace(gps) {
  if (!gps || !geoDb) return null;
  const city = geoDb.mainCity(gps.lat, gps.lon, 75);
  if (city) return placeObjectFromCity(city, city.distanceKm);
  return {
    city: `${gps.lat.toFixed(3)}, ${gps.lon.toFixed(3)}`, country: '',
    label: `${gps.lat.toFixed(3)}, ${gps.lon.toFixed(3)}`,
    lat: gps.lat, lon: gps.lon, population: 0, distanceKm: null
  };
}

const imageHashCache = new Map();
async function getImageHash(filePath) {
  if (imageHashCache.has(filePath)) return imageHashCache.get(filePath);
  let result = null;
  try {
    let img = nativeImage.createFromPath(filePath);
    if (img.isEmpty()) {
      const embedded = await extractEmbeddedThumbnail(filePath);
      if (embedded) img = nativeImage.createFromBuffer(embedded);
    }
    if (img && !img.isEmpty()) {
      const small = img.resize({ width: 8, height: 8, quality: 'better' });
      const bmp = small.getBitmap();
      const gray = [];
      for (let i = 0; i < 64; i++) {
        const o = i * 4;
        gray.push((bmp[o] + bmp[o + 1] + bmp[o + 2]) / 3);
      }
      result = perceptual.aHashFromGray64(gray);
    }
  } catch (_) { result = null; }
  imageHashCache.set(filePath, result);
  return result;
}

async function computeArchivePlaces(items, offsets = {}, manualPlaces = {}) {
  const gpsSorted = archiveLib.buildGpsIndex(items, offsets);
  const out = [];
  for (const rawItem of items) {
    const item = { ...rawItem };
    const correctedMs = archiveLib.correctedMsOf(item, offsets);
    item.correctedMs = correctedMs;
    item.correctedDateISO = correctedMs != null ? new Date(correctedMs).toISOString() : item.rawDateISO;
    const parts = correctedMs != null ? archiveLib.localDateParts(correctedMs) : null;
    item.year = parts ? parts.year : 'Senza anno';
    item.day = parts ? parts.day : null;
    const reasons = [];
    let assigned = null;
    let suggested = null;
    let confidence = 0;

    if (manualPlaces && manualPlaces[item.srcPath]) {
      const manual = String(manualPlaces[item.srcPath]);
      const cityPart = manual.split(',')[0].trim();
      const found = geoDb ? geoDb.searchByNameLoose(cityPart) : null;
      if (found) {
        const mp = mainCityPlace({ lat: found.lat, lon: found.lon }) ||
          placeObjectFromCity(found);
        assigned = mp ? { ...mp } : { city: cityPart, country: '', label: manual };
        if (manual.includes(',')) { assigned.label = manual; assigned.city = cityPart; }
      } else {
        assigned = { city: cityPart, country: '', label: manual };
      }
      suggested = assigned;
      confidence = 100;
      reasons.push('Luogo assegnato da te');
    } else if (item.gps && item.placeGps) {
      assigned = { city: item.placeGps.city, country: item.placeGps.country || '', label: item.placeGps.label };
      suggested = assigned;
      confidence = 95;
      reasons.push(`Coordinate GPS nella foto: ${item.placeGps.label}`);
    } else {
      const t = archiveLib.temporalSuggestion(item, gpsSorted, offsets);
      let place = t.place;
      confidence = t.confidence;
      reasons.push(...t.reasons);
      const hint = item.folderHint;
      if (hint && hint.city) {
        const hintPlace = { city: hint.city, country: hint.country || '', label: hint.label };
        if (place && hint.city.toLowerCase() === place.city.toLowerCase()) {
          confidence = Math.min(97, confidence + 10);
          reasons.push(`Anche la cartella «${hint.segment}» suggerisce ${hint.label}`);
        } else if (!place) {
          place = hintPlace;
          confidence = 55;
          reasons.push(`Solo il nome della cartella «${hint.segment}» suggerisce ${hint.hintName || hint.label}`);
        } else {
          reasons.push(`La cartella «${hint.segment}» suggerisce ${hint.label}, ma le foto con GPS vicine nel tempo indicano ${place.label}`);
        }
      }
      // Riconoscimento visivo locale: scatti quasi identici a foto con GPS
      if (correctedMs != null && gpsSorted.length) {
        const cands = archiveLib.gpsWithin(gpsSorted, correctedMs, 15 * 60000, 5);
        if (cands.length) {
          const myHash = await getImageHash(item.srcPath);
          if (myHash) {
            for (const cand of cands) {
              const otherHash = await getImageHash(cand.srcPath);
              if (!otherHash) continue;
              const dist = perceptual.hamming(myHash, otherHash);
              if (dist <= 10) {
                const visPlace = { city: cand.city, country: cand.country, label: cand.label };
                if (!place) {
                  place = visPlace;
                  confidence = Math.max(confidence, 88);
                  reasons.push(`Immagine quasi identica a ${cand.fileName}, scattata nello stesso momento e con GPS a ${cand.label}`);
                } else if (place.city.toLowerCase() === cand.city.toLowerCase()) {
                  confidence = Math.max(confidence, 90);
                  reasons.push(`Immagine quasi identica a ${cand.fileName} (GPS ${cand.label}, stesso momento)`);
                } else if (confidence < CONFIDENCE_SURE) {
                  reasons.push(`Visivamente simile a ${cand.fileName} (GPS ${cand.label}), ma il suggerimento temporale era diverso`);
                }
                break;
              }
            }
          }
        }
      }
      suggested = place;
      if (place && confidence >= CONFIDENCE_SURE) assigned = place;
    }

    item.assignedPlace = assigned;
    item.suggestedPlace = suggested;
    item.confidence = confidence;
    item.confidenceLabel = archiveLib.confidenceLabel(confidence);
    item.reasons = reasons;
    item.category = assigned ? 'place' : 'dc';
    out.push(item);
  }
  return out;
}

async function estimateProposals(items) {
  const gpsItems = items.filter((i) => i.gps);
  if (!gpsItems.length) return [];
  const gpsTimes = gpsItems.map((i) => i.rawMs).filter((x) => x != null).sort((a, b) => a - b);
  const gpsSorted = archiveLib.buildGpsIndex(items, {});
  const byDevice = new Map();
  for (const it of items) {
    if (it.gps) continue;
    if (!byDevice.has(it.deviceKey)) byDevice.set(it.deviceKey, []);
    byDevice.get(it.deviceKey).push(it);
  }
  const proposals = [];
  for (const [deviceKey, devItems] of byDevice) {
    if (devItems.length < 2) continue;
    const times = devItems.map((i) => i.rawMs).filter((x) => x != null);
    const est = archiveLib.estimateClockOffset(times, gpsTimes);
    if (!est) continue;
    // esempi concreti (con confronto visivo locale quando possibile)
    const examples = [];
    const sortedDev = [...devItems].sort((a, b) => (a.rawMs || 0) - (b.rawMs || 0));
    for (const cam of sortedDev) {
      if (examples.length >= 12 || cam.rawMs == null) continue;
      const corrected = cam.rawMs + est.offsetMinutes * 60000;
      const near = archiveLib.gpsWithin(gpsSorted, corrected, 5 * 60000, 1);
      if (!near.length) continue;
      const phone = near[0];
      let dist = null;
      const h1 = await getImageHash(cam.srcPath);
      const h2 = await getImageHash(phone.srcPath);
      if (h1 && h2) dist = perceptual.hamming(h1, h2);
      examples.push({
        cameraFile: cam.fileName, phoneFile: phone.fileName,
        correctedISO: new Date(corrected).toISOString(), phoneISO: new Date(phone.ms).toISOString(),
        gpsLabel: phone.label, visualDistance: dist
      });
    }
    proposals.push({
      deviceKey,
      deviceLabel: devItems[0].deviceLabel || deviceKey,
      offsetMinutes: est.offsetMinutes,
      matches: est.matches,
      matchesAtZero: est.matchesAtZero,
      visualSimilar: examples.filter((e) => e.visualDistance != null && e.visualDistance <= 10).length,
      examples
    });
  }
  return proposals;
}

let archiveAnalysisCache = null;
function loadAnalysisCache() {
  if (!archiveAnalysisCache) {
    archiveAnalysisCache = readJsonFile(userDataFile('archive-cache.json'), { entries: {} });
    if (!archiveAnalysisCache.entries) archiveAnalysisCache.entries = {};
  }
  return archiveAnalysisCache;
}
function saveAnalysisCache() {
  if (archiveAnalysisCache) writeJsonAtomic(userDataFile('archive-cache.json'), archiveAnalysisCache);
}

async function analyzeArchive(sourceRoot, sender) {
  archiveSignal = { cancelled: false };
  const root = path.resolve(sourceRoot);
  const files = expandPaths([root]).sort((a, b) => a.localeCompare(b));
  const serial = await getVolumeSerial(path.parse(root).root);
  const driveRoot = path.parse(root).root;
  const cache = loadAnalysisCache();
  const hintCache = new Map();
  const lookupCity = (phrase) => {
    const ck = `p:${phrase}`;
    if (hintCache.has(ck)) return hintCache.get(ck);
    let result = null;
    if (geoDb) {
      const city = geoDb.searchByNameLoose(phrase);
      if (city) {
        const main = mainCityPlace({ lat: city.lat, lon: city.lon });
        result = {
          city: main ? main.city : geoDb.displayName(city),
          country: main ? main.country : core.countryNameIt(city.cc),
          label: main ? main.label : geoDb.placeLabel(city),
          hintName: geoDb.placeLabel(city),
          population: city.p || 0
        };
      }
    }
    hintCache.set(ck, result);
    return result;
  };

  const items = new Array(files.length);
  let next = 0;
  let doneCount = 0;
  let lastProgress = 0;
  async function processOne(file) {
    const stat = await fs.promises.stat(file);
    const rel = path.relative(root, file);
    const dirSegs = rel.split(path.sep).slice(0, -1);
    const cacheKey = serial
      ? `${serial}|${path.relative(driveRoot, file)}|${stat.size}|${stat.mtimeMs}`
      : `${file}|${stat.size}|${stat.mtimeMs}`;
    let entry = cache.entries[cacheKey];
    if (!entry) {
      const hash = await hashFile(file).catch(() => null);
      const exif = await parseExifHeadFile(file);
      const dateExif = toValidDate(exif && (exif.DateTimeOriginal || exif.CreateDate || exif.DateCreated || exif.ModifyDate));
      const make = exif && exif.Make ? String(exif.Make).trim() : '';
      const model = exif && exif.Model ? String(exif.Model).trim() : '';
      entry = {
        hash,
        rawDateISO: (dateExif || stat.mtime).toISOString(),
        dateSource: dateExif ? 'exif' : 'file',
        gps: extractGps(exif),
        make, model,
        deviceKey: archiveLib.deviceKeyFrom(make, model, path.basename(file))
      };
      cache.entries[cacheKey] = entry;
    }
    const hintKey = dirSegs.join('|');
    if (!hintCache.has(hintKey)) {
      hintCache.set(hintKey, archiveLib.findFolderHint(dirSegs, lookupCity));
    }
    const hint = hintCache.get(hintKey);
    const rawDate = new Date(entry.rawDateISO);
    const gps = entry.gps || null;
    return {
      srcPath: file,
      fileName: path.basename(file),
      ext: path.extname(file).toLowerCase(),
      size: stat.size,
      mtimeMs: stat.mtimeMs,
      mtimeISO: stat.mtime.toISOString(),
      rawMs: rawDate.getTime(),
      rawDateISO: entry.rawDateISO,
      dateSource: entry.dateSource,
      make: entry.make || '', model: entry.model || '',
      deviceKey: entry.deviceKey,
      deviceLabel: archiveLib.deviceLabelFrom(entry.make, entry.model, entry.deviceKey),
      gps,
      placeGps: gps ? mainCityPlace(gps) : null,
      folderHint: hint ? { city: hint.city, country: hint.country, label: hint.label, hintName: hint.hintName, segment: hint.segment } : null,
      baseTop: dirSegs.length ? dirSegs[0] : path.basename(root),
      relPath: rel.split(path.sep).join('/')
    };
  }
  async function worker() {
    while (next < files.length) {
      if (archiveSignal.cancelled) return;
      const i = next++;
      try { items[i] = await processOne(files[i]); }
      catch (err) { items[i] = null; }
      doneCount++;
      if (doneCount % 500 === 0) saveAnalysisCache();
      const now = Date.now();
      if (sender && now - lastProgress > 250) {
        lastProgress = now;
        sender.send('archive-progress', { job: 'analyze', stage: 'analisi', done: doneCount, total: files.length, fileName: path.basename(files[i]) });
      }
    }
  }
  await Promise.all([worker(), worker()]);
  saveAnalysisCache();
  const present = items.filter(Boolean);
  if (archiveSignal.cancelled) {
    return { cancelled: true, sourceRoot: root, items: present, proposals: [], done: doneCount, total: files.length };
  }
  const enriched = await computeArchivePlaces(present, {}, {});
  const proposals = await estimateProposals(enriched);
  await rememberPath('source', root, null);
  return {
    cancelled: false, sourceRoot: root, items: enriched, proposals,
    totalFiles: enriched.length,
    totalBytes: enriched.reduce((s, i) => s + (i.size || 0), 0)
  };
}

function archiveMarkerPath(destRoot) { return path.join(destRoot, '.organizzafoto-archive.json'); }
function archiveManifestPath(destRoot) { return path.join(destRoot, '.organizzafoto-manifest.json'); }

function ensureArchiveMarker(destRoot) {
  const file = archiveMarkerPath(destRoot);
  const existing = readJsonFile(file, null);
  if (existing && existing.archiveId) return existing.archiveId;
  const marker = { archiveId: crypto.randomUUID(), createdAt: new Date().toISOString(), app: 'OrganizzaFoto' };
  writeJsonAtomic(file, marker);
  return marker.archiveId;
}

function readManifest(destRoot) { return readJsonFile(archiveManifestPath(destRoot), null); }
function writeManifest(destRoot, manifest) { writeJsonAtomic(archiveManifestPath(destRoot), manifest); }

function archiveDestStatus(destRoot, sourceRoot) {
  const root = path.resolve(destRoot || '');
  const manifest = readManifest(root);
  const marker = readJsonFile(archiveMarkerPath(root), null);
  if (!manifest) return { exists: false, root, archiveId: marker && marker.archiveId };
  const entries = Object.values(manifest.items || {});
  return {
    exists: true, root,
    archiveId: marker && marker.archiveId,
    sourceRoot: manifest.sourceRoot || null,
    sourceMatches: sourceRoot ? String(manifest.sourceRoot || '').toLowerCase() === path.resolve(sourceRoot).toLowerCase() : null,
    done: entries.filter((e) => e.status === 'done').length,
    total: entries.length,
    createdAt: manifest.createdAt || null
  };
}

async function archiveCopy(payload, sender) {
  archiveSignal = { cancelled: false };
  const destRoot = path.resolve(payload.destRoot);
  const sourceRoot = payload.sourceRoot ? path.resolve(payload.sourceRoot) : null;
  const fail = (code, message, extra = {}) => ({ ok: false, code, message, ...extra });

  if (sourceRoot && (isInsideDir(destRoot, sourceRoot))) {
    return fail('dest-inside-source', 'La cartella di destinazione non può stare dentro la cartella degli originali: scegli un\'altra cartella, così gli originali sono al sicuro.');
  }
  if (sourceRoot && isInsideDir(sourceRoot, destRoot) && path.resolve(sourceRoot) !== destRoot) {
    return fail('source-inside-dest', 'La cartella degli originali è dentro la destinazione: scegli due cartelle separate.');
  }

  await fs.promises.mkdir(destRoot, { recursive: true });
  const archiveId = ensureArchiveMarker(destRoot);

  if (payload.restart) {
    try { await fs.promises.unlink(archiveManifestPath(destRoot)); } catch (_) {}
  }
  let manifest = readManifest(destRoot);
  if (manifest && sourceRoot && manifest.sourceRoot &&
      path.resolve(manifest.sourceRoot).toLowerCase() !== sourceRoot.toLowerCase()) {
    return fail('source-mismatch', 'In questa cartella c\'è già una copia di un altro archivio. Scegli un\'altra destinazione, oppure ricomincia cancellando il vecchio promemoria di copia.', { archiveId });
  }
  if (!manifest) {
    manifest = { version: 1, sourceRoot, createdAt: new Date().toISOString(), items: {} };
  }
  if (!manifest.items) manifest.items = {};
  if (sourceRoot) manifest.sourceRoot = sourceRoot;

  const batchByHash = new Map();
  const usedNames = new Map();
  const namesForFolder = (destAbs) => {
    const k = destAbs.toLowerCase();
    if (!usedNames.has(k)) {
      const set = new Set();
      try { for (const n of fs.readdirSync(destAbs)) set.add(n.toLowerCase()); } catch (_) {}
      usedNames.set(k, set);
    }
    return usedNames.get(k);
  };

  const entries = [];
  for (const a of payload.assignments || []) {
    const srcPath = path.resolve(a.srcPath);
    const destAbsDir = path.join(destRoot, ...String(a.destRel).split('/'));
    const baseName = a.finalName || path.basename(srcPath);
    const entry = {
      srcPath, destRel: a.destRel, destAbsDir,
      fileName: path.basename(srcPath), size: a.size || 0, hash: a.hash || null,
      mtimeMs: a.mtimeMs || null, finalName: baseName,
      action: 'copy', oldDestAbs: null
    };
    if (entry.hash && batchByHash.has(entry.hash)) {
      entry.action = 'skip-duplicate';
      entries.push(entry);
      continue;
    }
    if (entry.hash) batchByHash.set(entry.hash, srcPath);

    const man = manifest.items[srcPath];
    const used = namesForFolder(destAbsDir);
    if (man && man.status === 'done' && man.hash && entry.hash && man.hash === entry.hash) {
      const manAbs = path.join(destRoot, ...String(man.destRel).split('/'), man.finalName);
      let existsOk = false;
      try { existsOk = fs.statSync(manAbs).size === entry.size; } catch (_) {}
      if (existsOk && man.destRel === a.destRel && !used.has(baseName.toLowerCase())) {
        entry.action = 'already-done';
        entry.finalName = man.finalName;
        used.add(entry.finalName.toLowerCase());
        entries.push(entry);
        continue;
      }
      if (existsOk) entry.oldDestAbs = manAbs;
    }
    if (used.has(baseName.toLowerCase())) {
      const candidate = path.join(destAbsDir, baseName);
      if (fs.existsSync(candidate)) entry.action = 'check-existing';
      else entry.finalName = core.uniqueName(baseName, used);
    }
    used.add(entry.finalName.toLowerCase());
    entries.push(entry);
  }

  const neededBytes = entries
    .filter((e) => e.action === 'copy' || e.action === 'check-existing')
    .reduce((s, e) => s + (e.size || 0), 0);

  let freeBytes = null;
  try {
    const st = await fs.promises.statfs(destRoot);
    freeBytes = Number(st.bavail) * Number(st.bsize);
  } catch (_) { freeBytes = null; }
  if (freeBytes != null && neededBytes > freeBytes) {
    writeManifest(destRoot, manifest);
    return fail('spazio-insufficiente',
      `Spazio libero non sufficiente: servono circa ${(neededBytes / 1e9).toFixed(1)} GB, liberi ${(freeBytes / 1e9).toFixed(1)} GB. Libera spazio o scegli un altro disco.`,
      { neededBytes, freeBytes, archiveId });
  }

  let copied = 0;
  let alreadyDone = 0;
  let skippedDuplicates = 0;
  let bytesDone = 0;
  let current = 0;
  const errors = [];
  const totalEntries = entries.length;

  for (const entry of entries) {
    if (archiveSignal.cancelled) break;
    current++;
    if (sender) {
      sender.send('archive-progress', {
        job: 'copy', stage: 'copia', current, total: totalEntries,
        copied, alreadyDone, skippedDuplicates, errors: errors.length,
        bytesDone, bytesTotal: neededBytes, fileName: entry.fileName
      });
    }
    if (entry.action === 'skip-duplicate') { skippedDuplicates++; continue; }
    if (entry.action === 'already-done') { alreadyDone++; bytesDone += entry.size || 0; continue; }

    const used = namesForFolder(entry.destAbsDir);
    let destAbs = path.join(entry.destAbsDir, entry.finalName);
    try {
      // Se il nome esiste già, decidi solo dopo aver confrontato le impronte
      if (fs.existsSync(destAbs)) {
        const srcHashNow = entry.hash || await hashFile(entry.srcPath);
        const existingHash = await hashFile(destAbs).catch(() => null);
        if (existingHash && srcHashNow && existingHash === srcHashNow) {
          alreadyDone++;
          bytesDone += entry.size || 0;
          manifest.items[entry.srcPath] = {
            destRel: entry.destRel, finalName: entry.finalName, size: entry.size,
            hash: srcHashNow, status: 'done', copiedAt: new Date().toISOString()
          };
          continue;
        }
        entry.finalName = core.uniqueName(entry.fileName, used);
        used.add(entry.finalName.toLowerCase());
        destAbs = path.join(entry.destAbsDir, entry.finalName);
      }

      let expectedHash = entry.hash;
      try {
        const st = await fs.promises.stat(entry.srcPath);
        if (entry.mtimeMs != null && st.mtimeMs !== entry.mtimeMs) expectedHash = null;
        entry.size = st.size;
      } catch (_) {}

      const result = await copyAndVerify(entry.srcPath, destAbs, {
        expectedHash, signal: archiveSignal
      });
      copied++;
      bytesDone += entry.size || 0;
      manifest.items[entry.srcPath] = {
        destRel: entry.destRel, finalName: entry.finalName, size: entry.size,
        hash: result.hash, status: 'done', copiedAt: new Date().toISOString()
      };
      if (entry.oldDestAbs && path.resolve(entry.oldDestAbs) !== path.resolve(destAbs) &&
          isInsideDir(entry.oldDestAbs, destRoot)) {
        try { await fs.promises.unlink(entry.oldDestAbs); } catch (_) {}
      }
      if (copied % 20 === 0) writeManifest(destRoot, manifest);
    } catch (err) {
      if (!archiveSignal.cancelled && !/annullat/i.test(err.message)) {
        errors.push({ fileName: entry.fileName, message: err.message });
      }
    }
  }

  writeManifest(destRoot, manifest);
  await rememberPath('gallery', destRoot, archiveId);
  await rememberPath('reorganizeDest', destRoot, archiveId);
  return {
    ok: true,
    cancelled: archiveSignal.cancelled,
    copied, alreadyDone, skippedDuplicates, errors,
    total: totalEntries, neededBytes, freeBytes, archiveId
  };
}

// ---------------- Galleria ----------------
let galleryCache = null;
function loadGalleryCache() {
  if (!galleryCache) {
    galleryCache = readJsonFile(userDataFile('gallery-cache.json'), { archives: {} });
    if (!galleryCache.archives) galleryCache.archives = {};
  }
  return galleryCache;
}
function saveGalleryCache() {
  if (galleryCache) writeJsonAtomic(userDataFile('gallery-cache.json'), galleryCache);
}

async function scanGallery(rootInput, sender) {
  const root = path.resolve(rootInput);
  const marker = readJsonFile(archiveMarkerPath(root), null);
  const archiveId = marker && marker.archiveId ? marker.archiveId : null;
  const rootKey = archiveId || root;
  const manifest = readManifest(root);
  const sourceByDest = new Map();
  if (manifest && manifest.items) {
    for (const [src, e] of Object.entries(manifest.items)) {
      if (e.destRel && e.finalName) sourceByDest.set(`${e.destRel}/${e.finalName}`, src);
    }
  }
  const files = expandPaths([root]).sort((a, b) => a.localeCompare(b));
  const cacheAll = loadGalleryCache();
  if (!cacheAll.archives[rootKey]) cacheAll.archives[rootKey] = { entries: {} };
  const entriesCache = cacheAll.archives[rootKey].entries;

  const items = new Array(files.length);
  let next = 0;
  let doneCount = 0;
  async function processOne(file) {
    const stat = await fs.promises.stat(file);
    const rel = path.relative(root, file);
    const relPosix = rel.split(path.sep).join('/');
    const ckey = `${relPosix}|${stat.size}|${stat.mtimeMs}`;
    let entry = entriesCache[ckey];
    const relDirOf = relPosix.includes('/') ? relPosix.slice(0, relPosix.lastIndexOf('/')) : '';
    const cacheKeyForEntry = ckey.split('|')[0];
    // cerca anche per percorso relativo (sopravvive al cambio lettera, stessa chiave)
    if (!entry) entry = entriesCache[cacheKeyForEntry];
    if (!entry || entry.size !== stat.size || entry.mtimeMs !== stat.mtimeMs) {
      const exif = await parseExifHeadFile(file);
      const dateExif = toValidDate(exif && (exif.DateTimeOriginal || exif.CreateDate || exif.DateCreated || exif.ModifyDate));
      const make = exif && exif.Make ? String(exif.Make).trim() : '';
      const model = exif && exif.Model ? String(exif.Model).trim() : '';
      entry = {
        size: stat.size, mtimeMs: stat.mtimeMs,
        rawDateISO: (dateExif || stat.mtime).toISOString(),
        dateSource: dateExif ? 'exif' : 'file',
        gps: extractGps(exif), make, model,
        deviceKey: archiveLib.deviceKeyFrom(make, model, path.basename(file))
      };
      entriesCache[cacheKeyForEntry] = entry;
    }
    const parsed = archiveLib.parseGalleryRelPath(rel);
    let city = '';
    let country = '';
    let placeLabel = '';
    let mapLat = null;
    let mapLon = null;
    if (parsed.organized) {
      placeLabel = parsed.organized.place || '';
      city = placeLabel.split(',')[0].trim();
      const found = geoDb ? geoDb.searchByNameLoose(city) : null;
      if (found) { country = core.countryNameIt(found.cc); mapLat = found.lat; mapLon = found.lon; }
    } else if (parsed.placeSeg) {
      const found = geoDb ? geoDb.searchByNameLoose(parsed.placeSeg) : null;
      if (found) {
        city = geoDb.displayName(found);
        country = core.countryNameIt(found.cc);
        placeLabel = geoDb.placeLabel(found);
        mapLat = found.lat; mapLon = found.lon;
      } else {
        city = parsed.placeSeg;
        placeLabel = parsed.placeSeg;
      }
    }
    let gps = entry.gps || null;
    if (!placeLabel && gps) {
      const mp = mainCityPlace(gps);
      if (mp) { city = mp.city; country = mp.country; placeLabel = mp.label; }
    }
    if (gps) { mapLat = gps.lat; mapLon = gps.lon; }
    if (parsed.category === 'dc') placeLabel = 'Da controllare';
    const dateObj = new Date(entry.rawDateISO);
    const day = core.dayString(dateObj);
    return {
      srcPath: file,
      fileName: path.basename(file),
      ext: path.extname(file).toLowerCase(),
      size: stat.size,
      dateISO: entry.rawDateISO,
      day,
      year: parsed.yearTop || core.yearOf(day) || '',
      folderYear: parsed.yearTop || '',
      base: parsed.base || '',
      city, country, place: placeLabel,
      category: parsed.category,
      eventName: parsed.organized ? parsed.organized.eventName : '',
      make: entry.make || '', model: entry.model || '',
      deviceKey: entry.deviceKey,
      deviceLabel: archiveLib.deviceLabelFrom(entry.make, entry.model, entry.deviceKey),
      gps, mapLat, mapLon,
      relPath: relPosix,
      dirRel: relDirOf,
      sourcePath: sourceByDest.get(relPosix) || null,
      thumbKey: `${rootKey}|${relPosix}|${stat.size}|${stat.mtimeMs}`
    };
  }
  async function worker() {
    while (next < files.length) {
      const i = next++;
      try { items[i] = await processOne(files[i]); } catch (_) { items[i] = null; }
      doneCount++;
      if (doneCount % 500 === 0) saveGalleryCache();
      if (sender && doneCount % 5 === 0) {
        sender.send('archive-progress', { job: 'gallery', stage: 'galleria', done: doneCount, total: files.length, fileName: path.basename(files[i]) });
      }
    }
  }
  await Promise.all([worker(), worker()]);
  saveGalleryCache();
  const present = items.filter(Boolean);
  present.sort((a, b) => a.dirRel.localeCompare(b.dirRel) || String(a.dateISO).localeCompare(String(b.dateISO)));
  await rememberPath('gallery', root, archiveId);
  return { root, archiveId, items: present };
}

function thumbCachePaths(thumbKey) {
  const hash = crypto.createHash('sha256').update(String(thumbKey)).digest('hex');
  const dir = userDataFile('thumbnails');
  return { img: path.join(dir, `${hash}.img`), fail: path.join(dir, `${hash}.vuoto`) };
}

async function generateThumbBuffer(filePath, size) {
  const ext = path.extname(filePath).toLowerCase();
  const isRawLike = ['.heic', '.heif', '.arw', '.cr2', '.cr3', '.nef', '.dng', '.tif', '.tiff', '.orf', '.rw2'].includes(ext);
  const tryOsThumb = async () => {
    try {
      const img = await nativeImage.createThumbnailFromPath(filePath, { width: size, height: size });
      if (img && !img.isEmpty()) return img.toPNG();
    } catch (_) {}
    return null;
  };
  const tryEmbedded = async () => {
    try {
      const embedded = await extractEmbeddedThumbnail(filePath);
      if (!embedded) return null;
      const img = nativeImage.createFromBuffer(embedded);
      if (img && !img.isEmpty()) {
        const resized = img.getSize().width > size ? img.resize({ width: size, height: size, quality: 'better' }) : img;
        return resized.toPNG();
      }
      return embedded;
    } catch (_) { return null; }
  };
  const tryDecode = async () => {
    try {
      const img = nativeImage.createFromPath(filePath);
      if (img && !img.isEmpty()) return img.resize({ width: size, height: size, quality: 'better' }).toPNG();
    } catch (_) {}
    return null;
  };
  if (isRawLike) {
    return (await tryOsThumb()) || (await tryEmbedded()) || (await tryDecode());
  }
  return (await tryDecode()) || (await tryOsThumb()) || (await tryEmbedded());
}

async function galleryThumbnail(payload) {
  const filePath = payload.path;
  const key = payload.thumbKey || filePath;
  const paths = thumbCachePaths(key);
  try {
    if (fs.existsSync(paths.img)) {
      const buf = await fs.promises.readFile(paths.img);
      return 'data:image/png;base64,' + buf.toString('base64');
    }
    if (fs.existsSync(paths.fail)) return null;
  } catch (_) {}
  const buf = await generateThumbBuffer(filePath, 224);
  try {
    fs.mkdirSync(path.dirname(paths.img), { recursive: true });
    if (buf) {
      await fs.promises.writeFile(paths.img, buf);
      return 'data:image/png;base64,' + Buffer.from(buf).toString('base64');
    }
    await fs.promises.writeFile(paths.fail, 'vuoto');
  } catch (_) {}
  return null;
}

async function galleryOpenImage(filePath) {
  try {
    const img = await nativeImage.createThumbnailFromPath(filePath, { width: 1600, height: 1600 });
    if (img && !img.isEmpty()) return img.toDataURL();
  } catch (_) {}
  const embedded = await extractEmbeddedThumbnail(filePath).catch(() => null);
  if (embedded) {
    try {
      const img = nativeImage.createFromBuffer(embedded);
      if (img && !img.isEmpty()) {
        const resized = img.getSize().width > 1600 ? img.resize({ width: 1600, height: 1600, quality: 'better' }) : img;
        return resized.toDataURL();
      }
    } catch (_) {}
    return 'data:image/jpeg;base64,' + embedded.toString('base64');
  }
  try {
    const img = nativeImage.createFromPath(filePath);
    if (img && !img.isEmpty()) return img.resize({ width: 1600, height: 1600, quality: 'better' }).toDataURL();
  } catch (_) {}
  return null;
}

async function galleryMove(payload) {
  const root = path.resolve(payload.galleryRoot);
  const srcPath = path.resolve(payload.srcPath);
  const destFolder = path.resolve(payload.destFolderAbs);
  if (!isInsideDir(srcPath, root) || !isInsideDir(destFolder, root)) {
    return { ok: false, message: 'Operazione annullata: la foto deve restare dentro la cartella della copia riorganizzata.' };
  }
  if (path.dirname(srcPath).toLowerCase() === destFolder.toLowerCase()) {
    return { ok: false, message: 'La foto è già in quella cartella.' };
  }
  await fs.promises.mkdir(destFolder, { recursive: true });
  const used = new Set(fs.readdirSync(destFolder).map((n) => n.toLowerCase()));
  const finalName = core.uniqueName(path.basename(srcPath), used);
  const destAbs = path.join(destFolder, finalName);
  // Copia verificata, poi si rimuove SOLO la copia di partenza (mai l'originale)
  await copyAndVerify(srcPath, destAbs, {});
  await fs.promises.unlink(srcPath);
  // Se la cartella di partenza (della copia) è rimasta vuota, toglila
  try { await fs.promises.rmdir(path.dirname(srcPath)); } catch (_) { /* non vuota: resta */ }
  // Aggiorna il promemoria di copia, se presente
  const manifest = readManifest(root);
  if (manifest && manifest.items) {
    const oldRelDir = path.relative(root, path.dirname(srcPath)).split(path.sep).join('/');
    const oldName = path.basename(srcPath);
    const newRelDir = path.relative(root, destFolder).split(path.sep).join('/');
    for (const entry of Object.values(manifest.items)) {
      if (entry.destRel === oldRelDir && entry.finalName === oldName) {
        entry.destRel = newRelDir;
        entry.finalName = finalName;
      }
    }
    writeManifest(root, manifest);
  }
  return { ok: true, newPath: destAbs, fileName: finalName };
}

async function verifyGalleryCopies(rootInput, sender) {
  archiveSignal = { cancelled: false };
  const root = path.resolve(rootInput);
  const manifest = readManifest(root);
  if (!manifest || !manifest.items) {
    return { ok: false, message: 'In questa cartella non c\'è il promemoria delle copie riorganizzate: la verifica è disponibile per le cartelle create con «Riorganizza archivio».' };
  }
  const entries = Object.entries(manifest.items);
  const missing = [];
  const mismatched = [];
  let checked = 0;
  for (const [srcPath, e] of entries) {
    if (archiveSignal.cancelled) break;
    const destAbs = path.join(root, ...String(e.destRel).split('/'), e.finalName);
    const label = `${e.destRel}/${e.finalName}`;
    let stat = null;
    try { stat = await fs.promises.stat(destAbs); } catch (_) { stat = null; }
    if (!stat) { missing.push(label); checked++; continue; }
    if (stat.size !== e.size) { mismatched.push(label); checked++; continue; }
    const h = await hashFile(destAbs).catch(() => null);
    if (h !== e.hash) mismatched.push(label);
    checked++;
    if (sender && checked % 10 === 0) {
      sender.send('archive-progress', { job: 'verify', stage: 'verifica', done: checked, total: entries.length, fileName: e.finalName });
    }
  }
  return {
    ok: true, cancelled: archiveSignal.cancelled,
    checked, total: entries.length, missing, mismatched
  };
}

let galleryHashCache = null;
function loadGalleryHashCache() {
  if (!galleryHashCache) {
    galleryHashCache = readJsonFile(userDataFile('gallery-hash-cache.json'), { entries: {} });
    if (!galleryHashCache.entries) galleryHashCache.entries = {};
  }
  return galleryHashCache;
}

async function findGalleryDuplicates(rootInput, sender) {
  archiveSignal = { cancelled: false };
  const root = path.resolve(rootInput);
  const marker = readJsonFile(archiveMarkerPath(root), null);
  const rootKey = (marker && marker.archiveId) || root;
  const cache = loadGalleryHashCache();
  const files = expandPaths([root]).sort((a, b) => a.localeCompare(b));
  const entries = new Array(files.length);
  let next = 0;
  let done = 0;
  async function worker() {
    while (next < files.length) {
      if (archiveSignal.cancelled) return;
      const i = next++;
      const file = files[i];
      try {
        const stat = await fs.promises.stat(file);
        const relPosix = path.relative(root, file).split(path.sep).join('/');
        const key = `${rootKey}|${relPosix}|${stat.size}|${stat.mtimeMs}`;
        let h = cache.entries[key];
        if (!h) {
          h = await hashFile(file);
          if (h) cache.entries[key] = h;
        }
        entries[i] = { path: relPosix, hash: h, size: stat.size };
      } catch (_) { entries[i] = null; }
      done++;
      if (done % 500 === 0) writeJsonAtomic(userDataFile('gallery-hash-cache.json'), cache);
      if (sender && done % 10 === 0) {
        sender.send('archive-progress', { job: 'duplicates', stage: 'duplicati', done, total: files.length, fileName: path.basename(file) });
      }
    }
  }
  await Promise.all([worker(), worker()]);
  writeJsonAtomic(userDataFile('gallery-hash-cache.json'), cache);
  // Dentro ogni gruppo, prima le copie già nel promemoria (quelle "vere"
  // della raccolta), poi le altre: così si tiene il file originale della
  // copia riorganizzata e si rimuovono solo le copie extra.
  const manifest = readManifest(root);
  const tracked = new Set();
  if (manifest && manifest.items) {
    for (const e of Object.values(manifest.items)) tracked.add(`${e.destRel}/${e.finalName}`);
  }
  const groups = reportLib.groupDuplicates(entries.filter(Boolean)).map((g) => ({
    ...g,
    paths: [...g.paths].sort((a, b) =>
      ((tracked.has(a) ? 0 : 1) - (tracked.has(b) ? 0 : 1)) || a.localeCompare(b))
  }));
  return {
    cancelled: archiveSignal.cancelled,
    scanned: done,
    groups
  };
}

async function deleteGalleryCopies(payload) {
  const root = path.resolve(payload.root);
  const marker = readJsonFile(archiveMarkerPath(root), null);
  if (!marker || !marker.archiveId) {
    return { ok: false, message: 'Rimozione rifiutata: questa non è una cartella di copie riorganizzate (manca il promemoria del programma), quindi non tocco nessun file.' };
  }
  const deleted = [];
  const errors = [];
  for (const relPosix of payload.relPaths || []) {
    const abs = path.resolve(root, ...String(relPosix).split('/'));
    if (!isInsideDir(abs, root) || path.resolve(abs) === root) {
      errors.push({ path: relPosix, message: 'Percorso fuori dalla cartella: ignorato' });
      continue;
    }
    try {
      await fs.promises.unlink(abs);
      deleted.push(relPosix);
    } catch (err) {
      errors.push({ path: relPosix, message: err.message });
    }
  }
  // Se una copia rimossa era nel promemoria, aggiornalo (le altre restano valide)
  if (deleted.length) {
    const manifest = readManifest(root);
    if (manifest && manifest.items) {
      for (const [src, e] of Object.entries(manifest.items)) {
        if (deleted.includes(`${e.destRel}/${e.finalName}`)) delete manifest.items[src];
      }
      writeManifest(root, manifest);
    }
  }
  return { ok: true, deleted, errors };
}

async function exportGalleryCsv(payload) {
  let savePath = payload.savePath || null;
  if (!savePath) {
    const r = await dialog.showSaveDialog(mainWindow, {
      title: 'Esporta elenco della galleria',
      defaultPath: payload.defaultName || 'OrganizzaFoto-elenco.csv',
      filters: [{ name: 'File CSV (Excel)', extensions: ['csv'] }]
    });
    if (r.canceled || !r.filePath) return { cancelled: true };
    savePath = r.filePath;
  }
  const content = '\ufeff' + reportLib.buildCsv(payload.headers || [], payload.rows || []);
  await fs.promises.writeFile(savePath, content, 'utf8');
  return { ok: true, path: savePath };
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

  // ---- Riorganizza archivio ----
  ipcMain.handle('archive-analyze', async (event, sourceRoot) => analyzeArchive(sourceRoot, event.sender));

  ipcMain.handle('archive-cancel', async () => {
    archiveSignal.cancelled = true;
    return true;
  });

  ipcMain.handle('archive-recompute', async (_e, payload) => {
    const items = await computeArchivePlaces(payload.items || [], payload.offsets || {}, payload.manualPlaces || {});
    return items;
  });

  ipcMain.handle('archive-tree', async (_e, payload) => {
    const items = (payload.items || []).map((it) => {
      const clone = { ...it };
      if (payload.nodeOverrides && payload.nodeOverrides[clone.srcPath]) {
        clone.nodeOverride = payload.nodeOverrides[clone.srcPath];
      }
      return clone;
    });
    const plan = archiveLib.planDestinations(items, { renames: payload.renames || {} });
    const assignments = {};
    for (const [src, val] of plan.assignments) assignments[src] = val;
    return { assignments, nodes: plan.nodes };
  });

  ipcMain.handle('archive-copy', async (event, payload) => archiveCopy(payload, event.sender));

  ipcMain.handle('archive-dest-status', async (_e, payload) => archiveDestStatus(payload.destRoot, payload.sourceRoot));

  // ---- Galleria / memoria archivio ----
  ipcMain.handle('archive-resolve-remembered', async (_e, kind) => resolveRemembered(kind || 'gallery'));

  ipcMain.handle('gallery-scan', async (event, root) => scanGallery(root, event.sender));

  ipcMain.handle('gallery-thumbnail', async (_e, payload) => galleryThumbnail(payload || {}));

  ipcMain.handle('gallery-open-image', async (_e, filePath) => galleryOpenImage(filePath));

  ipcMain.handle('gallery-move', async (_e, payload) => {
    try { return await galleryMove(payload); }
    catch (err) { return { ok: false, message: err.message }; }
  });

  ipcMain.handle('gallery-verify', async (event, root) => verifyGalleryCopies(root, event.sender));

  ipcMain.handle('gallery-find-duplicates', async (event, root) => findGalleryDuplicates(root, event.sender));

  ipcMain.handle('gallery-delete-copies', async (_e, payload) => {
    try { return await deleteGalleryCopies(payload); }
    catch (err) { return { ok: false, message: err.message }; }
  });

  ipcMain.handle('gallery-export-csv', async (_e, payload) => {
    try { return await exportGalleryCsv(payload || {}); }
    catch (err) { return { ok: false, message: err.message }; }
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
