'use strict';
// Scarica il database GeoNames (cities1000: città con più di 1000 abitanti
// più le capitali) e lo riduce a un piccolo file resources/geonames.json.gz
// incluso nel programma, così il riconoscimento dei luoghi funziona offline.
// Dati: GeoNames (https://www.geonames.org), licenza CC BY 4.0.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const OUT = path.join(__dirname, '..', 'resources', 'geonames.json.gz');
const URL = 'https://download.geonames.org/export/dump/cities1000.zip';

async function main() {
  if (fs.existsSync(OUT) && fs.statSync(OUT).size > 100000) {
    console.log('geonames.json.gz già presente, lo uso:', OUT);
    return;
  }
  console.log('Scarico il database GeoNames da', URL, '...');
  const res = await fetch(URL);
  if (!res.ok) throw new Error(`Download non riuscito: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  console.log('Scaricati', (buf.length / 1024 / 1024).toFixed(1), 'MB');

  const AdmZip = require('adm-zip');
  const zip = new AdmZip(buf);
  const entry = zip.getEntries().find((e) => e.entryName.endsWith('.txt'));
  if (!entry) throw new Error('File .txt non trovato nello zip GeoNames');
  const text = entry.getData().toString('utf8');

  const cities = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line) continue;
    // Colonne GeoNames: id, nome, asciiname, altNames, lat, lon, classe, codice,
    // paese, cc2, admin1..4, popolazione, elevazione, dem, fuso, data
    const f = line.split('\t');
    if (f.length < 15) continue;
    const lat = parseFloat(f[4]);
    const lon = parseFloat(f[5]);
    const pop = parseInt(f[14], 10) || 0;
    if (isNaN(lat) || isNaN(lon)) continue;
    cities.push({ n: f[1], a: f[2], lat: Math.round(lat * 10000) / 10000, lon: Math.round(lon * 10000) / 10000, cc: f[8], p: pop });
  }
  // La più popolosa prima: in caso di nomi uguali vince la città più grande.
  cities.sort((x, y) => y.p - x.p);
  // Formato compatto: [nome, nomeAscii, lat, lon, paese, popolazione]
  const compact = cities.map((c) => [c.n, c.a, c.lat, c.lon, c.cc, c.p]);

  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  const gz = zlib.gzipSync(JSON.stringify(compact), { level: 9 });
  fs.writeFileSync(OUT, gz);
  console.log(`Salvate ${compact.length} città in ${OUT} (${(gz.length / 1024 / 1024).toFixed(2)} MB)`);
}

// Adatta il loader: il formato su disco è compatto, viene espanso qui per i test via GeoNamesDB.fromCompact.
module.exports = { main };
if (require.main === module) {
  main().catch((err) => { console.error(err); process.exit(1); });
}
