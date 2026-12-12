'use strict';
/* OrganizzaFoto — interfaccia (finestra). Tutte le operazioni su file
   passano da main.js tramite il ponte sicuro `window.api`. */

const $ = (id) => document.getElementById(id);

let items = [];            // foto in preparazione
let destRoot = '';
let previewData = null;    // { groups:[{day,year,place,eventName,folderRel,items,files}], missing:[...] }
let libItems = [];
let libRoot = '';
let map = null;
let markerLayer = null;
let markersByPath = new Map();
let scanningLib = false;

// ---------- utilità ----------
function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
function fmtSize(bytes) {
  if (!bytes && bytes !== 0) return '';
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' KB';
  if (bytes < 1024 * 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' MB';
  return (bytes / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',') + ' GB';
}
function fmtDate(iso) {
  if (!iso) return 'data sconosciuta';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return 'data sconosciuta';
  return d.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' }) +
    ' ' + d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
}
function setStatus(text) { $('statusText').textContent = text; }

// stesse regole di lib/core.js (l'interfaccia non carica moduli Node)
function sanitizeSegment(value) {
  let s = String(value == null ? '' : value).trim().replace(/[\\/:*?"<>|]/g, ' ');
  s = s.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/\.+$/g, '').trim();
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i.test(s)) s += ' cartella';
  return s;
}
function buildRelativeFolder(day, place, eventName) {
  const year = day && /^\d{4}/.test(day) ? day.slice(0, 4) : 'Senza anno';
  const safeDay = day || 'Senza data';
  const safePlace = sanitizeSegment(place || 'Luogo da assegnare');
  const ev = sanitizeSegment(eventName || '');
  const leaf = ev ? `${safeDay} - ${safePlace} - ${ev}` : `${safeDay} - ${safePlace}`;
  return `${year}/${leaf}`;
}
function effectivePlace(item) { return item.manualPlace || item.place || ''; }

// ---------- anteprime (miniature) a richiesta ----------
const thumbObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const img = e.target;
    thumbObserver.unobserve(img);
    const p = img.dataset.path;
    if (p) {
      window.api.thumbnail(p).then((url) => { if (url) img.src = url; }).catch(() => {});
    }
  }
}, { rootMargin: '200px' });

function makeThumb(srcPath) {
  const img = document.createElement('img');
  img.alt = '';
  img.dataset.path = srcPath || '';
  img.loading = 'lazy';
  // se l'anteprima non è disponibile resta lo sfondo (per RAW/HEIC è normale)
  thumbObserver.observe(img);
  return img;
}

// ---------- lista foto da importare ----------
function renderPhotoList() {
  const list = $('photoList');
  list.innerHTML = '';
  const hashCounts = new Map();
  for (const it of items) if (it.hash) hashCounts.set(it.hash, (hashCounts.get(it.hash) || 0) + 1);

  $('photoCount').textContent = items.length
    ? `${items.length} foto pronte da organizzare`
    : 'Nessuna foto caricata';
  $('btnPreview').disabled = items.length === 0;

  for (const item of items) {
    const li = document.createElement('li');
    li.className = 'photo-item';

    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!item.selected;
    cb.title = 'Seleziona per assegnare il luogo / rimuovere';
    cb.addEventListener('change', () => { item.selected = cb.checked; });

    const meta = document.createElement('div');
    meta.className = 'photo-meta';

    const name = document.createElement('div');
    name.className = 'name';
    name.textContent = item.fileName;
    name.title = item.srcPath;

    const sub = document.createElement('div');
    sub.className = 'sub';
    const place = effectivePlace(item);
    sub.textContent = `${fmtDate(item.dateISO)} · ${fmtSize(item.size)} · ` +
      (item.gps ? `GPS ${item.gps.lat.toFixed(3)}, ${item.gps.lon.toFixed(3)}` : 'senza GPS') +
      (item.dateSource === 'exif' ? ' · data EXIF' : ' · data del file');

    const badges = document.createElement('div');
    badges.className = 'row';
    badges.style.marginTop = '4px';
    if (place) {
      const b = document.createElement('span');
      b.className = 'badge badge-ok'; b.textContent = place;
      badges.appendChild(b);
    } else {
      const b = document.createElement('span');
      b.className = 'badge badge-warn'; b.textContent = 'Senza luogo: assegnalo qui sopra';
      badges.appendChild(b);
    }
    if (item.hash && hashCounts.get(item.hash) > 1) {
      const b = document.createElement('span');
      b.className = 'badge badge-dup';
      b.textContent = 'Duplicato nella selezione: verrà saltato';
      badges.appendChild(b);
    }
    if (item.error) {
      const b = document.createElement('span');
      b.className = 'badge badge-dup'; b.textContent = 'Errore: ' + item.error;
      badges.appendChild(b);
    }

    meta.appendChild(name); meta.appendChild(sub); meta.appendChild(badges);
    li.appendChild(cb);
    li.appendChild(makeThumb(item.srcPath));
    li.appendChild(meta);
    list.appendChild(li);
  }
}

async function addPaths(paths) {
  const clean = (paths || []).filter(Boolean);
  if (!clean.length) return;
  setStatus('Leggo data, GPS e impronta delle foto…');
  try {
    const found = await window.api.analyzePaths(clean);
    const existing = new Set(items.map((i) => i.srcPath.toLowerCase()));
    let added = 0;
    for (const it of found) {
      if (!it || !it.srcPath) continue;
      if (existing.has(it.srcPath.toLowerCase())) continue;
      it.selected = true;
      it.manualPlace = null;
      items.push(it);
      added++;
    }
    renderPhotoList();
    setStatus(added ? `Aggiunte ${added} foto. Controlla luoghi ed eventi, poi fai l'anteprima.`
      : 'Nessuna nuova foto trovata (forse erano già in lista o in cartelle senza foto supportate).');
  } catch (err) {
    setStatus('Errore durante l\'analisi: ' + err.message);
  }
}

// ---------- schede ----------
document.querySelectorAll('.tab').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach((b) => b.classList.toggle('active', b === btn));
    const lib = btn.dataset.tab === 'library';
    $('tab-import').classList.toggle('hidden', lib);
    $('tab-library').classList.toggle('hidden', !lib);
    if (lib && map) setTimeout(() => map.invalidateSize(), 80);
  });
});

// ---------- trascina e rilascia ----------
const dropzone = $('dropzone');
['dragenter', 'dragover'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.add('drag'); }));
['dragleave', 'drop'].forEach((ev) => dropzone.addEventListener(ev, (e) => { e.preventDefault(); dropzone.classList.remove('drag'); }));
dropzone.addEventListener('drop', async (e) => {
  const paths = [...e.dataTransfer.files].map((f) => window.api.getPathForFile(f)).filter(Boolean);
  await addPaths(paths);
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => e.preventDefault());

$('btnChooseFiles').addEventListener('click', async () => addPaths(await window.api.chooseFiles()));
$('btnChooseFolders').addEventListener('click', async () => addPaths(await window.api.chooseFolders()));

$('btnDest').addEventListener('click', async () => {
  const chosen = await window.api.chooseDestination(destRoot);
  if (chosen) {
    destRoot = chosen;
    $('destInput').value = chosen;
    localStorage.setItem('of_dest', chosen);
    if (!libRoot || libRoot === $('libRootInput').value) { libRoot = chosen; $('libRootInput').value = chosen; }
    setStatus('Cartella di destinazione aggiornata.');
  }
});

$('btnManualPlace').addEventListener('click', () => {
  const place = $('manualPlace').value.trim();
  if (!place) { setStatus('Scrivi prima il luogo da assegnare.'); return; }
  const selected = items.filter((i) => i.selected);
  if (!selected.length) { setStatus('Seleziona almeno una foto con la casella a sinistra.'); return; }
  for (const it of selected) it.manualPlace = place;
  renderPhotoList();
  setStatus(`Luogo «${place}» assegnato a ${selected.length} foto.`);
});

$('btnRemoveSelected').addEventListener('click', () => {
  const before = items.length;
  items = items.filter((i) => !i.selected);
  renderPhotoList();
  setStatus(`Rimosse ${before - items.length} foto dalla lista. Gli originali non sono stati toccati.`);
});
$('btnClear').addEventListener('click', () => {
  items = [];
  renderPhotoList();
  setStatus('Lista svuotata. Gli originali non sono stati toccati.');
});

// ---------- anteprima ----------
function buildGroups() {
  const globalEvent = $('globalEvent').value.trim();
  const groupsMap = new Map();
  const missing = [];
  for (const item of items) {
    const place = effectivePlace(item);
    if (!place) { missing.push(item); continue; }
    const key = `${item.day || ''}|${place}|${globalEvent}`;
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        day: item.day, year: item.year, place,
        eventName: globalEvent,
        folderRel: buildRelativeFolder(item.day, place, globalEvent),
        items: []
      });
    }
    groupsMap.get(key).items.push({
      srcPath: item.srcPath, fileName: item.fileName, size: item.size, hash: item.hash
    });
  }
  return { groups: [...groupsMap.values()], missing };
}

$('btnPreview').addEventListener('click', async () => {
  if (!items.length) return;
  if (!destRoot) { setStatus('Scegli prima la cartella di destinazione.'); return; }
  const built = buildGroups();
  setStatus('Preparo l\'anteprima e controllo i duplicati nella destinazione…');
  try {
    const payloadGroups = built.groups.map((g) => ({ folderRel: g.folderRel, eventName: g.eventName, items: g.items }));
    const result = await window.api.previewOrganize({ destRoot, groups: payloadGroups });
    previewData = { ...built, planned: result.groups };
    renderPreview();
    $('importMain').classList.add('hidden');
    $('previewSection').classList.remove('hidden');
    window.scrollTo({ top: 0 });
    setStatus('Anteprima pronta: nulla è stato ancora copiato.');
  } catch (err) {
    setStatus('Errore durante l\'anteprima: ' + err.message);
  }
});

function renderPreview() {
  const wrap = $('previewGroups');
  const warns = $('previewWarnings');
  wrap.innerHTML = '';
  warns.innerHTML = '';

  if (previewData.missing.length) {
    const box = document.createElement('div');
    box.className = 'warning-box';
    const names = previewData.missing.slice(0, 8).map((i) => escapeHtml(i.fileName)).join(', ');
    const extra = previewData.missing.length > 8 ? ` e altre ${previewData.missing.length - 8}…` : '';
    box.innerHTML = `<strong>Attenzione:</strong> ${previewData.missing.length} foto non hanno un luogo e <u>non verranno copiate</u>. ` +
      `Torna indietro, selezionale e assegna loro un luogo a mano.<br><small>${names}${extra}</small>`;
    warns.appendChild(box);
  }

  let totalCopy = 0;
  previewData.planned.forEach((group, gi) => {
    const toCopy = group.files.filter((f) => f.action === 'copy').length;
    totalCopy += toCopy;
    const card = document.createElement('div');
    card.className = 'preview-group';

    const label = document.createElement('label');
    label.textContent = 'Nome evento di questa cartella (facoltativo): ';
    label.style.fontWeight = '600';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'event-input';
    input.value = group.eventName || '';
    input.placeholder = 'Es. Vacanza a Roma';
    input.addEventListener('input', () => {
      group.eventName = input.value.trim();
      group.folderRel = buildRelativeFolder(group.day, group.place, group.eventName);
      folderEl.textContent = `${destRoot}\\${group.folderRel.replace(/\//g, '\\')}`;
    });

    const folderEl = document.createElement('div');
    folderEl.className = 'folder';
    folderEl.textContent = `${destRoot}\\${group.folderRel.replace(/\//g, '\\')}`;

    const counts = document.createElement('p');
    const skipped = group.files.filter((f) => f.action === 'skip').length;
    const totalSize = group.files.filter((f) => f.action === 'copy').reduce((s, f) => s + (f.size || 0), 0);
    counts.innerHTML = `<strong>${toCopy}</strong> foto da copiare (${fmtSize(totalSize)})` +
      (skipped ? ` · <span class="badge badge-skip">${skipped} duplicati saltati</span>` : '');

    const ul = document.createElement('ul');
    ul.className = 'preview-files';
    for (const f of group.files) {
      const li = document.createElement('li');
      let txt = f.fileName;
      if (f.action === 'skip') txt += ` — saltata: ${f.reason}`;
      else if (f.finalName !== f.fileName) txt += ` — verrà copiata come «${f.finalName}»`;
      li.textContent = txt;
      ul.appendChild(li);
    }

    const row = document.createElement('div');
    row.className = 'row';
    row.appendChild(label); row.appendChild(input);
    card.appendChild(row);
    card.appendChild(folderEl);
    card.appendChild(counts);
    card.appendChild(ul);
    wrap.appendChild(card);
    group._gi = gi;
  });

  $('btnConfirm').disabled = totalCopy === 0;
  $('btnConfirm').textContent = totalCopy ? `Conferma: copia ${totalCopy} foto` : 'Conferma: copia le foto';
}

$('btnBackPreview').addEventListener('click', () => {
  $('previewSection').classList.add('hidden');
  $('importMain').classList.remove('hidden');
  setStatus('Anteprima annullata: nessuna foto è stata copiata.');
});

$('btnCancelCopy').addEventListener('click', async () => {
  await window.api.cancelOrganize();
  setStatus('Annullamento richiesto: la copia in corso viene interrotta…');
});

$('btnConfirm').addEventListener('click', async () => {
  if (!previewData) return;
  const payloadGroups = previewData.planned.map((g) => ({
    folderRel: g.folderRel,
    eventName: g.eventName,
    day: g.day, place: g.place,
    items: g.items
  }));
  $('previewSection').classList.add('hidden');
  $('importMain').classList.remove('hidden');
  $('summaryArea').classList.add('hidden');
  $('summaryArea').classList.remove('error');
  $('progressArea').classList.remove('hidden');
  $('progressBar').style.width = '0%';
  $('btnConfirm').disabled = true;
  setStatus('Copia in corso… Gli originali restano intatti.');

  try {
    const summary = await window.api.executeOrganize({ destRoot, groups: payloadGroups });
    $('progressArea').classList.add('hidden');
    const box = $('summaryArea');
    box.innerHTML = '';
    let html = '';
    if (summary.cancelled) {
      html = `<strong>Copia annullata.</strong> Sono state copiate e verificate ${summary.copied} foto su ${summary.total}; ` +
        `le altre non sono state toccate. La copia parziale in corso è stata rimossa.`;
      box.classList.add('error');
    } else {
      html = `<strong>Fatto!</strong> Copiate e verificate ${summary.copied} foto` +
        (summary.skipped ? `, saltati ${summary.skipped} duplicati` : '') + '.';
    }
    if (summary.errors && summary.errors.length) {
      box.classList.add('error');
      html += `<br><strong>${summary.errors.length} problemi:</strong><br>` +
        summary.errors.map((e) => escapeHtml(e.fileName) + ': ' + escapeHtml(e.message)).join('<br>');
    }
    const p = document.createElement('p');
    p.innerHTML = html;
    box.appendChild(p);
    const row = document.createElement('div');
    row.className = 'row';
    const openBtn = document.createElement('button');
    openBtn.className = 'btn btn-secondary';
    openBtn.textContent = 'Apri la cartella di destinazione';
    openBtn.addEventListener('click', () => window.api.openInExplorer(destRoot));
    const newBtn = document.createElement('button');
    newBtn.className = 'btn';
    newBtn.textContent = 'Nuova organizzazione';
    newBtn.addEventListener('click', () => {
      items = [];
      renderPhotoList();
      box.classList.add('hidden');
      setStatus('Pronto per una nuova organizzazione.');
    });
    row.appendChild(openBtn); row.appendChild(newBtn);
    box.appendChild(row);
    box.classList.remove('hidden');
    setStatus(summary.cancelled ? 'Copia annullata.' : 'Organizzazione completata e verificata.');
  } catch (err) {
    $('progressArea').classList.add('hidden');
    setStatus('Errore durante la copia: ' + err.message);
  } finally {
    $('btnConfirm').disabled = false;
  }
});

window.api.onOrganizeProgress((data) => {
  if (data.stage === 'copia') {
    const pct = data.total ? Math.round(((data.current - 1) / data.total) * 100) : 0;
    $('progressBar').style.width = pct + '%';
    $('progressText').textContent = `Copia ${data.current} di ${data.total}: ${data.fileName} ` +
      `(verifico ogni copia: ${data.copied} fatte, ${data.skipped} duplicati saltati)`;
  } else if (data.stage === 'indice') {
    $('progressText').textContent = `Controllo duplicati già organizzati… ${data.done || 0} / ${data.total || 0}`;
  } else if (data.stage === 'fatto') {
    $('progressBar').style.width = '100%';
  }
});

// ---------- libreria, ricerca e mappa ----------
function initMap() {
  if (map || typeof L === 'undefined') return;
  map = L.map('map').setView([42.5, 12.5], 5);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '© OpenStreetMap'
  }).addTo(map);
  markerLayer = L.layerGroup().addTo(map);
}

function filteredLibrary() {
  const q = $('libSearchText').value.trim().toLowerCase();
  const from = $('libFrom').value;
  const to = $('libTo').value;
  return libItems.filter((it) => {
    if (from && it.day < from) return false;
    if (to && it.day > to) return false;
    if (q) {
      const hay = `${it.place || ''} ${it.eventName || ''} ${it.fileName || ''} ${it.day || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

function renderLibrary() {
  const rows = filteredLibrary();
  const list = $('libResults');
  list.innerHTML = '';
  $('libCount').textContent = libItems.length
    ? `${rows.length} foto mostrate su ${libItems.length} in libreria. Clicca una foto per centrarla sulla mappa.`
    : 'Non ancora caricata.';

  for (const it of rows) {
    const li = document.createElement('li');
    li.className = 'photo-item lib-item';
    const meta = document.createElement('div');
    meta.className = 'photo-meta';
    const name = document.createElement('div');
    name.className = 'name'; name.textContent = it.fileName; name.title = it.srcPath;
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = `${it.day || ''} · ${it.place || 'luogo sconosciuto'}${it.eventName ? ' · ' + it.eventName : ''}`;
    const openBtn = document.createElement('button');
    openBtn.className = 'btn btn-ghost btn-small';
    openBtn.textContent = 'Mostra in Esplora risorse';
    openBtn.addEventListener('click', (e) => { e.stopPropagation(); window.api.openInExplorer(it.srcPath); });
    meta.appendChild(name); meta.appendChild(sub);
    li.appendChild(makeThumb(it.srcPath));
    li.appendChild(meta);
    li.appendChild(openBtn);
    li.addEventListener('click', () => {
      document.querySelectorAll('.lib-item.selected').forEach((x) => x.classList.remove('selected'));
      li.classList.add('selected');
      const marker = markersByPath.get(it.srcPath);
      if (marker && map) { map.setView(marker.getLatLng(), Math.max(map.getZoom(), 10)); marker.openPopup(); }
    });
    list.appendChild(li);
  }

  // mappa
  initMap();
  if (map && markerLayer) {
    markerLayer.clearLayers();
    markersByPath = new Map();
    const bounds = [];
    for (const it of rows) {
      if (!it.gps) continue;
      const m = L.circleMarker([it.gps.lat, it.gps.lon], {
        radius: 7, color: '#0f766e', weight: 2, fillColor: '#14b8a6', fillOpacity: 0.75
      });
      m.bindPopup(`<strong>${escapeHtml(it.fileName)}</strong><br>${escapeHtml(it.day || '')} · ${escapeHtml(it.place || '')}${it.eventName ? '<br>' + escapeHtml(it.eventName) : ''}`);
      m.addTo(markerLayer);
      markersByPath.set(it.srcPath, m);
      bounds.push([it.gps.lat, it.gps.lon]);
    }
    if (bounds.length) {
      try { map.fitBounds(bounds, { padding: [24, 24] }); } catch (_) {}
    }
    setTimeout(() => map.invalidateSize(), 60);
  }
}

async function scanLibrary() {
  if (scanningLib) return;
  const root = $('libRootInput').value.trim();
  if (!root) { setStatus('Scegli prima la cartella della libreria.'); return; }
  scanningLib = true;
  $('btnScanLibrary').disabled = true;
  setStatus('Carico la libreria e leggo date e posizioni… può richiedere un po\' se ci sono molte foto.');
  try {
    libItems = await window.api.scanLibrary(root);
    localStorage.setItem('of_libroot', root);
    renderLibrary();
    setStatus(`Libreria caricata: ${libItems.length} foto. Usa ricerca e mappa qui sotto.`);
  } catch (err) {
    setStatus('Errore durante la lettura della libreria: ' + err.message);
  } finally {
    scanningLib = false;
    $('btnScanLibrary').disabled = false;
  }
}
$('btnScanLibrary').addEventListener('click', scanLibrary);
$('libSearchText').addEventListener('input', () => renderLibrary());
$('libFrom').addEventListener('change', () => renderLibrary());
$('libTo').addEventListener('change', () => renderLibrary());
$('btnLibRoot').addEventListener('click', async () => {
  const chosen = await window.api.chooseDestination($('libRootInput').value);
  if (chosen) { $('libRootInput').value = chosen; libRoot = chosen; }
});

// ---------- aggiornamenti ----------
window.api.onUpdateStatus((msg) => {
  const el = $('updateText');
  if (!el) return;
  if (msg.state === 'available') el.textContent = `Aggiornamento disponibile: versione ${msg.version}`;
  else if (msg.state === 'downloading') el.textContent = `Scaricamento aggiornamento… ${msg.percent}%`;
  else if (msg.state === 'downloaded') el.textContent = `Aggiornamento ${msg.version} pronto da installare.`;
  else if (msg.state === 'not-available') el.textContent = 'Hai già l\'ultima versione di OrganizzaFoto.';
  else if (msg.state === 'error') el.textContent = '';
});
$('btnCheckUpdates').addEventListener('click', async () => {
  setStatus('Controllo se è disponibile una nuova versione…');
  const r = await window.api.checkUpdatesNow();
  if (r && !r.checked && r.reason === 'dev') {
    setStatus('Il controllo automatico degli aggiornamenti è attivo nella versione installata (qui sei in prova da sviluppatore).');
  } else if (r && r.checked) {
    $('updateText').textContent = 'Controllo aggiornamenti in corso… se c\'è una novità ti chiederò se installarla.';
  }
});

// ---------- avvio ----------
(async function init() {
  try {
    const defaults = await window.api.getDefaults();
    destRoot = localStorage.getItem('of_dest') || defaults.defaultDest;
    libRoot = localStorage.getItem('of_libroot') || destRoot;
    $('destInput').value = destRoot;
    $('libRootInput').value = libRoot;
  } catch (_) { /* resta vuoto */ }
  renderPhotoList();
  setStatus('Pronto. Trascina foto o cartelle qui sopra per iniziare.');
})();
