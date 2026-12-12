'use strict';
// Piccole utilità per i resoconti della Galleria: elenco CSV dei file
// e raggruppamento dei duplicati esatti (stessa impronta).

function csvEscape(value) {
  const s = String(value == null ? '' : value);
  return /[",\n\r;]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** Costruisce il testo CSV (con intestazione) da righe di valori. */
function buildCsv(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  for (const row of rows || []) lines.push(row.map(csvEscape).join(','));
  return lines.join('\r\n') + '\r\n';
}

/** Raggruppa percorsi per impronta: restituisce solo i gruppi con più copie. */
function groupDuplicates(entries) {
  const byHash = new Map();
  for (const e of entries || []) {
    if (!e || !e.hash) continue;
    if (!byHash.has(e.hash)) byHash.set(e.hash, { hash: e.hash, size: e.size || 0, paths: [] });
    byHash.get(e.hash).paths.push(e.path);
  }
  return [...byHash.values()]
    .filter((g) => g.paths.length > 1)
    .sort((a, b) => b.paths.length - a.paths.length);
}

module.exports = { csvEscape, buildCsv, groupDuplicates };
