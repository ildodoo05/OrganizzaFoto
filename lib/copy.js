'use strict';
// Copia verificata: copia il file, ripristina data/ora di modifica e accesso
// originali, poi confronta dimensione e hash SHA-256 con l'originale.
// Il file di origine non viene mai modificato.
const fs = require('fs');
const crypto = require('crypto');

function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * Copia src -> dest in modo verificato.
 * Opzioni: { expectedHash, signal:{cancelled} }
 * Restituisce { size, hash } della copia verificata.
 * In caso di errore o annullamento rimuove la copia parziale.
 */
async function copyAndVerify(src, dest, options = {}) {
  const stat = await fs.promises.stat(src);
  let hash = options.expectedHash || null;
  if (!hash) hash = await hashFile(src);

  await fs.promises.mkdir(require('path').dirname(dest), { recursive: true });

  // Copia vera e propria (non sposta, non tocca l'originale)
  await fs.promises.copyFile(src, dest);

  try {
    if (options.signal && options.signal.cancelled) {
      throw new Error('Annullato');
    }
    // Ripristina le date del file (accesso e modifica) identiche all'originale
    await fs.promises.utimes(dest, stat.atime, stat.mtime);

    const destStat = await fs.promises.stat(dest);
    if (destStat.size !== stat.size) {
      throw new Error('La dimensione della copia non corrisponde all\'originale');
    }
    const destHash = await hashFile(dest);
    if (destHash !== hash) {
      throw new Error('L\'hash della copia non corrisponde all\'originale');
    }
    return { size: destStat.size, hash: destHash };
  } catch (err) {
    try { await fs.promises.unlink(dest); } catch (_) { /* gia rimossa */ }
    throw err;
  }
}

module.exports = { hashFile, copyAndVerify };
