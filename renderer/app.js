'use strict';
/* OrganizzaFoto — interfaccia (finestra). Tutte le operazioni su file
   passano da main.js tramite il ponte sicuro `window.api`. */

const $ = (id) => document.getElementById(id);

let items = [];            // foto in preparazione
let destRoot = '';
let previewData = null;    // { groups:[{day,year,place,eventName,folderRel,items,files}], missing:[...] }
// (vecchia scheda Libreria rimossa: ricerca e mappa sono ora nella Galleria)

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
    const tab = btn.dataset.tab;
    for (const [name, id] of [['import', 'tab-import'], ['archive', 'tab-archive'], ['gallery', 'tab-gallery']]) {
      $(id).classList.toggle('hidden', tab !== name);
    }
    if (tab === 'gallery') ensureGalleryInitialized();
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
  // NB: i gruppi dell'anteprima (planned) contengono "files", mentre i gruppi
  // costruiti prima dell'anteprima contengono "items": alla copia vanno gli
  // "items" dei gruppi costruiti (stesso ordine), con cartella/evento aggiornati.
  const payloadGroups = previewData.planned.map((g, idx) => {
    const builtGroup = previewData.groups && previewData.groups[idx];
    const groupItems = (builtGroup && builtGroup.items && builtGroup.items.length)
      ? builtGroup.items
      : (g.files || []).map((f) => ({ srcPath: f.srcPath, fileName: f.fileName, size: f.size, hash: f.hash }));
    return {
      folderRel: g.folderRel,
      eventName: g.eventName,
      day: g.day, place: g.place,
      items: groupItems
    };
  });
  const totalItemsToCopy = payloadGroups.reduce((s, g) => s + (g.items ? g.items.length : 0), 0);
  if (!totalItemsToCopy) {
    setStatus('Errore: nessuna foto da copiare. Torna all\'anteprima e riprova.');
    return;
  }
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

// ---------- Mappa dei luoghi (nella Galleria) ----------
let galleryMap = null;
let galleryMapLayer = null;

function initGalleryMap() {
  if (galleryMap || typeof L === 'undefined') return;
  galleryMap = L.map('map').setView([42.5, 12.5], 5);
  L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 18,
    attribution: '© OpenStreetMap'
  }).addTo(galleryMap);
  galleryMapLayer = L.layerGroup().addTo(galleryMap);
}

function renderGalleryMap() {
  initGalleryMap();
  if (!galleryMap || !galleryMapLayer) return;
  galleryMapLayer.clearLayers();
  const bounds = [];
  for (const it of galleryFiltered) {
    if (it.mapLat == null || it.mapLon == null) continue;
    const m = L.circleMarker([it.mapLat, it.mapLon], {
      radius: 7, color: '#0f766e', weight: 2, fillColor: '#14b8a6', fillOpacity: 0.75
    });
    m.bindPopup('<strong>' + escapeHtml(it.fileName) + '</strong><br>' +
      escapeHtml(it.day || '') + ' · ' + escapeHtml(it.place || '') +
      (it.eventName ? '<br>' + escapeHtml(it.eventName) : ''));
    m.addTo(galleryMapLayer);
    bounds.push([it.mapLat, it.mapLon]);
  }
  if (bounds.length) {
    try { galleryMap.fitBounds(bounds, { padding: [24, 24] }); } catch (_) {}
  }
  setTimeout(() => galleryMap.invalidateSize(), 60);
}

$('btnGalleryMapToggle').addEventListener('click', () => {
  const wrap = $('galleryMapWrap');
  const show = wrap.classList.contains('hidden');
  wrap.classList.toggle('hidden', !show);
  $('btnGalleryMapToggle').textContent = show ? 'Nascondi la mappa' : 'Mostra la mappa dei luoghi';
  if (show) renderGalleryMap();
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

// ---------- Riorganizza archivio ----------
let archiveSourceRoot = '';
let archiveDestRoot = '';
let archiveItems = [];
let archivePendingProposals = [];
let archiveOffsets = {};
let archiveRenames = {};
let archiveNodeOverrides = {};
let archiveSelected = new Set();
let archiveTreeData = null;
let archiveDestStatusCache = null;
let expandedArchiveNodes = new Set();
let dragArchiveSrc = null;

function fmtMinutesAbs(min) {
  const a = Math.abs(min);
  const h = Math.floor(a / 60);
  const m = a % 60;
  if (h && m) return `${h} h ${m} min`;
  if (h) return `${h} h`;
  return `${m} min`;
}
function confidenceBadgeClass(conf) {
  const c = Number(conf) || 0;
  if (c >= 70) return 'badge badge-ok';
  if (c >= 50) return 'badge badge-mid';
  return 'badge badge-low';
}
function prefixedNameRenderer(item) {
  const d = new Date(item.correctedDateISO || item.rawDateISO);
  if (isNaN(d.getTime())) return item.fileName;
  const p = (n) => String(n).padStart(2, '0');
  const day = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  return `${day}_${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}_${item.fileName}`;
}

const galleryThumbObserver = new IntersectionObserver((entries) => {
  for (const e of entries) {
    if (!e.isIntersecting) continue;
    const img = e.target;
    galleryThumbObserver.unobserve(img);
    const p = img.dataset.path;
    if (p) {
      window.api.galleryThumbnail({ path: p, thumbKey: img.dataset.thumbKey || p })
        .then((url) => { if (url) img.src = url; }).catch(() => {});
    }
  }
}, { rootMargin: '240px' });

function makeGalleryThumb(srcPath, thumbKey) {
  const img = document.createElement('img');
  img.alt = '';
  img.loading = 'lazy';
  img.dataset.path = srcPath || '';
  img.dataset.thumbKey = thumbKey || srcPath || '';
  galleryThumbObserver.observe(img);
  return img;
}

async function checkArchiveDestStatus() {
  const dest = $('archiveDestInput').value.trim();
  const src = $('archiveSourceInput').value.trim();
  if (!dest) { archiveDestStatusCache = null; return null; }
  try {
    archiveDestStatusCache = await window.api.archiveDestStatus({ destRoot: dest, sourceRoot: src || undefined });
    const box = $('archivePrevStatus');
    if (archiveDestStatusCache && archiveDestStatusCache.exists && archiveDestStatusCache.done > 0) {
      box.innerHTML = `<strong>Copia precedente in questa cartella:</strong> ${archiveDestStatusCache.done} file già copiati e verificati` +
        (archiveDestStatusCache.sourceMatches === false ? ' (da un altro archivio)' : '') +
        `. Se premi «Conferma» la copia <u>riprende</u> da dove si era fermata; «Copia da capo» usa il piano attuale.`;
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
    return archiveDestStatusCache;
  } catch (_) { return null; }
}

async function archiveAnalyzeAndShow() {
  archiveSourceRoot = $('archiveSourceInput').value.trim();
  archiveDestRoot = $('archiveDestInput').value.trim();
  if (!archiveSourceRoot) { setStatus('Scegli prima la cartella degli originali.'); return; }
  if (!archiveDestRoot) { setStatus('Scegli prima la cartella di destinazione della copia.'); return; }
  if (archiveSourceRoot.toLowerCase() === archiveDestRoot.toLowerCase()) {
    setStatus('Originali e destinazione non possono essere la stessa cartella.'); return;
  }
  $('btnArchiveAnalyze').disabled = true;
  $('btnArchiveCancelAnalyze').classList.remove('hidden');
  $('btnArchiveCancelCopy').classList.add('hidden');
  $('archiveProgressArea').classList.remove('hidden');
  $('archiveProgressBar').style.width = '0%';
  $('archiveProgressText').textContent = 'Analizzo l\'archivio: leggo date, GPS, dispositivo e preparo i suggerimenti…';
  $('archivePreviewSection').classList.add('hidden');
  $('offsetArea').classList.add('hidden');
  setStatus('Analisi dell\'archivio in corso (gli originali vengono solo letti)…');
  try {
    const result = await window.api.archiveAnalyze(archiveSourceRoot);
    $('archiveProgressArea').classList.add('hidden');
    if (result.cancelled) {
      setStatus('Analisi interrotta: puoi riprovare quando vuoi, le parti già lette sono in cache.');
      return;
    }
    archiveItems = result.items || [];
    archivePendingProposals = result.proposals || [];
    archiveOffsets = {};
    archiveRenames = {};
    archiveNodeOverrides = {};
    archiveSelected = new Set();
    const dcCount = archiveItems.filter((i) => i.category === 'dc').length;
    $('archiveAnalyzeInfo').textContent =
      `${archiveItems.length} foto · ${fmtSize(result.totalBytes)} · ${dcCount} «Da controllare»` +
      (archivePendingProposals.length ? ` · ${archivePendingProposals.length} orologi da verificare` : '');
    localStorage.setItem('of_archive_source', archiveSourceRoot);
    localStorage.setItem('of_archive_dest', archiveDestRoot);
    await checkArchiveDestStatus();
    if (archivePendingProposals.length) {
      renderOffsetProposals();
      setStatus('Trovati possibili scarti dell\'orologio: confermali qui sotto prima dell\'anteprima.');
    } else {
      await recomputeAndShowPreview();
    }
  } catch (err) {
    $('archiveProgressArea').classList.add('hidden');
    setStatus('Errore durante l\'analisi: ' + err.message);
  } finally {
    $('btnArchiveAnalyze').disabled = false;
    $('btnArchiveCancelAnalyze').classList.add('hidden');
  }
}

function renderOffsetProposals() {
  const area = $('offsetArea');
  area.innerHTML = '';
  area.classList.remove('hidden');
  const first = archivePendingProposals[0];
  const box = document.createElement('div');
  box.className = 'offset-box';
  const ahead = first.offsetMinutes < 0;
  const howLong = fmtMinutesAbs(first.offsetMinutes);
  const examplesHtml = (first.examples || []).map((e) => {
    const same = e.visualDistance != null && e.visualDistance <= 10;
    const vis = e.visualDistance == null ? 'immagini non confrontabili visivamente'
      : same ? 'immagini molto simili' : 'immagini non molto simili fra loro';
    return `<li><strong>${escapeHtml(e.cameraFile)}</strong> (macchina, corretta) ↔ <strong>${escapeHtml(e.phoneFile)}</strong> (telefono, GPS ${escapeHtml(e.gpsLabel)}): ${vis}</li>`;
  }).join('');
  box.innerHTML = `<h3>Confermi lo scarto dell'orologio?</h3>
    <p>Forse l'orologio di <strong>${escapeHtml(first.deviceLabel)}</strong> è <strong>${ahead ? 'avanti' : 'indietro'} di ${howLong}</strong> rispetto al telefono.
    Confrontando gli scatti dello stesso momento ho trovato ${first.matches} coincidenze${first.visualSimilar ? `, di cui ${first.visualSimilar} anche visivamente simili` : ''}.
    La correzione varrebbe <strong>solo per l'ordinamento e le cartelle</strong>: i file copiati restano identici agli originali.</p>
    ${examplesHtml ? `<ul>${examplesHtml}</ul>` : ''}
    <p class="muted">Se non sei d'accordo, le foto di questa macchina resteranno con la loro data originale (e più foto finiranno in «Da controllare»).</p>
    <div class="row">
      <button class="btn btn-primary" data-offset-accept="${escapeHtml(first.deviceKey)}" type="button">Sì, correggi solo l'ordinamento</button>
      <button class="btn btn-secondary" data-offset-reject="${escapeHtml(first.deviceKey)}" type="button">No, lascia com'è</button>
    </div>`;
  area.appendChild(box);
  area.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

$('offsetArea').addEventListener('click', async (e) => {
  const acceptBtn = e.target.closest('[data-offset-accept]');
  const rejectBtn = e.target.closest('[data-offset-reject]');
  const btn = acceptBtn || rejectBtn;
  if (!btn) return;
  const key = acceptBtn ? acceptBtn.dataset.offsetAccept : rejectBtn.dataset.offsetReject;
  const proposal = archivePendingProposals.find((p) => p.deviceKey === key);
  if (acceptBtn && proposal) archiveOffsets[key] = proposal.offsetMinutes;
  archivePendingProposals = archivePendingProposals.filter((p) => p.deviceKey !== key);
  if (archivePendingProposals.length) {
    renderOffsetProposals();
  } else {
    $('offsetArea').classList.add('hidden');
    await recomputeAndShowPreview();
  }
});

async function recomputeAndShowPreview() {
  setStatus('Preparo l\'anteprima con le correzioni confermate…');
  const items = await window.api.archiveRecompute({
    items: archiveItems, offsets: archiveOffsets, manualPlaces: {}
  });
  archiveItems = items;
  archiveRenames = {};
  archiveNodeOverrides = {};
  archiveSelected = new Set();
  expandedArchiveNodes = new Set();
  await refreshArchiveTree();
  $('archivePreviewSection').classList.remove('hidden');
  $('archivePreviewSection').scrollIntoView({ behavior: 'smooth' });
  const dcCount = archiveItems.filter((i) => i.category === 'dc').length;
  setStatus(`Anteprima pronta: ${archiveItems.length} foto${dcCount ? `, di cui ${dcCount} «Da controllare»` : ''}. Nulla è stato ancora copiato.`);
}

async function refreshArchiveTree() {
  const result = await window.api.archiveTree({
    items: archiveItems, renames: archiveRenames, nodeOverrides: archiveNodeOverrides
  });
  archiveTreeData = result;
  renderArchiveTree();
  updateArchiveSpaceInfo();
  const hasPrev = archiveDestStatusCache && archiveDestStatusCache.exists && archiveDestStatusCache.done > 0;
  $('btnArchiveRestartCopy').classList.toggle('hidden', !hasPrev);
  $('btnArchiveCopy').textContent = hasPrev
    ? 'Conferma: riprendi / completa la copia'
    : 'Conferma: copia l\'archivio riorganizzato';
}

function updateArchiveSpaceInfo() {
  const seen = new Set();
  let needed = 0;
  let dups = 0;
  for (const it of archiveItems) {
    if (it.hash && seen.has(it.hash)) { dups++; continue; }
    if (it.hash) seen.add(it.hash);
    needed += it.size || 0;
  }
  $('archiveSpaceInfo').textContent =
    `Da copiare: circa ${archiveItems.length - dups} foto (${fmtSize(needed)})` +
    (dups ? ` · ${dups} duplicati esatti verranno saltati` : '') +
    '. Lo spazio libero verrà ricontrollato un attimo prima della copia.';
}

function renderArchiveTree() {
  const wrap = $('archiveTree');
  wrap.innerHTML = '';
  if (!archiveTreeData) return;
  const assignments = archiveTreeData.assignments;
  const itemsByDest = new Map();
  for (const it of archiveItems) {
    const a = assignments[it.srcPath];
    if (!a) continue;
    if (!itemsByDest.has(a.destRel)) itemsByDest.set(a.destRel, []);
    itemsByDest.get(a.destRel).push(it);
  }
  for (const list of itemsByDest.values()) {
    list.sort((x, y) => String(x.correctedDateISO || x.rawDateISO).localeCompare(String(y.correctedDateISO || y.rawDateISO)) ||
      String(x.fileName).localeCompare(String(y.fileName)));
  }
  const tops = new Map();
  for (const node of archiveTreeData.nodes) {
    if (!tops.has(node.topSeg)) tops.set(node.topSeg, []);
    tops.get(node.topSeg).push(node);
  }

  for (const [topSeg, leafNodes] of tops) {
    const first = leafNodes[0];
    const topDiv = document.createElement('div');
    topDiv.className = 'archive-top';
    const topLeaf = leafNodes.find((n) => n.isTop);
    const topPlaceKey = topLeaf ? (topLeaf.placeKey || '__root__') : '__root__';
    topDiv.dataset.dropBase = first.base;
    topDiv.dataset.dropYear = first.year;
    topDiv.dataset.dropPlaceKey = topPlaceKey;
    topDiv.dataset.dropPlaceLabel = topLeaf ? (topLeaf.placeSeg || '') : '';

    const head = document.createElement('div');
    head.className = 'folder-head';
    const renameTop = document.createElement('input');
    renameTop.type = 'text';
    renameTop.className = 'folder-rename';
    renameTop.value = topSeg;
    renameTop.title = 'Rinomina questa cartella (invio per confermare)';
    renameTop.dataset.renameKey = `base|${first.base}|${first.year}`;
    const topPath = document.createElement('span');
    topPath.className = 'folder-path';
    topPath.textContent = `${archiveDestRoot}\\${topSeg}`;
    const totalCount = leafNodes.reduce((s, n) => s + n.count, 0);
    const totalSize = leafNodes.reduce((s, n) => s + n.totalSize, 0);
    const countSpan = document.createElement('span');
    countSpan.className = 'muted';
    countSpan.textContent = `${totalCount} foto · ${fmtSize(totalSize)}`;
    head.appendChild(renameTop); head.appendChild(topPath); head.appendChild(countSpan);
    topDiv.appendChild(head);

    for (const node of leafNodes) {
      const leaf = document.createElement('div');
      leaf.className = 'archive-leaf' + (node.isTop ? ' flat' : '');
      leaf.dataset.dropBase = node.base;
      leaf.dataset.dropYear = node.year;
      leaf.dataset.dropPlaceKey = node.placeKey || '__root__';
      leaf.dataset.dropPlaceLabel = node.placeSeg || '';

      const lhead = document.createElement('div');
      lhead.className = 'folder-head';
      if (!node.isTop) {
        const renamePlace = document.createElement('input');
        renamePlace.type = 'text';
        renamePlace.className = 'folder-rename';
        renamePlace.value = node.placeSeg || node.destRel;
        renamePlace.title = 'Rinomina questa sottocartella (invio per confermare)';
        renamePlace.dataset.renameKey = node.placeKey === '__dc__'
          ? `dc|${node.base}|${node.year}`
          : `place|${node.base}|${node.year}|${node.placeKey}`;
        lhead.appendChild(renamePlace);
      } else {
        const s = document.createElement('strong');
        s.textContent = 'Foto in questa cartella';
        lhead.appendChild(s);
      }
      const lpath = document.createElement('span');
      lpath.className = 'folder-path';
      lpath.textContent = `${archiveDestRoot}\\${node.destRel.replace(/\//g, '\\')}`;
      const lcount = document.createElement('span');
      lcount.className = 'muted';
      lcount.textContent = `${node.count} foto`;
      lhead.appendChild(lpath); lhead.appendChild(lcount);
      leaf.appendChild(lhead);

      const thumbs = document.createElement('div');
      thumbs.className = 'archive-thumbs';
      const list = itemsByDest.get(node.destRel) || [];
      const expanded = expandedArchiveNodes.has(node.destRel);
      const shown = expanded ? list : list.slice(0, 12);
      for (const item of shown) {
        thumbs.appendChild(makeArchiveThumbCard(item));
      }
      leaf.appendChild(thumbs);
      if (!expanded && list.length > 12) {
        const more = document.createElement('button');
        more.className = 'btn btn-ghost btn-small';
        more.type = 'button';
        more.textContent = `Mostra tutte le ${list.length} foto di questa cartella`;
        more.addEventListener('click', () => {
          expandedArchiveNodes.add(node.destRel);
          renderArchiveTree();
        });
        leaf.appendChild(more);
      }
      topDiv.appendChild(leaf);
    }
    wrap.appendChild(topDiv);
  }
}

function makeArchiveThumbCard(item) {
  const card = document.createElement('div');
  card.className = 'archive-thumb';
  card.draggable = true;
  card.dataset.srcPath = item.srcPath;
  card.title = [item.reasons && item.reasons.join(' '), item.srcPath].filter(Boolean).join('\n');

  const label = document.createElement('label');
  const cb = document.createElement('input');
  cb.type = 'checkbox';
  cb.dataset.selectSrc = item.srcPath;
  cb.checked = archiveSelected.has(item.srcPath);
  label.appendChild(cb);
  label.appendChild(document.createTextNode(' Seleziona'));
  card.appendChild(label);
  card.appendChild(makeGalleryThumb(item.srcPath, item.srcPath));

  const name = document.createElement('div');
  name.className = 't-name';
  name.textContent = item.fileName;
  const sub = document.createElement('div');
  sub.className = 't-sub';
  const d = new Date(item.correctedDateISO || item.rawDateISO);
  sub.textContent = `${fmtDate(item.correctedDateISO || item.rawDateISO)} · ${item.deviceLabel || ''}`;
  card.appendChild(name);
  card.appendChild(sub);

  if (item.category === 'dc') {
    const b = document.createElement('span');
    b.className = 'badge badge-warn';
    const sug = item.suggestedPlace ? item.suggestedPlace.label : 'luogo incerto';
    b.textContent = `Da controllare · forse ${sug} (${item.confidence}% ${item.confidenceLabel || ''})`;
    card.appendChild(b);
  } else if (item.confidence != null && item.confidence < 95) {
    const b = document.createElement('span');
    b.className = confidenceBadgeClass(item.confidence);
    b.textContent = `${item.confidence}% · ${item.confidenceLabel || ''}`;
    card.appendChild(b);
  } else if (item.assignedPlace) {
    const b = document.createElement('span');
    b.className = 'badge badge-ok';
    b.textContent = item.assignedPlace.label;
    card.appendChild(b);
  }
  if (item.reasons && item.reasons[0]) {
    const why = document.createElement('div');
    why.className = 't-why';
    why.textContent = item.reasons[0];
    card.appendChild(why);
  }
  return card;
}

$('archiveTree').addEventListener('change', (e) => {
  const renameInput = e.target.closest('input.folder-rename');
  if (renameInput) {
    const key = renameInput.dataset.renameKey;
    const value = renameInput.value.trim();
    if (value) archiveRenames[key] = value;
    else delete archiveRenames[key];
    refreshArchiveTree();
    return;
  }
  const cb = e.target.closest('input[data-select-src]');
  if (cb) {
    if (cb.checked) archiveSelected.add(cb.dataset.selectSrc);
    else archiveSelected.delete(cb.dataset.selectSrc);
  }
});

$('archiveTree').addEventListener('dragstart', (e) => {
  const card = e.target.closest('.archive-thumb');
  if (!card) return;
  dragArchiveSrc = card.dataset.srcPath;
  try { e.dataTransfer.setData('text/plain', dragArchiveSrc); } catch (_) {}
  try { e.dataTransfer.effectAllowed = 'move'; } catch (_) {}
});

function dropTargetInfo(el) {
  const node = el.closest('[data-drop-base]');
  if (!node) return null;
  return {
    base: node.dataset.dropBase,
    year: node.dataset.dropYear,
    placeKey: node.dataset.dropPlaceKey,
    placeLabel: node.dataset.dropPlaceLabel || ''
  };
}
$('archiveTree').addEventListener('dragover', (e) => {
  const info = dropTargetInfo(e.target);
  if (!info) return;
  e.preventDefault();
  document.querySelectorAll('.archive-top.dragover, .archive-leaf.dragover').forEach((x) => {
    if (x !== e.target.closest('.archive-leaf, .archive-top')) x.classList.remove('dragover');
  });
  const zone = e.target.closest('.archive-leaf') || e.target.closest('.archive-top');
  if (zone) zone.classList.add('dragover');
});
$('archiveTree').addEventListener('dragleave', (e) => {
  const zone = e.target.closest('.archive-leaf, .archive-top');
  if (zone) zone.classList.remove('dragover');
});
$('archiveTree').addEventListener('drop', async (e) => {
  const info = dropTargetInfo(e.target);
  const src = dragArchiveSrc || (e.dataTransfer && e.dataTransfer.getData('text/plain'));
  document.querySelectorAll('.dragover').forEach((x) => x.classList.remove('dragover'));
  if (!info || !src) return;
  e.preventDefault();
  const item = archiveItems.find((i) => i.srcPath === src);
  if (!item) return;
  archiveNodeOverrides[src] = { base: info.base, year: info.year, placeKey: info.placeKey };
  if (info.placeKey === '__dc__') {
    item.assignedPlace = null;
    item.category = 'dc';
    item.reasons = ['Spostata in «Da controllare» da te in anteprima'];
  } else if (info.placeKey !== '__root__' && info.placeLabel) {
    item.assignedPlace = { city: info.placeLabel, country: (item.assignedPlace && item.assignedPlace.country) || '', label: info.placeLabel };
    item.category = 'place';
    item.confidence = 100;
    item.reasons = ['Spostata in questa cartella da te in anteprima'];
  }
  dragArchiveSrc = null;
  await refreshArchiveTree();
  setStatus('Foto spostata nell\'anteprima. Ricordati di confermare la copia per salvarla davvero.');
});

async function assignArchivePlaceToSelected() {
  const place = $('archiveManualPlace').value.trim();
  if (!place) { setStatus('Scrivi prima il luogo da assegnare.'); return; }
  if (!archiveSelected.size) { setStatus('Seleziona almeno una foto con la casella «Seleziona».'); return; }
  const city = place.split(',')[0].trim();
  const country = place.includes(',') ? place.slice(place.indexOf(',') + 1).trim() : '';
  for (const src of [...archiveSelected]) {
    const item = archiveItems.find((i) => i.srcPath === src);
    if (!item) continue;
    item.assignedPlace = { city, country, label: place };
    item.suggestedPlace = item.assignedPlace;
    item.category = 'place';
    item.confidence = 100;
    item.confidenceLabel = 'Alta';
    item.reasons = ['Luogo assegnato da te a più foto insieme'];
    delete archiveNodeOverrides[src];
    delete item.nodeOverride;
  }
  archiveSelected = new Set();
  $('archiveManualPlace').value = '';
  await refreshArchiveTree();
  setStatus(`Luogo «${place}» assegnato alle foto selezionate.`);
}

async function startArchiveCopy(restart) {
  archiveSourceRoot = $('archiveSourceInput').value.trim();
  archiveDestRoot = $('archiveDestInput').value.trim();
  if (!archiveTreeData) return;
  const prefixDates = $('archivePrefixDates').checked;
  const assignments = [];
  for (const item of archiveItems) {
    const a = archiveTreeData.assignments[item.srcPath];
    if (!a) continue;
    assignments.push({
      srcPath: item.srcPath, destRel: a.destRel,
      fileName: item.fileName,
      finalName: prefixDates ? prefixedNameRenderer(item) : item.fileName,
      size: item.size, hash: item.hash, mtimeMs: item.mtimeMs
    });
  }
  $('archiveProgressArea').classList.remove('hidden');
  $('btnArchiveCancelCopy').classList.remove('hidden');
  $('btnArchiveCopy').disabled = true;
  $('btnArchiveRestartCopy').disabled = true;
  $('archiveSummary').classList.add('hidden');
  $('archiveProgressBar').style.width = '0%';
  setStatus(restart ? 'Copia da capo in corso (con il piano attuale)…' : 'Copia in corso: ogni file viene verificato dopo la copia…');
  try {
    const result = await window.api.archiveCopy({
      sourceRoot: archiveSourceRoot, destRoot: archiveDestRoot, assignments, restart: !!restart
    });
    $('archiveProgressArea').classList.add('hidden');
    $('btnArchiveCancelCopy').classList.add('hidden');
    const box = $('archiveSummary');
    box.innerHTML = '';
    box.classList.remove('error');
    if (!result.ok) {
      box.classList.add('error');
      const p = document.createElement('p');
      p.textContent = result.message || 'Copia non avviata.';
      if (result.code === 'spazio-insufficiente') {
        p.textContent += ` Servono circa ${fmtSize(result.neededBytes)}, liberi ${fmtSize(result.freeBytes)}.`;
      }
      box.appendChild(p);
      box.classList.remove('hidden');
      setStatus('Copia non avviata: controlla il messaggio qui sopra.');
      return;
    }
    let html = '';
    if (result.cancelled) {
      html = `<strong>Copia interrotta.</strong> Copiate e verificate ${result.copied} foto` +
        (result.alreadyDone ? `, ${result.alreadyDone} già presenti` : '') +
        `. Puoi premere di nuovo «Conferma» per <u>riprendere</u> da dove si era fermata.`;
    } else {
      html = `<strong>Fatto!</strong> Copiate e verificate ${result.copied} foto` +
        (result.alreadyDone ? `, ${result.alreadyDone} già c'erano (saltate)` : '') +
        (result.skippedDuplicates ? `, ${result.skippedDuplicates} duplicati esatti saltati` : '') + '.';
    }
    if (result.errors && result.errors.length) {
      box.classList.add('error');
      html += `<br><strong>${result.errors.length} problemi:</strong><br>` +
        result.errors.slice(0, 12).map((e) => escapeHtml(e.fileName) + ': ' + escapeHtml(e.message)).join('<br>');
    }
    const p = document.createElement('p');
    p.innerHTML = html;
    box.appendChild(p);
    const row = document.createElement('div');
    row.className = 'row';
    const openBtn = document.createElement('button');
    openBtn.className = 'btn btn-secondary'; openBtn.type = 'button';
    openBtn.textContent = 'Apri la cartella della copia riorganizzata';
    openBtn.addEventListener('click', () => window.api.openInExplorer(archiveDestRoot));
    const galBtn = document.createElement('button');
    galBtn.className = 'btn'; galBtn.type = 'button';
    galBtn.textContent = 'Apri in Galleria';
    galBtn.addEventListener('click', async () => {
      document.querySelector('[data-tab="gallery"]').click();
      $('galleryRootInput').value = archiveDestRoot;
      await loadGallery();
    });
    row.appendChild(openBtn); row.appendChild(galBtn);
    box.appendChild(row);
    box.classList.remove('hidden');
    setStatus(result.cancelled ? 'Copia interrotta: puoi riprenderla quando vuoi.' : 'Copia riorganizzata completata e verificata.');
    await checkArchiveDestStatus();
  } catch (err) {
    $('archiveProgressArea').classList.add('hidden');
    $('btnArchiveCancelCopy').classList.add('hidden');
    setStatus('Errore durante la copia: ' + err.message);
  } finally {
    $('btnArchiveCopy').disabled = false;
    $('btnArchiveRestartCopy').disabled = false;
  }
}

$('btnArchiveSource').addEventListener('click', async () => {
  const chosen = await window.api.chooseDestination($('archiveSourceInput').value || archiveSourceRoot);
  if (chosen) {
    $('archiveSourceInput').value = chosen;
    archiveSourceRoot = chosen;
    localStorage.setItem('of_archive_source', chosen);
  }
});
$('btnArchiveDest').addEventListener('click', async () => {
  const chosen = await window.api.chooseDestination($('archiveDestInput').value || archiveDestRoot);
  if (chosen) {
    $('archiveDestInput').value = chosen;
    archiveDestRoot = chosen;
    localStorage.setItem('of_archive_dest', chosen);
    if (!$('galleryRootInput').value) $('galleryRootInput').value = chosen;
    await checkArchiveDestStatus();
  }
});
$('btnArchiveAnalyze').addEventListener('click', archiveAnalyzeAndShow);
$('btnArchiveCancelAnalyze').addEventListener('click', () => window.api.archiveCancel());
$('btnArchiveCancelCopy').addEventListener('click', () => window.api.archiveCancel());
$('btnArchiveManualPlace').addEventListener('click', assignArchivePlaceToSelected);
$('btnArchiveClearSelection').addEventListener('click', () => {
  archiveSelected = new Set();
  renderArchiveTree();
});
$('btnArchiveBack').addEventListener('click', () => {
  $('archivePreviewSection').classList.add('hidden');
  $('archiveSummary').classList.add('hidden');
  setStatus('Anteprima annullata: nessuna foto è stata copiata. Gli originali sono intatti.');
});
$('btnArchiveCopy').addEventListener('click', () => startArchiveCopy(false));
$('btnArchiveRestartCopy').addEventListener('click', () => startArchiveCopy(true));

window.api.onArchiveProgress((data) => {
  if (data.job === 'analyze') {
    const pct = data.total ? Math.round((data.done / data.total) * 100) : 0;
    $('archiveProgressBar').style.width = pct + '%';
    $('archiveProgressText').textContent = `Analisi: ${data.done} di ${data.total} foto (${pct}%) — ${data.fileName || ''}`;
  } else if (data.job === 'copy') {
    const pct = data.bytesTotal ? Math.round((data.bytesDone / data.bytesTotal) * 100) : 0;
    $('archiveProgressBar').style.width = pct + '%';
    $('archiveProgressText').textContent =
      `Copia: ${data.current} di ${data.total} · ${fmtSize(data.bytesDone)} di ${fmtSize(data.bytesTotal)} (${pct}%) — ${data.fileName || ''} · verificate ${data.copied}, già presenti ${data.alreadyDone || 0}`;
  } else if (data.job === 'verify') {
    $('galleryCount').textContent = `Verifico le copie… ${data.done} di ${data.total} — ${data.fileName || ''}`;
  } else if (data.job === 'duplicates') {
    $('galleryCount').textContent = `Cerco duplicati… ${data.done} di ${data.total} — ${data.fileName || ''}`;
  } else if (data.job === 'gallery') {
    $('galleryCount').textContent = `Carico la galleria… ${data.done} di ${data.total} foto${data.fileName ? ' — ' + data.fileName : ''}`;
  }
});

// ---------- Galleria ----------
let galleryRootResolved = '';
let galleryItems = [];
let galleryFiltered = [];
let galleryFolderFilter = '';
let galleryShownCount = 0;
const GALLERY_CHUNK = 240;
let galleryInitialized = false;
let viewerIndex = -1;
let viewerItem = null;
let fixItem = null;

async function ensureGalleryInitialized() {
  if (galleryInitialized) return;
  galleryInitialized = true;
  try {
    const resolved = await window.api.archiveResolveRemembered('gallery');
    if (resolved && resolved.path) {
      $('galleryRootInput').value = resolved.path;
      galleryRootResolved = resolved.path;
      if (resolved.foundBySerial) {
        $('galleryRememberNote').textContent =
          `Archivio ritrovato automaticamente su ${resolved.path} (il disco è stato ricollegato con un'altra lettera; prima era ${resolved.previousPath || ''}).`;
      }
      await loadGallery();
      return;
    }
  } catch (_) {}
  const fallback = $('galleryRootInput').value || localStorage.getItem('of_archive_dest') || '';
  if (fallback) {
    $('galleryRootInput').value = fallback;
    await loadGallery();
  }
}

async function loadGallery() {
  const root = $('galleryRootInput').value.trim();
  if (!root) { setStatus('Scegli prima la cartella della copia riorganizzata.'); return; }
  galleryRootResolved = root;
  setStatus('Carico la galleria (le miniature vengono salvate in cache per restare veloci)…');
  try {
    const result = await window.api.galleryScan(root);
    galleryItems = result.items || [];
    localStorage.setItem('of_gallery_root', root);
    // elenco luoghi per il filtro
    const places = [...new Set(galleryItems.map((i) => i.place).filter(Boolean))].sort();
    const sel = $('galleryPlaceSelect');
    const current = sel.value;
    sel.innerHTML = '<option value="">Tutti i luoghi</option>';
    for (const p of places) {
      const opt = document.createElement('option');
      opt.value = p; opt.textContent = p;
      sel.appendChild(opt);
    }
    sel.value = current;
    buildGalleryTree();
    applyGalleryFilters();
    renderGalleryStats();
    setStatus(`Galleria caricata: ${galleryItems.length} foto. Clicca una miniatura per aprirla a schermo intero.`);
  } catch (err) {
    setStatus('Errore durante il caricamento della galleria: ' + err.message);
  }
}

function buildGalleryTree() {
  const wrap = $('galleryTree');
  wrap.innerHTML = '';
  const counts = new Map();
  for (const it of galleryItems) {
    const segs = (it.dirRel || '').split('/').filter(Boolean);
    for (let i = 1; i <= segs.length; i++) {
      const key = segs.slice(0, i).join('/');
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }
  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.dataset.galleryDir = '';
  allBtn.innerHTML = `Tutte le foto <span class="g-count">${galleryItems.length}</span>`;
  if (!galleryFolderFilter) allBtn.classList.add('active');
  wrap.appendChild(allBtn);

  const dirs = [...counts.keys()].sort((a, b) => {
    const da = a.split('/').length; const db = b.split('/').length;
    return da - db || a.localeCompare(b);
  });
  for (const dir of dirs) {
    const segs = dir.split('/');
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.dataset.galleryDir = dir;
    btn.style.paddingLeft = `${8 + (segs.length - 1) * 16}px`;
    btn.innerHTML = `${escapeHtml(segs[segs.length - 1])} <span class="g-count">${counts.get(dir)}</span>`;
    if (galleryFolderFilter === dir) btn.classList.add('active');
    wrap.appendChild(btn);
  }
}

$('galleryTree').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-gallery-dir]');
  if (!btn) return;
  galleryFolderFilter = btn.dataset.galleryDir;
  buildGalleryTree();
  applyGalleryFilters();
});

function applyGalleryFilters() {
  const q = $('gallerySearchText').value.trim().toLowerCase();
  const yearWanted = $('galleryYear').value.trim();
  const placeWanted = $('galleryPlaceSelect').value;
  galleryFiltered = galleryItems.filter((it) => {
    if (galleryFolderFilter) {
      if (!(it.dirRel === galleryFolderFilter || it.dirRel.startsWith(galleryFolderFilter + '/'))) return false;
    }
    if (placeWanted && it.place !== placeWanted) return false;
    if (yearWanted && String(it.year || '') !== yearWanted && String(it.folderYear || '') !== yearWanted) return false;
    if (q) {
      const hay = `${it.place || ''} ${it.city || ''} ${it.fileName || ''} ${it.dirRel || ''} ${it.year || ''} ${it.deviceLabel || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
  galleryShownCount = 0;
  $('galleryGrid').innerHTML = '';
  appendGalleryChunk();
  if (typeof galleryMap !== 'undefined' && galleryMap && !$('galleryMapWrap').classList.contains('hidden')) renderGalleryMap();
}

function appendGalleryChunk() {
  const grid = $('galleryGrid');
  const slice = galleryFiltered.slice(galleryShownCount, galleryShownCount + GALLERY_CHUNK);
  for (const item of slice) {
    const idx = galleryFiltered.indexOf(item);
    const card = document.createElement('div');
    card.className = 'gallery-card';
    card.dataset.galleryIndex = String(idx);
    card.appendChild(makeGalleryThumb(item.srcPath, item.thumbKey));
    const name = document.createElement('div');
    name.className = 'g-name';
    name.textContent = item.fileName;
    name.title = item.srcPath;
    const sub = document.createElement('div');
    sub.className = 'g-sub';
    sub.textContent = `${item.day || ''} · ${item.place || (item.category === 'dc' ? 'Da controllare' : '')} · ${(item.ext || '').replace('.', '').toUpperCase()}`;
    const acts = document.createElement('div');
    acts.className = 'g-actions';
    const fixBtn = document.createElement('button');
    fixBtn.type = 'button';
    fixBtn.className = 'btn btn-ghost btn-small';
    fixBtn.textContent = 'Correggi luogo / sposta';
    fixBtn.dataset.fixSrc = item.srcPath;
    acts.appendChild(fixBtn);
    card.appendChild(name); card.appendChild(sub); card.appendChild(acts);
    grid.appendChild(card);
  }
  galleryShownCount += slice.length;
  $('galleryCount').textContent = galleryItems.length
    ? `${galleryFiltered.length} foto mostrate su ${galleryItems.length} in galleria${galleryShownCount < galleryFiltered.length ? ` (caricate ${galleryShownCount}, scorri per altre)` : ''}`
    : 'Nessuna foto trovata.';
}

const gallerySentinelObserver = new IntersectionObserver((entries) => {
  if (entries.some((e) => e.isIntersecting) && galleryShownCount < galleryFiltered.length) {
    appendGalleryChunk();
  }
}, { rootMargin: '600px' });
gallerySentinelObserver.observe($('gallerySentinel'));

$('galleryGrid').addEventListener('click', (e) => {
  const fixBtn = e.target.closest('button[data-fix-src]');
  if (fixBtn) {
    const item = galleryItems.find((i) => i.srcPath === fixBtn.dataset.fixSrc);
    if (item) openFixModal(item);
    return;
  }
  const card = e.target.closest('.gallery-card');
  if (!card) return;
  openViewer(Number(card.dataset.galleryIndex));
});

async function updateViewer() {
  const item = galleryFiltered[viewerIndex];
  if (!item) return;
  viewerItem = item;
  $('viewerTitle').textContent = item.fileName;
  $('viewerCounter').textContent = `${viewerIndex + 1} di ${galleryFiltered.length}`;
  const rows = [
    ['Data e ora', fmtDate(item.dateISO)],
    ['Luogo', item.place || (item.category === 'dc' ? 'Da controllare' : '—')],
    ['Cartella', item.dirRel || '(radice archivio)'],
    ['Dispositivo', item.deviceLabel || '—'],
    ['Produttore / modello', [item.make, item.model].filter(Boolean).join(' ') || '—'],
    ['Formato', (item.ext || '').replace('.', '').toUpperCase()],
    ['Dimensioni file', fmtSize(item.size)],
    ['Coordinate GPS', item.gps ? `${item.gps.lat.toFixed(5)}, ${item.gps.lon.toFixed(5)}` : '— (foto senza GPS)']
  ];
  if (item.sourcePath) rows.push(['Copia di (originale)', item.sourcePath]);
  $('viewerMeta').innerHTML = rows.map(([k, v]) =>
    `<dt>${escapeHtml(k)}</dt><dd>${escapeHtml(v)}</dd>`).join('');
  const img = $('viewerImg');
  img.src = '';
  $('viewerNoImage').classList.add('hidden');
  const forPath = item.srcPath;
  const url = await window.api.galleryOpenImage(forPath);
  if (viewerItem && viewerItem.srcPath === forPath) {
    if (url) { img.src = url; }
    else { $('viewerNoImage').classList.remove('hidden'); }
  }
}

function openViewer(index) {
  if (index < 0 || index >= galleryFiltered.length) return;
  viewerIndex = index;
  $('viewerOverlay').classList.remove('hidden');
  updateViewer();
}
function closeViewer() {
  stopSlideshow();
  $('viewerOverlay').classList.add('hidden');
  $('viewerImg').src = '';
  viewerItem = null;
}
function stepViewer(delta) {
  if (!galleryFiltered.length) return;
  viewerIndex = (viewerIndex + delta + galleryFiltered.length) % galleryFiltered.length;
  updateViewer();
}
$('viewerClose').addEventListener('click', closeViewer);
$('viewerPrev').addEventListener('click', () => stepViewer(-1));
$('viewerNext').addEventListener('click', () => stepViewer(1));
$('viewerOverlay').addEventListener('click', (e) => {
  if (e.target === $('viewerOverlay')) closeViewer();
});
document.addEventListener('keydown', (e) => {
  if ($('viewerOverlay').classList.contains('hidden')) return;
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowLeft') stepViewer(-1);
  else if (e.key === 'ArrowRight') stepViewer(1);
});
$('viewerOpenFolder').addEventListener('click', () => {
  if (!viewerItem) return;
  const folder = galleryRootResolved +
    (viewerItem.dirRel ? '\\' + viewerItem.dirRel.split('/').join('\\') : '');
  window.api.openInExplorer(folder);
});
$('viewerFixPlace').addEventListener('click', () => {
  if (viewerItem) openFixModal(viewerItem);
});

function openFixModal(item) {
  fixItem = item;
  $('fixModalFile').textContent = `${item.fileName} — ora in: ${item.dirRel || '(radice)'}${item.place ? ' · ' + item.place : ''}`;
  const sel = $('fixFolderSelect');
  sel.innerHTML = '<option value="">— scegli una cartella —</option>';
  const dirs = [...new Set(galleryItems.map((i) => i.dirRel || ''))].sort();
  for (const dir of dirs) {
    const opt = document.createElement('option');
    opt.value = galleryRootResolved + (dir ? '\\' + dir.split('/').join('\\') : '');
    opt.textContent = dir || '(radice dell\'archivio)';
    if (dir === (item.dirRel || '')) opt.selected = true;
    sel.appendChild(opt);
  }
  $('fixPlaceInput').value = '';
  $('fixModalError').classList.add('hidden');
  $('fixModal').classList.remove('hidden');
}
$('fixCancel').addEventListener('click', () => $('fixModal').classList.add('hidden'));
$('fixApply').addEventListener('click', async () => {
  if (!fixItem) return;
  const chosenFolder = $('fixFolderSelect').value;
  const placeText = $('fixPlaceInput').value.trim();
  let destFolderAbs = chosenFolder;
  const currentIsChosen = chosenFolder &&
    chosenFolder.toLowerCase() === (galleryRootResolved + (fixItem.dirRel ? '\\' + fixItem.dirRel.split('/').join('\\') : '')).toLowerCase();
  if (!destFolderAbs || currentIsChosen) {
    if (!placeText) {
      const err = $('fixModalError');
      err.textContent = 'Scegli una cartella oppure scrivi il nuovo luogo.';
      err.classList.remove('hidden');
      return;
    }
    const citySeg = sanitizeSegment(placeText.split(',')[0]);
    if (!citySeg) {
      const err = $('fixModalError');
      err.textContent = 'Nome del luogo non valido.';
      err.classList.remove('hidden');
      return;
    }
    const firstSeg = (fixItem.dirRel || '').split('/').filter(Boolean)[0] || '';
    destFolderAbs = galleryRootResolved + (firstSeg ? '\\' + firstSeg : '') + '\\' + citySeg;
  }
  $('fixApply').disabled = true;
  try {
    const result = await window.api.galleryMove({
      galleryRoot: galleryRootResolved, srcPath: fixItem.srcPath, destFolderAbs
    });
    if (!result.ok) {
      const err = $('fixModalError');
      err.textContent = result.message || 'Operazione non riuscita.';
      err.classList.remove('hidden');
      return;
    }
    $('fixModal').classList.add('hidden');
    closeViewer();
    setStatus(`Copia spostata in ${result.newPath}. L'originale non è stato toccato.`);
    await loadGallery();
  } catch (err) {
    const errEl = $('fixModalError');
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    $('fixApply').disabled = false;
  }
});

$('btnGalleryRoot').addEventListener('click', async () => {
  const chosen = await window.api.chooseDestination($('galleryRootInput').value || galleryRootResolved);
  if (chosen) {
    $('galleryRootInput').value = chosen;
    galleryRootResolved = chosen;
    localStorage.setItem('of_gallery_root', chosen);
    await loadGallery();
  }
});
$('btnGalleryScan').addEventListener('click', loadGallery);
$('gallerySearchText').addEventListener('input', applyGalleryFilters);
$('galleryYear').addEventListener('change', applyGalleryFilters);
$('galleryPlaceSelect').addEventListener('change', applyGalleryFilters);

// ---------- Galleria: statistiche, verifica, duplicati, CSV, presentazione ----------

function renderGalleryStats() {
  const wrap = $('galleryStats');
  if (!wrap) return;
  if (!galleryItems.length) { wrap.innerHTML = ''; return; }
  const totalSize = galleryItems.reduce((s, i) => s + (i.size || 0), 0);
  const places = new Set(galleryItems.map((i) => i.place).filter(Boolean)).size;
  const years = new Set(galleryItems.map((i) => i.year).filter(Boolean)).size;
  const rawHeic = galleryItems.filter((i) => ['.heic', '.heif', '.arw', '.cr2', '.cr3', '.nef', '.dng', '.tif', '.tiff'].includes(i.ext || '')).length;
  wrap.innerHTML =
    '<span class="stat-pill"><strong>' + galleryItems.length + '</strong> foto</span>' +
    '<span class="stat-pill"><strong>' + fmtSize(totalSize) + '</strong> totali</span>' +
    '<span class="stat-pill"><strong>' + places + '</strong> luoghi</span>' +
    '<span class="stat-pill"><strong>' + years + '</strong> anni</span>' +
    (rawHeic ? '<span class="stat-pill"><strong>' + rawHeic + '</strong> RAW/HEIC</span>' : '');
}

async function galleryVerifyCopies() {
  const root = galleryRootResolved || $('galleryRootInput').value.trim();
  if (!root) { setStatus('Scegli prima la cartella della copia riorganizzata.'); return; }
  const box = $('galleryActionSummary');
  box.classList.add('hidden');
  $('btnGalleryCancelAction').classList.remove('hidden');
  $('btnGalleryVerify').disabled = true;
  setStatus('Verifico le copie una per una (confronto impronte)…');
  try {
    const result = await window.api.galleryVerify(root);
    box.innerHTML = '';
    box.classList.remove('error');
    const p = document.createElement('p');
    if (!result.ok) {
      box.classList.add('error');
      p.textContent = result.message;
    } else if (result.cancelled) {
      p.textContent = `Verifica interrotta dopo ${result.checked} di ${result.total} copie. Mancanti finora: ${result.missing.length}, diverse: ${result.mismatched.length}.`;
    } else if (!result.missing.length && !result.mismatched.length) {
      p.innerHTML = '<strong>Tutto a posto:</strong> ' + result.checked + ' copie verificate, nessuna mancante o diversa dall\'originale.';
    } else {
      box.classList.add('error');
      let html = '<strong>Attenzione:</strong> verificate ' + result.checked + ' copie.';
      if (result.missing.length) html += '<br>Mancanti (' + result.missing.length + '):<br>' + result.missing.slice(0, 12).map(escapeHtml).join('<br>');
      if (result.mismatched.length) html += '<br>Diverse dall\'originale (' + result.mismatched.length + '):<br>' + result.mismatched.slice(0, 12).map(escapeHtml).join('<br>');
      p.innerHTML = html;
    }
    box.appendChild(p);
    box.classList.remove('hidden');
    setStatus(result.ok ? 'Verifica delle copie completata.' : 'Verifica non possibile: vedi il messaggio.');
  } catch (err) {
    setStatus('Errore durante la verifica: ' + err.message);
  } finally {
    $('btnGalleryCancelAction').classList.add('hidden');
    $('btnGalleryVerify').disabled = false;
  }
}

async function galleryFindDuplicateCopies() {
  const root = galleryRootResolved || $('galleryRootInput').value.trim();
  if (!root) { setStatus('Scegli prima la cartella della copia riorganizzata.'); return; }
  $('btnGalleryCancelAction').classList.remove('hidden');
  $('btnGalleryDuplicates').disabled = true;
  setStatus('Cerco copie identiche (leggo le impronte, può richiedere un po\' con archivi grandi)…');
  try {
    const result = await window.api.galleryFindDuplicates(root);
    if (result.cancelled) {
      setStatus('Ricerca duplicati interrotta.');
      return;
    }
    renderDupModal(result.groups || []);
  } catch (err) {
    setStatus('Errore durante la ricerca duplicati: ' + err.message);
  } finally {
    $('btnGalleryCancelAction').classList.add('hidden');
    $('btnGalleryDuplicates').disabled = false;
  }
}

function renderDupModal(groups) {
  const list = $('dupList');
  list.innerHTML = '';
  $('dupError').classList.add('hidden');
  if (!groups.length) {
    const p = document.createElement('p');
    p.textContent = 'Nessun duplicato esatto trovato in questa galleria.';
    list.appendChild(p);
  }
  groups.forEach((group) => {
    const div = document.createElement('div');
    div.className = 'dup-group';
    const head = document.createElement('strong');
    head.textContent = group.paths.length + ' copie identiche · ' + fmtSize(group.size);
    div.appendChild(head);
    group.paths.forEach((relPath, i) => {
      const label = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.dataset.dupPath = relPath;
      cb.checked = i > 0;
      cb.disabled = i === 0;
      label.appendChild(cb);
      label.appendChild(document.createTextNode(' ' + relPath + (i === 0 ? ' (verrà tenuta)' : '')));
      div.appendChild(label);
    });
    list.appendChild(div);
  });
  $('dupModal').classList.remove('hidden');
}

$('dupCancel').addEventListener('click', () => $('dupModal').classList.add('hidden'));
$('dupApply').addEventListener('click', async () => {
  const selected = [...document.querySelectorAll('input[data-dup-path]:checked:not(:disabled)')]
    .map((el) => el.dataset.dupPath);
  if (!selected.length) {
    setStatus('Seleziona almeno una copia da rimuovere.');
    return;
  }
  $('dupApply').disabled = true;
  try {
    const result = await window.api.galleryDeleteCopies({ root: galleryRootResolved, relPaths: selected });
    if (!result.ok) {
      const err = $('dupError');
      err.textContent = result.message;
      err.classList.remove('hidden');
      return;
    }
    $('dupModal').classList.add('hidden');
    setStatus(`Rimosse ${result.deleted.length} copie duplicate${result.errors && result.errors.length ? ' · ' + result.errors.length + ' problemi' : ''}. Gli originali non sono stati toccati.`);
    await loadGallery();
  } catch (err) {
    const errEl = $('dupError');
    errEl.textContent = err.message;
    errEl.classList.remove('hidden');
  } finally {
    $('dupApply').disabled = false;
  }
});

async function galleryExportCsvFile() {
  if (!galleryItems.length) { setStatus('Carica prima la galleria.'); return; }
  const headers = ['Nome file', 'Data', 'Luogo', 'Cartella', 'Dispositivo', 'Formato', 'Dimensioni (byte)', 'GPS', 'Percorso copia', 'Originale (copia di)'];
  const rows = galleryItems.map((i) => [
    i.fileName, i.dateISO || '', i.place || '', i.dirRel || '', i.deviceLabel || '',
    (i.ext || '').replace('.', '').toUpperCase(), i.size || 0,
    i.gps ? i.gps.lat.toFixed(5) + ',' + i.gps.lon.toFixed(5) : '',
    i.srcPath, i.sourcePath || ''
  ]);
  try {
    const result = await window.api.galleryExportCsv({ headers, rows, defaultName: 'OrganizzaFoto-elenco.csv' });
    if (result.cancelled) { setStatus('Esportazione annullata.'); return; }
    if (!result.ok) { setStatus('Esportazione non riuscita: ' + (result.message || '')); return; }
    setStatus('Elenco salvato in ' + result.path);
  } catch (err) {
    setStatus('Errore durante l\'esportazione: ' + err.message);
  }
}

let slideshowTimer = null;
function stopSlideshow() {
  if (slideshowTimer) {
    clearInterval(slideshowTimer);
    slideshowTimer = null;
  }
  const btn = $('viewerPlay');
  if (btn) btn.textContent = '▶ Presentazione automatica';
}
$('viewerPlay').addEventListener('click', () => {
  if (slideshowTimer) { stopSlideshow(); return; }
  if ($('viewerOverlay').classList.contains('hidden')) return;
  slideshowTimer = setInterval(() => stepViewer(1), 3000);
  $('viewerPlay').textContent = '⏸ Ferma la presentazione';
});

$('btnGalleryVerify').addEventListener('click', galleryVerifyCopies);
$('btnGalleryDuplicates').addEventListener('click', galleryFindDuplicateCopies);
$('btnGalleryExportCsv').addEventListener('click', galleryExportCsvFile);
$('btnGalleryCancelAction').addEventListener('click', () => window.api.archiveCancel());

// ---------- avvio ----------
(async function init() {
  try {
    const defaults = await window.api.getDefaults();
    destRoot = localStorage.getItem('of_dest') || defaults.defaultDest;
    $('destInput').value = destRoot;
    archiveSourceRoot = localStorage.getItem('of_archive_source') || '';
    archiveDestRoot = localStorage.getItem('of_archive_dest') || '';
    if (archiveSourceRoot) $('archiveSourceInput').value = archiveSourceRoot;
    if (archiveDestRoot) $('archiveDestInput').value = archiveDestRoot;
    const savedGallery = localStorage.getItem('of_gallery_root') || '';
    if (savedGallery) $('galleryRootInput').value = savedGallery;
  } catch (_) { /* resta vuoto */ }
  renderPhotoList();
  setStatus('Pronto. Trascina foto o cartelle qui sopra per iniziare.');
})();
