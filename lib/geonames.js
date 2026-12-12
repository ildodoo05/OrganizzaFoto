'use strict';
// Database GeoNames offline: cerca la città più vicina a una coppia GPS
// e cerca una città per nome (per la mappa quando manca il GPS nella foto).
const fs = require('fs');
const zlib = require('zlib');
const { haversineKm, countryNameIt } = require('./core');

// GeoNames usa spesso l'esonimo inglese per le grandi città italiane.
const IT_NAME_OVERRIDES = {
  Rome: 'Roma', Venice: 'Venezia', Florence: 'Firenze', Naples: 'Napoli',
  Milan: 'Milano', Turin: 'Torino', Genoa: 'Genova', Padua: 'Padova',
  Trieste: 'Trieste', Bari: 'Bari', Catania: 'Catania', Palermo: 'Palermo',
  Bologna: 'Bologna', Modena: 'Modena', Parma: 'Parma', Livorno: 'Livorno',
  Cagliari: 'Cagliari', Foggia: 'Foggia', Salerno: 'Salerno', Ferrara: 'Ferrara',
  Monza: 'Monza', Latina: 'Latina', Novara: 'Novara', Vicenza: 'Vicenza',
  Terni: 'Terni', Trento: 'Trento', Bolzano: 'Bolzano', Udine: 'Udine',
  Ancona: 'Ancona', Pescara: 'Pescara', Matera: 'Matera', Siena: 'Siena',
  Pisa: 'Pisa', Lucca: 'Lucca', Ravenna: 'Ravenna', Rimini: 'Rimini',
  Perugia: 'Perugia', Macerata: 'Macerata', Chieti: 'Chieti', "L'Aquila": "L'Aquila",
  Campobasso: 'Campobasso', Potenza: 'Potenza', Cosenza: 'Cosenza',
  Catanzaro: 'Catanzaro', 'Reggio Calabria': 'Reggio Calabria', Messina: 'Messina',
  Trapani: 'Trapani', Agrigento: 'Agrigento', Caltanissetta: 'Caltanissetta',
  Enna: 'Enna', Ragusa: 'Ragusa', Syracuse: 'Siracusa', Oristano: 'Oristano',
  Nuoro: 'Nuoro', Sassari: 'Sassari', Olbia: 'Olbia', Brindisi: 'Brindisi',
  Lecce: 'Lecce', Taranto: 'Taranto', Andria: 'Andria', Barletta: 'Barletta',
  Viterbo: 'Viterbo', Rieti: 'Rieti', Frosinone: 'Frosinone', Caserta: 'Caserta',
  Benevento: 'Benevento', Avellino: 'Avellino', Aosta: 'Aosta'
};

class GeoNamesDB {
  constructor(cities) {
    this.cities = cities || [];
    this.grid = new Map();
    for (let i = 0; i < this.cities.length; i++) {
      const c = this.cities[i];
      const key = `${Math.floor(c.lat)},${Math.floor(c.lon)}`;
      if (!this.grid.has(key)) this.grid.set(key, []);
      this.grid.get(key).push(i);
    }
    // indice per nome normalizzato (prima occorrenza = la più popolosa, lista ordinata)
    this.byName = new Map();
    const addAlias = (alias, city) => {
      const k = normalizeName(alias);
      if (k && !this.byName.has(k)) this.byName.set(k, city);
    };
    for (const c of this.cities) {
      addAlias(c.name, c);
      if (c.alt) addAlias(c.alt, c);
      // alias italiano per le grandi città (es. "Venezia" -> Venice)
      if (c.cc === 'IT') {
        const it = IT_NAME_OVERRIDES[c.name] || IT_NAME_OVERRIDES[c.alt];
        if (it) addAlias(it, c);
      }
    }
    // indice senza spazi ("newyork" -> New York), per i nomi delle cartelle
    this.bySquashed = new Map();
    const addSquashed = (alias, city) => {
      const k = normalizeName(alias).replace(/ /g, '');
      if (k && !this.bySquashed.has(k)) this.bySquashed.set(k, city);
    };
    for (const c of this.cities) {
      addSquashed(c.name, c);
      if (c.alt) addSquashed(c.alt, c);
      if (c.cc === 'IT') {
        const it = IT_NAME_OVERRIDES[c.name] || IT_NAME_OVERRIDES[c.alt];
        if (it) addSquashed(it, c);
      }
    }
  }

  static loadFromGz(filePath) {
    const raw = fs.readFileSync(filePath);
    const json = zlib.gunzipSync(raw).toString('utf8');
    const data = JSON.parse(json);
    const rows = Array.isArray(data) ? data : data.cities;
    // Formato compatto: [nome, nomeAscii, lat, lon, paese, popolazione]
    const cities = rows.map((r) => {
      if (Array.isArray(r)) {
        return { name: r[0], alt: r[1], lat: r[2], lon: r[3], cc: r[4], p: r[5] || 0 };
      }
      return { name: r.name || r.n, alt: r.alt || r.a, lat: r.lat, lon: r.lon, cc: r.cc, p: r.p || 0 };
    });
    return new GeoNamesDB(cities);
  }

  /**
   * Luogo più plausibile entro maxKm. Non vince sempre il centro più vicino
   * (spesso una frazione di poche centinaia di abitanti a 400 m), ma la
   * combinazione di distanza e grandezza: una grande città "attira" il
   * risultato entro una decina di km, un paese resta preferito se è vicino.
   * Restituisce {...city, distanceKm} o null.
   */
  candidatesWithin(lat, lon, maxKm = 100) {
    if (typeof lat !== 'number' || typeof lon !== 'number' || isNaN(lat) || isNaN(lon)) return [];
    const candidates = [];
    const collect = (radius) => {
      const latCell = Math.floor(lat);
      const lonCell = Math.floor(lon);
      for (let a = latCell - radius; a <= latCell + radius; a++) {
        for (let b = lonCell - radius; b <= lonCell + radius; b++) {
          const arr = this.grid.get(`${a},${b}`);
          if (!arr) continue;
          for (const idx of arr) {
            const c = this.cities[idx];
            const d = haversineKm(lat, lon, c.lat, c.lon);
            if (d <= maxKm) candidates.push({ city: c, distanceKm: d });
          }
        }
      }
    };
    collect(1);
    if (!candidates.length) collect(3);
    return candidates;
  }

  nearest(lat, lon, maxKm = 100) {
    const candidates = this.candidatesWithin(lat, lon, maxKm);
    if (!candidates.length) return null;
    let best = null;
    let bestScore = Infinity;
    for (const cand of candidates) {
      const pop = cand.city.p || 0;
      const bonus = pop > 2000 ? Math.min(15, (Math.log10(pop) - 3.3) * 7) : 0;
      const score = cand.distanceKm - bonus;
      if (score < bestScore) { bestScore = score; best = cand; }
    }
    return { ...best.city, distanceKm: Math.round(best.distanceKm * 10) / 10 };
  }

  /**
   * Città principale dell'area (per raggruppare l'archivio): non il piccolo
   * comune/quartiere più vicino, ma la città di riferimento. Una grande
   * città "attira" entro ~25 km, un paese resta tale se è vicino al suo sito.
   */
  mainCity(lat, lon, maxKm = 75) {
    const candidates = this.candidatesWithin(lat, lon, maxKm);
    if (!candidates.length) return null;
    const bonusFor = (pop) => {
      if (pop >= 1000000) return 25;
      if (pop >= 500000) return 20;
      if (pop >= 100000) return 14;
      if (pop >= 50000) return 10;
      if (pop >= 20000) return 6;
      if (pop >= 5000) return 3;
      return 0;
    };
    let best = null;
    let bestScore = Infinity;
    for (const cand of candidates) {
      const score = cand.distanceKm - bonusFor(cand.city.p || 0);
      if (score < bestScore) { bestScore = score; best = cand; }
    }
    return { ...best.city, distanceKm: Math.round(best.distanceKm * 10) / 10 };
  }

  /** Nome da mostrare per una città (in italiano per le città italiane). */
  displayName(city) {
    if (!city) return '';
    if (city.name === 'New York City' || city.alt === 'New York City') return 'New York';
    if (city.cc === 'IT') {
      const it = IT_NAME_OVERRIDES[city.name] || IT_NAME_OVERRIDES[city.alt];
      if (it) return it;
    }
    return city.name;
  }

  /** "Roma, Italia" dalla città trovata. */
  placeLabel(city) {
    if (!city) return null;
    const name = this.displayName(city);
    const country = countryNameIt(city.cc);
    return country && country !== city.cc ? `${name}, ${country}` : name;
  }

  /** Cerca una città per nome (es. "Roma" o "Roma, Italia"). */
  searchByName(text) {
    if (!text) return null;
    const plain = String(text).split(',')[0].trim();
    const direct = this.byName.get(normalizeName(plain));
    if (direct) return direct;
    // prova anche senza aggettivi/parentesi
    const cleaned = plain.replace(/\(.*?\)/g, '').trim();
    return this.byName.get(normalizeName(cleaned)) || null;
  }

  /** Come searchByName, ma tollera "NewYork"/"new york" e simili. */
  searchByNameLoose(text) {
    const direct = this.searchByName(text);
    if (direct) return direct;
    if (!text) return null;
    const plain = String(text).split(',')[0].replace(/\d+\s*$/, '').trim();
    const retry = this.searchByName(plain);
    if (retry) return retry;
    const squashed = normalizeName(plain).replace(/ /g, '');
    return this.bySquashed.get(squashed) || null;
  }
}

function normalizeName(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

module.exports = { GeoNamesDB, normalizeName };
