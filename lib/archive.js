'use strict';
// Logica pura di "Riorganizza archivio": orari corretti per dispositivo,
// inferenza del luogo dalle foto con GPS vicine nel tempo e dal nome delle
// cartelle, stima dello scarto dell'orologio della macchina fotografica,
// e costruzione delle cartelle di destinazione. Niente viene mai scritto
// sugli originali: qui si calcolano solo piani e proposte.
const core = require('./core');

function deviceKeyFrom(make, model, fileName) {
  const m = String(make || '').trim();
  const mo = String(model || '').trim();
  if (m || mo) {
    return `${m} ${mo}`.trim().toLowerCase().replace(/\s+/g, ' ');
  }
  // ripiego: prefisso del nome file (DSC_, IMG_, PXL_...)
  const base = String(fileName || '').replace(/\.[^.]*$/, '');
  const prefix = base.replace(/[\d_-]+$/g, '').replace(/[^a-zA-Z]/g, '').toLowerCase();
  return prefix ? `sconosciuto-${prefix}` : 'sconosciuto';
}

function deviceLabelFrom(make, model, deviceKey) {
  const m = String(make || '').trim();
  const mo = String(model || '').trim();
  if (m || mo) return `${m} ${mo}`.trim();
  if (deviceKey && deviceKey.startsWith('sconosciuto-')) return 'Dispositivo non dichiarato (EXIF)';
  return 'Dispositivo non dichiarato (EXIF)';
}

function correctedMsOf(item, offsets) {
  if (item.correctedMs != null && !(offsets && item.deviceKey && offsets[item.deviceKey])) return item.correctedMs;
  const raw = item.rawMs != null ? item.rawMs : Date.parse(item.rawDateISO || item.dateISO || '');
  if (isNaN(raw)) return null;
  const offMin = (offsets && item.deviceKey && offsets[item.deviceKey]) || 0;
  return raw + offMin * 60000;
}

function localDateParts(ms) {
  const d = new Date(ms);
  if (isNaN(d.getTime())) return null;
  return { day: core.dayString(d), year: String(d.getFullYear()), time: `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}` };
}
function pad(n) { return String(n).padStart(2, '0'); }

function yearOfMs(ms) {
  const p = localDateParts(ms);
  return p ? p.year : 'Senza anno';
}

/** Nome copiato con prefisso data/ora (solo se l'utente lo sceglie). */
function prefixedFileName(item, offsets) {
  const ms = correctedMsOf(item, offsets);
  const p = ms != null ? localDateParts(ms) : null;
  if (!p) return item.fileName;
  return `${p.day}_${p.time.replace(/:/g, '')}_${item.fileName}`;
}

// ---------------- orari GPS di riferimento ----------------
function buildGpsIndex(items, offsets) {
  const out = [];
  for (const it of items) {
    if (!it.gps || !it.placeGps) continue;
    const ms = correctedMsOf(it, offsets);
    if (ms == null) continue;
    out.push({
      ms, srcPath: it.srcPath, fileName: it.fileName,
      city: it.placeGps.city, country: it.placeGps.country || '', label: it.placeGps.label
    });
  }
  out.sort((a, b) => a.ms - b.ms);
  return out;
}

/** Indice del primo elemento >= ms in un array ordinato per ms. */
function lowerBound(sorted, ms) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].ms < ms) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function neighborsAt(sorted, ms) {
  const idx = lowerBound(sorted, ms);
  return {
    prev: idx > 0 ? sorted[idx - 1] : null,
    next: idx < sorted.length ? sorted[idx] : null
  };
}

/** Foto GPS entro ±windowMs dal tempo dato (le più vicine prima). */
function gpsWithin(sorted, ms, windowMs, limit = 6) {
  const out = [];
  const idx = lowerBound(sorted, ms);
  let i = idx;
  while (i < sorted.length && sorted[i].ms - ms <= windowMs && out.length < limit) out.push(sorted[i++]);
  i = idx - 1;
  while (i >= 0 && ms - sorted[i].ms <= windowMs && out.length < limit) out.push(sorted[i--]);
  return out.sort((a, b) => Math.abs(a.ms - ms) - Math.abs(b.ms - ms));
}

function fmtGap(ms) {
  const min = Math.round(Math.abs(ms) / 60000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h < 24) return m ? `${h} h ${m} min` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} giorni`;
}

/**
 * Suggerimento di luogo per una foto senza GPS, da quelle con GPS vicine
 * nel tempo. Restituisce { place, confidence, reasons } (place può essere null).
 */
function temporalSuggestion(item, gpsSorted, offsets) {
  const ms = correctedMsOf(item, offsets);
  const reasons = [];
  if (ms == null || !gpsSorted.length) return { place: null, confidence: 0, reasons, prev: null, next: null };
  const { prev, next } = neighborsAt(gpsSorted, ms);
  let place = null;
  let confidence = 0;

  const samePlace = prev && next && prev.label === next.label;
  if (samePlace) {
    const gP = ms - prev.ms;
    const gN = next.ms - ms;
    place = { city: next.city, country: next.country, label: next.label };
    if (Math.max(gP, gN) <= 180 * 60000) {
      confidence = 90;
      reasons.push(`In mezzo a due foto con GPS a ${next.label} (${prev.fileName} prima, ${next.fileName} dopo)`);
    } else if (Math.max(gP, gN) <= 12 * 3600000) {
      confidence = 75;
      reasons.push(`Fra foto con GPS a ${next.label} scattate ${fmtGap(gP)} prima e ${fmtGap(gN)} dopo`);
    } else if (Math.max(gP, gN) <= 24 * 3600000) {
      confidence = 62;
      reasons.push(`Stesso giorno di foto con GPS a ${next.label}, ma con un intervallo di ${fmtGap(Math.max(gP, gN))}`);
    } else {
      confidence = 45;
      reasons.push(`Foto con GPS più vicine (${prev.label}) sono lontane nel tempo (${fmtGap(Math.max(gP, gN))})`);
    }
  } else if (prev || next) {
    const nearest = !next || (prev && (ms - prev.ms) <= (next.ms - ms)) ? prev : next;
    const gap = Math.abs(nearest.ms - ms);
    const when = nearest.ms <= ms ? 'prima' : 'dopo';
    place = { city: nearest.city, country: nearest.country, label: nearest.label };
    if (gap <= 30 * 60000) {
      confidence = 75;
      reasons.push(`A ${fmtGap(gap)} da una foto con GPS a ${nearest.label} (${nearest.fileName}, ${when})`);
    } else if (gap <= 120 * 60000) {
      confidence = 65;
      reasons.push(`La foto con GPS più vicina è a ${nearest.label}, scattata ${fmtGap(gap)} ${when} (${nearest.fileName})`);
    } else if (gap <= 360 * 60000) {
      confidence = 55;
      reasons.push(`Foto con GPS più vicina a ${fmtGap(gap)} (${nearest.label}), ma potrebbe essere un altro momento del viaggio`);
    } else {
      confidence = 40;
      reasons.push(`Nessuna foto con GPS vicina nel tempo (la più vicina è a ${fmtGap(gap)}, ${nearest.label})`);
    }
    if (prev && next && prev.label !== next.label) {
      reasons.push(`Attorno ci sono foto GPS di ${prev.label} e di ${next.label}: giorno di spostamento`);
      confidence = Math.min(confidence, 58);
    }
  }
  return { place, confidence, reasons, prev, next };
}

// ---------------- scarto dell'orologio della macchina ----------------
function countWithinWindow(sortedTimes, times, offsetMs, windowMs) {
  let count = 0;
  for (const t of times) {
    const target = t + offsetMs;
    const idx = lowerBoundMs(sortedTimes, target);
    const before = idx > 0 ? sortedTimes[idx - 1] : null;
    const after = idx < sortedTimes.length ? sortedTimes[idx] : null;
    if ((before != null && Math.abs(target - before) <= windowMs) ||
        (after != null && Math.abs(target - after) <= windowMs)) count++;
  }
  return count;
}

/** Come sopra, ma anche la somma degli scarti (per scegliere il minuto esatto). */
function countAndError(sortedTimes, times, offsetMs, windowMs) {
  let count = 0;
  let error = 0;
  for (const t of times) {
    const target = t + offsetMs;
    const idx = lowerBoundMs(sortedTimes, target);
    let best = Infinity;
    if (idx > 0) best = Math.min(best, Math.abs(target - sortedTimes[idx - 1]));
    if (idx < sortedTimes.length) best = Math.min(best, Math.abs(target - sortedTimes[idx]));
    if (best <= windowMs) { count++; error += best; }
  }
  return { count, error };
}

function lowerBoundMs(sorted, ms) {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid] < ms) lo = mid + 1; else hi = mid;
  }
  return lo;
}

/**
 * Stima lo scarto tra l'orologio di un dispositivo senza GPS e le foto GPS:
 * cerca lo spostamento che fa coincidere più scatti (stesso momento ±2 min).
 * Restituisce { offsetMinutes, matches, matchesAtZero } oppure null se non
 * c'è un'evidenza sufficiente (non si tira a indovinare).
 */
function estimateClockOffset(cameraTimesMs, gpsTimesSortedMs) {
  if (!cameraTimesMs || cameraTimesMs.length < 2 || !gpsTimesSortedMs || !gpsTimesSortedMs.length) return null;
  const RANGE_MIN = 72 * 60;
  const STEP = 30;
  let bestCoarse = 0;
  let bestCoarseScore = -1;
  for (let off = -RANGE_MIN; off <= RANGE_MIN; off += STEP) {
    const score = countWithinWindow(gpsTimesSortedMs, cameraTimesMs, off * 60000, 10 * 60000);
    if (score > bestCoarseScore ||
        (score === bestCoarseScore && Math.abs(off) < Math.abs(bestCoarse))) {
      bestCoarseScore = score;
      bestCoarse = off;
    }
  }
  // affinamento al minuto attorno al migliore (±30 min, finestra stretta):
  // a parità di coincidenze vince lo scarto con somma degli errori minore
  let best = bestCoarse;
  let bestScore = -1;
  let bestError = Infinity;
  for (let off = bestCoarse - 30; off <= bestCoarse + 30; off++) {
    const { count, error } = countAndError(gpsTimesSortedMs, cameraTimesMs, off * 60000, 120000);
    if (count > bestScore || (count === bestScore && error < bestError) ||
        (count === bestScore && error === bestError && Math.abs(off) < Math.abs(best))) {
      bestScore = count;
      bestError = error;
      best = off;
    }
  }
  const atZero = countWithinWindow(gpsTimesSortedMs, cameraTimesMs, 0, 120000);
  if (best === 0) return null;
  if (bestScore < 3 && !(bestScore >= 2 && atZero === 0)) return null;
  if (bestScore <= atZero) return null;
  return { offsetMinutes: best, matches: bestScore, matchesAtZero: atZero };
}

// ---------------- suggerimento dal nome delle cartelle ----------------
/**
 * lookup(phrase) -> { city, country, label, population } | null
 * Cerca nelle cartelle (dalla più profonda) nomi di città.
 */
function findFolderHint(dirSegments, lookup) {
  if (!dirSegments || !dirSegments.length || typeof lookup !== 'function') return null;
  let best = null;
  for (let depth = dirSegments.length - 1; depth >= 0; depth--) {
    const segment = dirSegments[depth];
    const cleaned = String(segment)
      .replace(/\d{4,}.*$/, '')
      .replace(/[_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (cleaned.length < 3) continue;
    const tokens = cleaned.split(/[^a-zA-ZÀ-ÖØ-öø-ÿ'’.-]+/).filter((t) => t && !/^\d+$/.test(t));
    const phrases = new Set();
    if (tokens.length) phrases.add(tokens.join(' '));
    if (tokens.length > 1) phrases.add(tokens.join(''));
    for (let i = 0; i < tokens.length; i++) {
      for (let len = Math.min(3, tokens.length - i); len >= 1; len--) {
        phrases.add(tokens.slice(i, i + len).join(' '));
      }
    }
    for (const phrase of phrases) {
      if (phrase.replace(/ /g, '').length < 4) continue;
      const hit = lookup(phrase);
      if (!hit) continue;
      const wholeSegment = tokens.join(' ').toLowerCase() === phrase.toLowerCase() ||
        tokens.join('').toLowerCase() === phrase.replace(/ /g, '').toLowerCase();
      const minPop = wholeSegment ? 5000 : 20000;
      if ((hit.population || 0) < minPop) continue;
      const candidate = { ...hit, segment, depth };
      if (!best || candidate.depth > best.depth ||
          (candidate.depth === best.depth && (candidate.population || 0) > (best.population || 0))) {
        best = candidate;
      }
    }
    if (best) break; // la cartella più profonda con un luogo vince
  }
  return best;
}

// ---------------- destinazione sul disco ----------------
function cityKey(city) {
  return String(city || '').trim().toLowerCase();
}

function baseYearLabelDefault(base, year) {
  const b = core.sanitizeSegment(base || 'Archivio') || 'Archivio';
  return core.sanitizeSegment(`${b} ${year}`) || b;
}

/**
 * Piano completo delle cartelle per la copia riorganizzata.
 * items: con assignedPlace {city,label} oppure category 'dc', baseTop, anno via offsets.
 * options: { offsets, renames: { 'base|..': seg, 'place|..': seg, 'dc|..': seg } }
 * nodeOverride per item: { base, year, placeKey } (trascinamento in anteprima)
 */
function planDestinations(items, options = {}) {
  const offsets = options.offsets || {};
  const renames = options.renames || {};
  const enriched = items.map((item) => {
    const ms = correctedMsOf(item, offsets);
    const year = item.year || yearOfMs(ms);
    const base = item.baseTop || 'Archivio';
    let placeKey;
    if (item.nodeOverride && item.nodeOverride.placeKey) placeKey = String(item.nodeOverride.placeKey);
    else if (!item.assignedPlace) placeKey = '__dc__';
    else placeKey = cityKey(item.assignedPlace.city);
    return { item, ms, year, base, placeKey };
  });

  // luoghi presenti per gruppo (base|anno)
  const groups = new Map();
  const displayCityByGroup = new Map();
  for (const e of enriched) {
    const gk = `${e.base}|${e.year}`;
    if (!groups.has(gk)) groups.set(gk, new Set());
    if (e.placeKey !== '__dc__' && e.placeKey !== '__root__') groups.get(gk).add(e.placeKey);
    if (e.item.assignedPlace && e.item.assignedPlace.city) {
      const dk = `${gk}|${cityKey(e.item.assignedPlace.city)}`;
      if (!displayCityByGroup.has(dk)) displayCityByGroup.set(dk, e.item.assignedPlace.city);
    }
  }

  const assignments = new Map();
  const nodesMap = new Map();
  const sortedEnriched = [...enriched].sort((a, b) => (a.ms || 0) - (b.ms || 0) ||
    String(a.item.fileName).localeCompare(String(b.item.fileName)));

  for (const e of sortedEnriched) {
    const { item, year, base, placeKey } = e;
    const gk = `${base}|${year}`;
    const places = groups.get(gk) || new Set();
    const topSeg = core.sanitizeSegment(renames[`base|${gk}`] || '') || baseYearLabelDefault(base, year);

    let destRel = topSeg;
    let placeSeg = null;
    if (placeKey === '__dc__') {
      placeSeg = core.sanitizeSegment(renames[`dc|${gk}`] || '') || 'Da controllare';
      destRel = `${topSeg}/${placeSeg}`;
    } else if (placeKey === '__root__') {
      destRel = topSeg;
    } else if (places.size <= 1) {
      destRel = topSeg; // un solo luogo: niente sottocartelle
    } else {
      const display = displayCityByGroup.get(`${gk}|${placeKey}`) || placeKey;
      placeSeg = core.sanitizeSegment(renames[`place|${gk}|${placeKey}`] || '') ||
        core.sanitizeSegment(display) || display;
      destRel = `${topSeg}/${placeSeg}`;
    }

    const nodeKey = `${base}\u0001${year}\u0001${placeKey}`;
    assignments.set(item.srcPath, {
      destRel, nodeKey, topSeg, placeSeg, placeKey, base, year,
      isTop: destRel === topSeg
    });

    if (!nodesMap.has(destRel)) {
      nodesMap.set(destRel, {
        destRel, topSeg, placeSeg, base, year,
        placeKey: placeKey === '__root__' ? null : placeKey,
        isTop: destRel === topSeg,
        count: 0, totalSize: 0, examples: []
      });
    }
    const node = nodesMap.get(destRel);
    if (node.placeKey === null && placeKey !== '__root__') node.placeKey = placeKey;
    node.count++;
    node.totalSize += item.size || 0;
    if (node.examples.length < 3) node.examples.push(item.srcPath);
  }

  const nodes = [...nodesMap.values()].sort((a, b) =>
    a.topSeg.localeCompare(b.topSeg) || a.destRel.localeCompare(b.destRel));
  return { assignments, nodes };
}

// ---------------- galleria: lettura percorso ----------------
function parseGalleryRelPath(relPath) {
  const parts = String(relPath || '').split(/[\\/]+/).filter(Boolean);
  if (parts.length < 2) return { base: '', yearTop: null, placeSeg: null, category: 'root', organized: null };
  const organized = core.parseOrganizedPath(relPath);
  if (organized) {
    return {
      base: organized.eventName || '', yearTop: organized.year,
      placeSeg: organized.place, category: 'place', organized
    };
  }
  const dirs = parts.slice(0, -1);
  const m = String(dirs[0]).match(/^(.+?)\s+(\d{4})$/);
  const base = m ? m[1] : dirs[0];
  const yearTop = m ? m[2] : null;
  let placeSeg = dirs.length >= 2 ? dirs[1] : null;
  let category = 'place';
  if (placeSeg === 'Da controllare') { placeSeg = null; category = 'dc'; }
  if (!placeSeg) category = dirs.length >= 2 ? category : 'root';
  return { base, yearTop, placeSeg, category, organized: null };
}

function confidenceLabel(confidence) {
  const c = Number(confidence) || 0;
  if (c >= 85) return 'Alta';
  if (c >= 70) return 'Buona';
  if (c >= 50) return 'Media';
  return 'Bassa';
}

module.exports = {
  deviceKeyFrom,
  deviceLabelFrom,
  correctedMsOf,
  localDateParts,
  yearOfMs,
  prefixedFileName,
  buildGpsIndex,
  neighborsAt,
  gpsWithin,
  temporalSuggestion,
  estimateClockOffset,
  findFolderHint,
  planDestinations,
  parseGalleryRelPath,
  confidenceLabel,
  cityKey
};
