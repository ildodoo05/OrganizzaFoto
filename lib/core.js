'use strict';
// Funzioni pure e verificabili: formati di cartelle, date, distanze, duplicati.

const SUPPORTED_EXTENSIONS = new Set([
  '.jpg', '.jpeg', '.png', '.heic', '.heif', '.tif', '.tiff',
  '.arw', '.cr2', '.cr3', '.nef', '.nrw', '.orf', '.rw2', '.dng',
  '.pef', '.sr2', '.raf', '.mrw', '.x3f', '.bmp', '.webp', '.gif'
]);

// Nomi dei paesi più comuni in italiano (codice ISO -> nome). Per gli altri si usa il codice.
const COUNTRY_IT = {
  IT: 'Italia', CH: 'Svizzera', AT: 'Austria', FR: 'Francia', ES: 'Spagna',
  PT: 'Portogallo', DE: 'Germania', NL: 'Paesi Bassi', BE: 'Belgio', GB: 'Regno Unito',
  IE: 'Irlanda', US: 'Stati Uniti', CA: 'Canada', MX: 'Messico', BR: 'Brasile',
  AR: 'Argentina', CL: 'Cile', PE: 'Perù', CO: 'Colombia', JP: 'Giappone',
  CN: 'Cina', TW: 'Taiwan', KR: 'Corea del Sud', IN: 'India', TH: 'Thailandia',
  VN: 'Vietnam', ID: 'Indonesia', AU: 'Australia', NZ: 'Nuova Zelanda',
  ZA: 'Sudafrica', EG: 'Egitto', MA: 'Marocco', TN: 'Tunisia', TR: 'Turchia',
  GR: 'Grecia', HR: 'Croazia', SI: 'Slovenia', MC: 'Monaco', SM: 'San Marino',
  VA: 'Vaticano', AD: 'Andorra', MT: 'Malta', CY: 'Cipro', PL: 'Polonia',
  CZ: 'Repubblica Ceca', SK: 'Slovacchia', HU: 'Ungheria', RO: 'Romania',
  BG: 'Bulgaria', RS: 'Serbia', BA: 'Bosnia-Erzegovina', ME: 'Montenegro',
  AL: 'Albania', MK: 'Macedonia del Nord', MD: 'Moldova', UA: 'Ucraina',
  RU: 'Russia', SE: 'Svezia', NO: 'Norvegia', DK: 'Danimarca', FI: 'Finlandia',
  IS: 'Islanda', FI2: 'Finlandia', EE: 'Estonia', LV: 'Lettonia', LT: 'Lituania',
  LU: 'Lussemburgo', LI: 'Liechtenstein', AE: 'Emirati Arabi', QA: 'Qatar',
  SA: 'Arabia Saudita', IL: 'Israele', JO: 'Giordania', LB: 'Libano',
  KE: 'Kenya', TZ: 'Tanzania', ET: 'Etiopia', NG: 'Nigeria', SN: 'Senegal',
  CU: 'Cuba', DO: 'Repubblica Dominicana', JM: 'Giamaica', CR: 'Costa Rica',
  PA: 'Panama', UY: 'Uruguay', PY: 'Paraguay', BO: 'Bolivia', EC: 'Ecuador'
};

function countryNameIt(code) {
  if (!code) return '';
  const c = String(code).toUpperCase();
  return COUNTRY_IT[c] || c;
}

/** Rimuove i caratteri non validi in un nome di cartella Windows. */
function sanitizeSegment(value) {
  let s = String(value == null ? '' : value).trim();
  // Caratteri proibiti da Windows
  s = s.replace(/[\\/:*?"<>|]/g, ' ');
  // Controlli e spazi multipli
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ');
  s = s.replace(/\s+/g, ' ').trim();
  // Punti finali/spazi non ammessi
  s = s.replace(/\.+$/g, '').trim();
  if (!s) return '';
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s = s + ' cartella';
  return s;
}

function pad2(n) { return String(n).padStart(2, '0'); }

/** Da una Date restituisce "AAAA-MM-GG" (ora locale). */
function dayString(date) {
  const d = date instanceof Date ? date : new Date(date);
  if (isNaN(d.getTime())) return null;
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function yearOf(day) {
  return day && /^\d{4}/.test(day) ? day.slice(0, 4) : null;
}

/**
 * Cartella relativa (con "/" come separatore, convertita dal chiamante):
 *   AAAA/AAAA-MM-GG - Luogo - NomeEvento
 *   AAAA/AAAA-MM-GG - Luogo            (se evento assente)
 */
function buildRelativeFolder(item, eventName) {
  const day = item.day || dayString(item.date) || 'Senza data';
  const year = item.year || yearOf(day) || 'Senza anno';
  const place = sanitizeSegment(item.place || 'Luogo da assegnare');
  const ev = sanitizeSegment(eventName || item.eventName || '');
  const leaf = ev ? `${day} - ${place} - ${ev}` : `${day} - ${place}`;
  return `${year}/${leaf}`;
}

/** Distanza in km tra due punti GPS ( formula dell'emisenoverso ). */
function haversineKm(lat1, lon1, lat2, lon2) {
  const R = 6371;
  const toRad = (x) => (x * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Nome file finale senza collisioni: "foto.jpg" -> "foto (2).jpg" */
function uniqueName(fileName, existingNamesLower) {
  const set = existingNamesLower instanceof Set ? existingNamesLower : new Set(existingNamesLower || []);
  if (!set.has(fileName.toLowerCase())) return fileName;
  const dot = fileName.lastIndexOf('.');
  const base = dot > 0 ? fileName.slice(0, dot) : fileName;
  const ext = dot > 0 ? fileName.slice(dot) : '';
  for (let i = 2; i < 100000; i++) {
    const candidate = `${base} (${i})${ext}`;
    if (!set.has(candidate.toLowerCase())) return candidate;
  }
  return `${base} (copia)${ext}`;
}

/**
 * Analizza un percorso di una libreria già organizzata:
 *   .../2024/2024-08-10 - Roma, Italia - Vacanza/foto.jpg
 * Restituisce { year, day, place, eventName } oppure null.
 */
function parseOrganizedPath(relPath) {
  const parts = String(relPath).split(/[\\/]+/).filter(Boolean);
  if (parts.length < 3) return null;
  // La cartella giorno è il penultimo segmento, l'anno quello prima.
  const leaf = parts[parts.length - 2];
  const yearSeg = parts[parts.length - 3];
  const m = leaf.match(/^(\d{4}-\d{2}-\d{2})\s*-\s*(.+)$/);
  if (!m) return null;
  const day = m[1];
  const rest = m[2];
  // Luogo è la prima parte; l'eventuale evento è dopo l'ultimo " - "
  const idx = rest.lastIndexOf(' - ');
  let place = rest;
  let eventName = '';
  if (idx > 0) {
    place = rest.slice(0, idx);
    eventName = rest.slice(idx + 3);
  }
  return {
    year: /^\d{4}$/.test(yearSeg) ? yearSeg : yearOf(day),
    day,
    place: place.trim(),
    eventName: eventName.trim()
  };
}

/** Raggruppa gli elementi per cartella di destinazione. */
function groupByDestination(items, eventFor) {
  const groups = new Map();
  for (const item of items) {
    const ev = typeof eventFor === 'function' ? eventFor(item) : (eventFor || item.eventName || '');
    const folder = buildRelativeFolder(item, ev);
    if (!groups.has(folder)) groups.set(folder, []);
    groups.get(folder).push(item);
  }
  return groups;
}

/** Indica gli indici duplicati entro un insieme (stesso hash). */
function duplicateIndexesByHash(items) {
  const seen = new Map();
  const dup = new Set();
  items.forEach((item, i) => {
    if (!item || !item.hash) return;
    if (seen.has(item.hash)) { dup.add(i); dup.add(seen.get(item.hash)); }
    else seen.set(item.hash, i);
  });
  return dup;
}

module.exports = {
  SUPPORTED_EXTENSIONS,
  COUNTRY_IT,
  countryNameIt,
  sanitizeSegment,
  dayString,
  yearOf,
  buildRelativeFolder,
  haversineKm,
  uniqueName,
  parseOrganizedPath,
  groupByDestination,
  duplicateIndexesByHash
};
