'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const { GeoNamesDB } = require('../lib/geonames');
const archive = require('../lib/archive');
const perceptual = require('../lib/perceptual');

function localMs(y, mo, d, h = 10, mi = 0, s = 0) {
  return new Date(y, mo, d, h, mi, s).getTime();
}
function iso(ms) { return new Date(ms).toISOString(); }

test('città principale: una frazione di Roma viene raggruppata come Roma', () => {
  const db = new GeoNamesDB([
    { name: 'Rome', alt: 'Rome', lat: 41.8919, lon: 12.5113, cc: 'IT', p: 2318895 },
    { name: 'Trevi', alt: 'Trevi', lat: 41.9046, lon: 12.4918, cc: 'IT', p: 2063 },
    { name: 'Piccolo', alt: 'Piccolo', lat: 42.8, lon: 12.8, cc: 'IT', p: 3000 }
  ]);
  const rome = db.mainCity(41.9028, 12.4964, 75);
  assert.equal(db.placeLabel(rome), 'Roma, Italia');
  // lontano dalle grandi città resta il paese vicino
  const small = db.mainCity(42.8, 12.8, 75);
  assert.equal(small.name, 'Piccolo');
});

test('ricerca libera dai nomi cartella: "NewYork2026" trova New York', () => {
  const db = new GeoNamesDB([
    { name: 'New York', alt: 'New York City', lat: 40.7128, lon: -74.006, cc: 'US', p: 8800000 },
    { name: 'Boston', alt: 'Boston', lat: 42.3601, lon: -71.0589, cc: 'US', p: 675000 }
  ]);
  assert.equal(db.searchByNameLoose('NewYork2026').name, 'New York');
  assert.equal(db.searchByNameLoose('new york').name, 'New York');
  assert.equal(db.searchByNameLoose('Venezia'), null);

  const hint = archive.findFolderHint(['New York 2026', 'Giornata 1'], (phrase) => {
    const c = db.searchByNameLoose(phrase);
    return c ? { city: db.displayName(c), country: 'Stati Uniti', label: db.placeLabel(c), population: c.p } : null;
  });
  assert.ok(hint, 'suggerimento cartella mancante');
  assert.equal(hint.city, 'New York');
});

function gpsItem(fileName, ms, city, label) {
  return {
    srcPath: '/x/' + fileName, fileName, rawMs: ms, rawDateISO: iso(ms),
    deviceKey: 'apple iphone 15', gps: { lat: 0, lon: 0 },
    placeGps: { city, country: 'Stati Uniti', label }
  };
}

test('inferenza temporale: foto in mezzo a due GPS di Boston', () => {
  const ny = gpsItem('ny.jpg', localMs(2026, 5, 1, 10), 'New York', 'New York, Stati Uniti');
  const b1 = gpsItem('b1.jpg', localMs(2026, 5, 3, 15), 'Boston', 'Boston, Stati Uniti');
  const b2 = gpsItem('b2.jpg', localMs(2026, 5, 3, 17), 'Boston', 'Boston, Stati Uniti');
  const sorted = archive.buildGpsIndex([ny, b1, b2], {});
  const item = {
    srcPath: '/x/cam.jpg', fileName: 'cam.jpg', deviceKey: 'canon eos',
    rawMs: localMs(2026, 5, 3, 16), rawDateISO: iso(localMs(2026, 5, 3, 16))
  };
  const s = archive.temporalSuggestion(item, sorted, {});
  assert.equal(s.place.city, 'Boston');
  assert.ok(s.confidence >= 85, `confidenza ${s.confidence}`);
  assert.ok(s.reasons.some((r) => r.includes('GPS')));
});

test('inferenza temporale: foto lontana da tutti i GPS resta incerta', () => {
  const b1 = gpsItem('b1.jpg', localMs(2026, 5, 3, 15), 'Boston', 'Boston, Stati Uniti');
  const sorted = archive.buildGpsIndex([b1], {});
  const item = {
    srcPath: '/x/cam.jpg', fileName: 'cam.jpg', deviceKey: 'canon eos',
    rawMs: localMs(2026, 5, 20, 16), rawDateISO: iso(localMs(2026, 5, 20, 16))
  };
  const s = archive.temporalSuggestion(item, sorted, {});
  assert.ok(s.confidence < 70, `confidenza attesa <70, ottenuta ${s.confidence} (deve andare in Da controllare)`);
});

test('scarto orologio: riconosce +127 minuti confrontando gli scatti', () => {
  const base = localMs(2026, 5, 1, 9);
  const gpsTimes = [];
  const camTimes = [];
  for (let i = 0; i < 6; i++) {
    const t = base + i * 3600 * 1000 + i * 7 * 60000;
    gpsTimes.push(t);
    camTimes.push(t + 127 * 60000); // orologio macchina avanti di 2h07
  }
  camTimes.push(base + 40 * 3600000); // foto a sé
  const est = archive.estimateClockOffset(camTimes, [...gpsTimes].sort((a, b) => a - b));
  assert.ok(est, 'scarto non rilevato');
  assert.equal(est.offsetMinutes, -127); // da sottrarre per correggere
  assert.ok(est.matches >= 6);
  assert.equal(est.matchesAtZero, 0);
});

test('piano cartelle: New York 2026 con sottocartelle New York e Boston', () => {
  const items = [
    { srcPath: '/s/ny1.jpg', fileName: 'ny1.jpg', size: 10, baseTop: 'New York', rawMs: localMs(2026, 5, 1, 10), rawDateISO: iso(localMs(2026, 5, 1, 10)), assignedPlace: { city: 'New York', label: 'New York, Stati Uniti' } },
    { srcPath: '/s/bo1.jpg', fileName: 'bo1.jpg', size: 10, baseTop: 'New York', rawMs: localMs(2026, 5, 3, 10), rawDateISO: iso(localMs(2026, 5, 3, 10)), assignedPlace: { city: 'Boston', label: 'Boston, Stati Uniti' } },
    { srcPath: '/s/dc1.jpg', fileName: 'dc1.jpg', size: 10, baseTop: 'New York', rawMs: localMs(2026, 5, 9, 10), rawDateISO: iso(localMs(2026, 5, 9, 10)), assignedPlace: null }
  ];
  const plan = archive.planDestinations(items, {});
  assert.equal(plan.assignments.get('/s/ny1.jpg').destRel, 'New York 2026/New York');
  assert.equal(plan.assignments.get('/s/bo1.jpg').destRel, 'New York 2026/Boston');
  assert.equal(plan.assignments.get('/s/dc1.jpg').destRel, 'New York 2026/Da controllare');
});

test('piano cartelle: un solo luogo niente sottocartelle', () => {
  const items = [
    { srcPath: '/s/a.jpg', fileName: 'a.jpg', size: 10, baseTop: 'Famiglia', rawMs: localMs(2024, 0, 1), rawDateISO: iso(localMs(2024, 0, 1)), assignedPlace: { city: 'Roma', label: 'Roma, Italia' } },
    { srcPath: '/s/b.jpg', fileName: 'b.jpg', size: 10, baseTop: 'Famiglia', rawMs: localMs(2024, 0, 2), rawDateISO: iso(localMs(2024, 0, 2)), assignedPlace: { city: 'Roma', label: 'Roma, Italia' } }
  ];
  const plan = archive.planDestinations(items, {});
  assert.equal(plan.assignments.get('/s/a.jpg').destRel, 'Famiglia 2024');
  assert.equal(plan.nodes.length, 1);
  assert.equal(plan.nodes[0].count, 2);
});

test('piano cartelle: rinomina e trascinamento', () => {
  const items = [
    { srcPath: '/s/a.jpg', fileName: 'a.jpg', size: 10, baseTop: 'Viaggio', rawMs: localMs(2026, 0, 1), rawDateISO: iso(localMs(2026, 0, 1)), assignedPlace: { city: 'Roma', label: 'Roma, Italia' } },
    { srcPath: '/s/b.jpg', fileName: 'b.jpg', size: 10, baseTop: 'Viaggio', rawMs: localMs(2026, 0, 2), rawDateISO: iso(localMs(2026, 0, 2)), assignedPlace: { city: 'Roma', label: 'Roma, Italia' } }
  ];
  items[1].nodeOverride = { base: 'Viaggio', year: '2026', placeKey: 'milano' };
  items[1].assignedPlace = { city: 'Milano', label: 'Milano, Italia' };
  const plan = archive.planDestinations(items, {
    renames: { 'base|Viaggio|2026': 'Il mio viaggio 2026' }
  });
  assert.equal(plan.assignments.get('/s/a.jpg').destRel, 'Il mio viaggio 2026/Roma');
  assert.equal(plan.assignments.get('/s/b.jpg').destRel, 'Il mio viaggio 2026/Milano');
});

test('prefisso data per ordinamento', () => {
  const ms = localMs(2026, 5, 3, 16, 5, 9);
  const name = archive.prefixedFileName(
    { fileName: 'IMG_0001.jpg', rawMs: ms, rawDateISO: iso(ms) }, {});
  assert.equal(name, '2026-06-03_160509_IMG_0001.jpg');
});

test('percorso galleria: struttura nuova e vecchia', () => {
  const a = archive.parseGalleryRelPath('New York 2026/Boston/foto.jpg');
  assert.equal(a.base, 'New York');
  assert.equal(a.yearTop, '2026');
  assert.equal(a.placeSeg, 'Boston');
  const b = archive.parseGalleryRelPath('2024/2024-08-10 - Roma, Italia - Vacanza/foto.jpg');
  assert.equal(b.placeSeg, 'Roma, Italia');
  const c = archive.parseGalleryRelPath('Famiglia 2024/foto.jpg');
  assert.equal(c.placeSeg, null);
  assert.equal(c.yearTop, '2024');
});

test('impronta visiva: immagini quasi uguali hanno distanza bassa', () => {
  const gray = Array.from({ length: 64 }, (_, i) => (i < 32 ? 200 : 20));
  const a = perceptual.aHashFromGray64(gray);
  const same = perceptual.aHashFromGray64([...gray]);
  const flipped = perceptual.aHashFromGray64(gray.map((v) => 255 - v));
  assert.equal(perceptual.hamming(a, same), 0);
  assert.ok(perceptual.hamming(a, flipped) > 40);
  assert.ok(perceptual.isVisuallySimilar(a, same));
});

test('CSV: intestazioni e virgolette corrette', () => {
  const { buildCsv } = require('../lib/report');
  const csv = buildCsv(['Nome', 'Luogo'], [['foto "bella".jpg', 'Roma, Italia'], ['semplice.jpg', 'Boston']]);
  assert.ok(csv.startsWith('Nome,Luogo\r\n'));
  assert.ok(csv.includes('"foto ""bella"".jpg","Roma, Italia"'));
  assert.ok(csv.includes('semplice.jpg,Boston'));
});

test('duplicati esatti: raggruppa solo chi ha più copie', () => {
  const { groupDuplicates } = require('../lib/report');
  const groups = groupDuplicates([
    { path: 'a.jpg', hash: 'aaa', size: 10 },
    { path: 'b.jpg', hash: 'aaa', size: 10 },
    { path: 'c.jpg', hash: 'ccc', size: 5 },
    { path: 'd.jpg', hash: null, size: 5 }
  ]);
  assert.equal(groups.length, 1);
  assert.deepEqual(groups[0].paths, ['a.jpg', 'b.jpg']);
});
