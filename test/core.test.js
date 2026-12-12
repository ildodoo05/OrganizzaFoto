'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const core = require('../lib/core');
const { GeoNamesDB } = require('../lib/geonames');
const { copyAndVerify, hashFile } = require('../lib/copy');

test('sanitizeSegment rimuove i caratteri proibiti da Windows', () => {
  assert.equal(core.sanitizeSegment('Roma: Italia? *test*'), 'Roma Italia test');
  assert.equal(core.sanitizeSegment('  Vacanza   al mare  '), 'Vacanza al mare');
  assert.equal(core.sanitizeSegment('CON'), 'CON cartella');
});

test('cartella di destinazione: Anno/AAAA-MM-GG - Luogo - Nome', () => {
  const folder = core.buildRelativeFolder(
    { day: '2024-08-10', place: 'Roma, Italia' }, 'Vacanza');
  assert.equal(folder, '2024/2024-08-10 - Roma, Italia - Vacanza');
  const noEvent = core.buildRelativeFolder({ day: '2024-08-10', place: 'Roma, Italia' }, '');
  assert.equal(noEvent, '2024/2024-08-10 - Roma, Italia');
});

test('parseOrganizedPath rilegge luogo ed evento dal percorso', () => {
  const p = core.parseOrganizedPath('2024\\2024-08-10 - Roma, Italia - Vacanza\\foto.jpg');
  assert.deepEqual(p, { year: '2024', day: '2024-08-10', place: 'Roma, Italia', eventName: 'Vacanza' });
  assert.equal(core.parseOrganizedPath('qualsiasi\\foto.jpg'), null);
});

test('uniqueName evita collisioni di nome', () => {
  const used = new Set(['foto.jpg']);
  assert.equal(core.uniqueName('foto.jpg', used), 'foto (2).jpg');
  assert.equal(core.uniqueName('altra.jpg', used), 'altra.jpg');
});

test('distanza GPS: Roma-Firenze in linea d\'aria circa 231 km', () => {
  const d = core.haversineKm(41.9028, 12.4964, 43.7696, 11.2558);
  assert.ok(d > 220 && d < 245, `distanza inattesa: ${d}`);
});

test('GeoNames offline: città più vicina e ricerca per nome', () => {
  const db = new GeoNamesDB([
    { name: 'Roma', lat: 41.9028, lon: 12.4964, cc: 'IT', p: 2870000 },
    { name: 'Firenze', lat: 43.7696, lon: 11.2558, cc: 'IT', p: 360000 },
    { name: 'Napoli', lat: 40.8518, lon: 14.2681, cc: 'IT', p: 940000 }
  ]);
  const near = db.nearest(41.91, 12.50, 100);
  assert.equal(near.name, 'Roma');
  assert.equal(db.placeLabel(near), 'Roma, Italia');
  assert.equal(db.nearest(0, 0, 100), null);
  assert.equal(db.searchByName('Firenze').name, 'Firenze');
});

test('GeoNames: caricamento dal file compatto .gz reale', () => {
  const file = path.join(__dirname, '..', 'resources', 'geonames.json.gz');
  assert.ok(fs.existsSync(file), 'resources/geonames.json.gz mancante');
  const db = new GeoNamesDB(GeoNamesDB.loadFromGz(file).cities);
  assert.ok(db.cities.length > 100000, `città attese >100000, trovate ${db.cities.length}`);
  const roma = db.nearest(41.9028, 12.4964, 100);
  assert.ok(roma, 'Roma non trovata');
  assert.equal(db.placeLabel(roma), 'Roma, Italia');
  const venice = db.nearest(45.4408, 12.3155, 100);
  assert.ok(/Venezia|Venice/i.test(db.placeLabel(venice)), db.placeLabel(venice));
  const nyc = db.mainCity(40.7128, -74.006, 75);
  assert.equal(db.placeLabel(nyc), 'New York, Stati Uniti');
});

test('copia verificata: contenuto e date identici, originale intatto', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'of-test-'));
  const src = path.join(dir, 'originale.jpg');
  fs.writeFileSync(src, Buffer.alloc(200000, 7)); // 200 KB di prova
  const when = new Date('2024-08-10T15:30:00');
  fs.utimesSync(src, when, when);
  const before = await hashFile(src);
  const mtimeBefore = fs.statSync(src).mtime.getTime();

  const dest = path.join(dir, '2024', '2024-08-10 - Roma, Italia', 'copia.jpg');
  const res = await copyAndVerify(src, dest, {});

  assert.equal(res.hash, before);
  assert.equal(await hashFile(dest), before);
  assert.equal(Math.abs(fs.statSync(dest).mtime.getTime() - mtimeBefore), 0);
  // originale non modificato
  assert.equal(fs.statSync(src).mtime.getTime(), mtimeBefore);
  assert.equal(await hashFile(src), before);
  fs.rmSync(dir, { recursive: true, force: true });
});

test('EXIF: data e GPS vengono letti da un JPEG di prova (Roma, 2024-08-10)', async () => {
  const piexif = require('piexifjs');
  // JPEG 1x1 valido
  const jpegB64 = '/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////2wBDAf//////////////////////////////////////////////////////////////////////////////////////wAARCAAQABADAREAAhEBAxEB/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAwDAQACEQMRAD8AvwH/2Q==';
  const zeroth = {};
  const exif = { [piexif.ExifIFD.DateTimeOriginal]: '2024:08:10 15:30:00' };
  const gps = {
    [piexif.GPSIFD.GPSLatitudeRef]: 'N',
    [piexif.GPSIFD.GPSLatitude]: [[41, 1], [54, 1], [1008, 100]],
    [piexif.GPSIFD.GPSLongitudeRef]: 'E',
    [piexif.GPSIFD.GPSLongitude]: [[12, 1], [29, 1], [4704, 100]]
  };
  const exifBytes = piexif.dump({ '0th': zeroth, Exif: exif, GPS: gps });
  const jpegBinary = Buffer.from(jpegB64, 'base64').toString('binary');
  const withExif = piexif.insert(exifBytes, jpegBinary);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'of-exif-'));
  const file = path.join(dir, 'prova.jpg');
  fs.writeFileSync(file, Buffer.from(withExif, 'binary'));

  const { parseExifFile, extractGps } = require('../lib/exif');
  const parsed = await parseExifFile(file);
  assert.ok(parsed, 'EXIF non letto');
  const dt = parsed.DateTimeOriginal;
  assert.ok(dt, 'DateTimeOriginal mancante: ' + JSON.stringify(Object.keys(parsed)));
  const d = dt instanceof Date ? dt : new Date(dt);
  assert.equal(d.getFullYear(), 2024);
  assert.equal(d.getMonth(), 7); // agosto
  const coords = extractGps(parsed);
  assert.ok(coords, 'GPS non estratto');
  assert.ok(Math.abs(coords.lat - 41.9028) < 0.01, `latitudine inattesa: ${coords.lat}`);
  assert.ok(Math.abs(coords.lon - 12.4964) < 0.01, `longitudine inattesa: ${coords.lon}`);
  fs.rmSync(dir, { recursive: true, force: true });
});
