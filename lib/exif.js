'use strict';
// Lettura EXIF (data di scatto e GPS). Il file viene letto in un buffer e
// passato a exifr: così funziona anche con HEIC/TIFF/RAW e non dipende
// dal modo in cui la versione di Node apre i file a pezzi.
const fs = require('fs');

function toValidDate(value) {
  if (!value) return null;
  const d = value instanceof Date ? value : new Date(value);
  return isNaN(d.getTime()) ? null : d;
}

function dmsToDecimal(dms, ref) {
  if (!Array.isArray(dms) || dms.length < 3) return null;
  const v = Number(dms[0]) + Number(dms[1]) / 60 + Number(dms[2]) / 3600;
  if (isNaN(v)) return null;
  return (ref === 'S' || ref === 'W') ? -v : v;
}

/** Estrae {lat, lon} decimali da un oggetto EXIF di exifr, oppure null. */
function extractGps(exif) {
  if (!exif) return null;
  let lat = null;
  let lon = null;
  // exifr con gps:true fornisce anche latitude/longitude già decimali
  if (typeof exif.latitude === 'number') lat = exif.latitude;
  if (typeof exif.longitude === 'number') lon = exif.longitude;
  if (lat === null && typeof exif.GPSLatitude === 'number') lat = exif.GPSLatitude;
  if (lat === null && typeof exif.Latitude === 'number') lat = exif.Latitude;
  if (lon === null && typeof exif.GPSLongitude === 'number') lon = exif.GPSLongitude;
  if (lon === null && typeof exif.Longitude === 'number') lon = exif.Longitude;
  if ((lat === null || lon === null) && Array.isArray(exif.GPSLatitude)) {
    lat = dmsToDecimal(exif.GPSLatitude, exif.GPSLatitudeRef);
  }
  if ((lat === null || lon === null) && Array.isArray(exif.GPSLongitude)) {
    lon = dmsToDecimal(exif.GPSLongitude, exif.GPSLongitudeRef);
  }
  if (lat === null || lon === null || isNaN(lat) || isNaN(lon)) return null;
  if (lat === 0 && lon === 0) return null;
  return { lat, lon };
}

function withTimeout(promise, ms) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('timeout EXIF')), ms))
  ]);
}

async function parseExifFile(filePath) {
  try {
    const exifr = require('exifr');
    const buf = await fs.promises.readFile(filePath);
    const parsed = await withTimeout(
      exifr.parse(buf, { gps: true, tiff: true, exif: true, ifd0: true }),
      15000
    );
    return parsed || null;
  } catch (_) {
    return null;
  }
}

/**
 * Lettura veloce per archivi grandi: legge solo la testa del file
 * (gli EXIF sono quasi sempre all'inizio). Se dalla testa non esce
 * nulla di utile e il file non è enorme, riprova con il file intero
 * (serve per alcune HEIC, dove i metadati possono stare in fondo).
 */
async function parseExifHeadFile(filePath, headBytes = 8 * 1024 * 1024) {
  try {
    const stat = await fs.promises.stat(filePath);
    const exifr = require('exifr');
    const opts = { gps: true, tiff: true, exif: true, ifd0: true };
    let parsed = null;
    const handle = await fs.promises.open(filePath, 'r');
    try {
      const toRead = Math.min(stat.size, headBytes);
      const buf = Buffer.alloc(toRead);
      await handle.read(buf, 0, toRead, 0);
      parsed = await withTimeout(exifr.parse(buf, opts), 12000).catch(() => null);
    } finally {
      await handle.close().catch(() => {});
    }
    const useful = parsed && (parsed.DateTimeOriginal || parsed.CreateDate || parsed.latitude || parsed.GPSLatitude || parsed.Make || parsed.Model);
    if (!useful && stat.size > headBytes && stat.size <= 64 * 1024 * 1024) {
      parsed = await parseExifFile(filePath);
    }
    return parsed || null;
  } catch (_) {
    return null;
  }
}

/** Miniatura JPEG incorporata nel file (tipica di RAW e HEIC), oppure null. */
async function extractEmbeddedThumbnail(filePath) {
  try {
    const exifr = require('exifr');
    const buf = await fs.promises.readFile(filePath);
    const thumb = await withTimeout(exifr.thumbnail(buf), 15000).catch(() => null);
    if (!thumb || !thumb.length) return null;
    return Buffer.isBuffer(thumb) ? thumb : Buffer.from(thumb);
  } catch (_) {
    return null;
  }
}

module.exports = { parseExifFile, parseExifHeadFile, extractEmbeddedThumbnail, extractGps, toValidDate, dmsToDecimal };
