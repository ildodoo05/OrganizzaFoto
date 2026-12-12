'use strict';
// Impronta visiva locale (aHash 8x8) per riconoscere scatti molto simili
// (es. telefono e macchina che fotografano la stessa scena). Tutto avviene
// su questo PC: nessuna immagine viene inviata online.

/** Da 64 valori di luminosità (griglia 8x8) crea l'impronta: 1 se sopra la media. */
function aHashFromGray64(values) {
  if (!values || values.length !== 64) return null;
  const avg = values.reduce((a, b) => a + b, 0) / 64;
  return Array.from(values, (v) => (v >= avg ? 1 : 0));
}

/** Distanza di Hamming tra due impronte (0 = identiche, 64 = opposte). */
function hamming(a, b) {
  if (!a || !b || a.length !== b.length) return Infinity;
  let d = 0;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
  return d;
}

/** Quasi uguali: stessa scena/istantanea ripresa da due dispositivi. */
function isVisuallySimilar(a, b, maxDistance = 10) {
  return hamming(a, b) <= maxDistance;
}

module.exports = { aHashFromGray64, hamming, isVisuallySimilar };
