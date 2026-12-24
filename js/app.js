// Libreria dei quaderni, cartelle, account e avvio dell'app.
import * as db from './db.js';
import * as sync from './sync.js';
import * as editor from './editor.js';
import { uid, A4 } from './ink.js';
import { pdfPageSizes } from './pdfdoc.js';
import { unzip, imagePages, toPdf, picture, bake } from './importers.js';
import { readGoodnotes, toItem } from './goodnotes.js';
import { $, esc, menu, toast, paperPicker, deliverFile, safeName, isNative } from './ui.js';
import { describe, packNotebook, unpackNotebook } from './archive.js';
import * as drive from './drive.js';
import { backupSummary, planRestore, copyKey } from './backup.js';
import { SHARED, folderNames, checkFolderName } from './folders.js';

let folder = '', me = null; // me = id dell'utente collegato
const theirs = n => !!(n.owner && me && n.owner !== me);
const folderOf = n => (theirs(n) ? SHARED : n.folder || '');
const folderHref = f => (f ? '#/f/' + encodeURIComponent(f) : '#');
const COVERS = ['#232326', '#1f4d3f', '#6d1f2c', '#1d3557', '#7d6043', '#a34a2c', '#4b5563', '#4a2f52'];
const cover = id => COVERS[Math.abs([...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0)) % COVERS.length];

async function route() {
  const m = location.hash.match(/^#\/nb\/([\w-]+)(?:\/([\w-]+))?/) // #/nb/<quaderno>/<pagina>;
  if (m) {
    show('editor'); // prima di aprire: l'editor misura la larghezza disponibile
    if (await editor.openNotebook(m[1], m[2])) {
      // Indietro riporta alla cartella del quaderno, non all'inizio della libreria.
      me = (await sync.user().catch(() => null))?.id || null;
      const n = await db.get('notebooks', m[1]);
      $('#ed-back').href = folderHref(n ? folderOf(n) : '');
      drive.touch(m[1]);
      return;
    }
    location.hash = '';
    return;
  }
  folder = decodeURIComponent(location.hash.match(/^#\/f\/(.+)/)?.[1] || '');
  editor.close();
  show('lib');
  renderLib();
  if (isNative) native('handoff').catch(() => {});
  refreshResume();
  refreshInvites();
  setTimeout(indexInk, 4000);
  setTimeout(saveToDrive, 3000); // dopo che l'editor ha scritto le ultime modifiche
}

function show(v) {
  $('#lib').hidden = v !== 'lib';
  $('#editor').hidden = v !== 'editor';
}

// ---------- cartelle ----------

const savedFolders = async () => (await db.get('meta', 'folders')) || [];
const activeNotebooks = async () => (await db.all('notebooks')).filter(n => !n.deleted);
const allFolders = async () => folderNames((await activeNotebooks()).map(folderOf), await savedFolders());

// Chiede un nome finché non è valido; null se si annulla.
async function askFolderName(message, current = '') {
  const existing = await allFolders();
  let hint = '', value = current;
  for (;;) {
    value = prompt(hint + message, value);
    if (value === null) return null;
    try { return checkFolderName(value, existing, current); } catch (err) { hint = err.message + '.\n\n'; }
  }
}

async function createFolder() {
  const name = await askFolderName('Nome della nuova cartella');
  if (name) await db.put('meta', [...await savedFolders(), name], 'folders');
  return name;
}

// Passa i quaderni da una cartella a un'altra (rinomina o unione); se `to` è vuoto tornano nella libreria.
async function replaceFolder(from, to) {
  for (const n of (await activeNotebooks()).filter(x => !theirs(x) && x.folder === from)) {
    await db.update('notebooks', n.id, cur => cur && { ...cur, folder: to, dirty: true, rev: (cur.rev || 0) + 1 });
  }
  const others = (await savedFolders()).filter(f => f !== from);
  await db.put('meta', to ? [...new Set([...others, to])] : others, 'folders');
  sync.schedule();
  await renderLib();
}

async function mergeMenu(anchor, from) {
  const targets = (await allFolders()).filter(f => f !== SHARED && f !== from);
  if (!targets.length) return toast('Non ci sono altre cartelle a cui unirla');
  menu(anchor, targets.map(to => [esc(to), async () => {
    if (!confirm(`Spostare tutti i quaderni di "${from}" in "${to}"? La cartella "${from}" sparisce.`)) return;
    await replaceFolder(from, to);
    toast(`"${from}" unita a "${to}"`);
  }]));
}

function folderMenu(anchor, name) {
  menu(anchor, [
    ['Unisci a…', () => mergeMenu(anchor, name)],
    ['Rinomina', async () => { const to = await askFolderName('Nuovo nome della cartella', name); if (to && to !== name) replaceFolder(name, to); }],
    ['Elimina cartella', () => { if (confirm(`Eliminare la cartella "${name}"? I quaderni che contiene non si cancellano: tornano nella libreria.`)) replaceFolder(name, ''); }],
  ]);
}

async function moveMenu(anchor, n) {
  const targets = (await allFolders()).filter(f => f !== SHARED && f !== n.folder);
  const moveTo = async f => {
    await saveNb({ ...n, folder: f });
    toast(f ? `Spostato in "${f}"` : 'Spostato nella libreria');
  };
  menu(anchor, [
    ...(n.folder ? [['Togli dalla cartella', () => moveTo('')]] : []),
    ...targets.map(f => [esc(f), () => moveTo(f)]),
    ['Nuova cartella…', async () => { const f = await createFolder(); if (f) moveTo(f); }],
  ]);
}

// Pagine che contengono il testo cercato, digitato o scritto a mano: id quaderno -> [id pagina, ...]
async function searchPages(q) {
  const found = new Map();
  for (const p of await db.all('pages')) {
    if (!p.deleted && [p.txt, ...p.items.map(it => it.v)].some(t => t?.toLowerCase().replace(/\s+/g, ' ').includes(q))) found.set(p.nb, [...found.get(p.nb) || [], p.id]);
  }
  return found;
}

let libTurn = 0;
async function renderLib() {
  const turn = ++libTurn;
  me = (await sync.user().catch(() => null))?.id || null;
  const q = $('#search').value.trim().toLowerCase();
  const all = (await db.all('notebooks')).filter(n => !n.deleted).sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  const found = q.length > 2 ? await searchPages(q) : new Map();
  if (turn !== libTurn) return; // nel frattempo la ricerca è cambiata
  let html = '', list;
  if (q) list = all.filter(n => n.title.toLowerCase().includes(q) || n.pages.some(id => found.get(n.id)?.includes(id)));
  else {
    list = all.filter(n => folderOf(n) === folder);
    if (!folder) {
      const folders = folderNames(all.map(folderOf), await savedFolders());
      html += folders.map(f => {
        const inside = all.filter(n => folderOf(n) === f), count = inside.length;
        return `<div class="card"><a class="folder" href="${folderHref(f)}" aria-label="Apri la cartella ${esc(f)}">${inside.slice(0, 4).map(n => `<i style="--c:${cover(n.id)}"></i>`).join('')}</a>
          <div class="meta"><b>${esc(f)}</b><small>${count} ${count === 1 ? 'quaderno' : 'quaderni'}</small></div>
          ${f === SHARED ? '' : `<button class="more" data-folder="${esc(f)}" aria-label="Opzioni per la cartella ${esc(f)}">⋯</button>`}</div>`;
      }).join('');
    }
  }
  const hits = n => n.pages.filter(id => found.get(n.id)?.includes(id));
  html += list.map(n => `<div class="card">
    <a class="cover" href="#/nb/${n.id}${hits(n).length ? '/' + hits(n)[0] : ''}" style="--c:${cover(n.id)}"><span>${esc(n.title)}</span></a>
    <div class="meta"><b>${esc(n.title)}</b><small>${hits(n).length ? 'Trovato a pag. ' + hits(n).slice(0, 5).map(id => n.pages.indexOf(id) + 1).join(', ') : `${n.pages.length} ${n.pages.length === 1 ? 'pagina' : 'pagine'}${n.pdf ? ' · PDF' : ''}`}${q && folderOf(n) ? ' · ' + esc(folderOf(n)) : ''}</small></div>
    <button class="more" data-id="${n.id}" aria-label="Opzioni per ${esc(n.title)}">⋯</button></div>`).join('');
  $('#grid').innerHTML = html || `<p class="empty">${q ? 'Nessun quaderno trovato.' : folder ? 'Cartella vuota. Tocca "Nuovo" per creare qui un quaderno, oppure spostane uno dal suo menu ⋯.' : 'Nessun quaderno. Crea il primo con "Nuovo" o importa PDF, immagini, Word, PowerPoint o un export di GoodNotes.'}</p>`;
  $('#lib-title').textContent = folder || 'GrafiteNote';
  $('#btn-back').hidden = !folder;
  $('#btn-new-folder').hidden = !!folder; // le cartelle hanno un solo livello
}

async function saveNb(n) {
  n.dirty = true;
  n.rev = (n.rev || 0) + 1;
  await db.put('notebooks', n);
  sync.schedule();
  renderLib();
}

async function createNotebook(title, { bg: paper, pc, holes }, [w, h]) {
  const id = uid();
  const p = { id: uid(), nb: id, bg: paper, pc, holes, pp: null, w, h, items: [], deleted: false, dirty: true, rev: 1 };
  const n = { id, title, folder, paper, pdf: false, pages: [p.id], created: new Date().toISOString(), deleted: false, dirty: true, rev: 1 };
  await db.put('pages', p);
  await db.put('notebooks', n);
  sync.schedule();
  location.hash = '#/nb/' + id;
}

const titleOf = name => name.replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '');

async function importPdf(blob, title, fold = folder === SHARED ? '' : folder) {
  const sizes = await pdfPageSizes(blob);
  const id = uid();
  const pages = sizes.map((s, i) => ({ id: uid(), nb: id, bg: 'pdf', pp: i, w: s.w, h: s.h, items: [], deleted: false, dirty: true, rev: 1 }));
  const n = {
    id, title, folder: fold, paper: 'blank', pdf: true, pdfPending: true,
    pages: pages.map(p => p.id), created: new Date().toISOString(), deleted: false, dirty: true, rev: 1,
  };
  await db.put('files', blob, id);
  await db.putMany('pages', pages);
  await db.put('notebooks', n);
  return id;
}

async function importImages(files) {
  const id = uid(), pages = (await imagePages(files)).map(pg => ({ ...pg, id: uid(), nb: id, bg: 'blank', pp: null, deleted: false, dirty: true, rev: 1 }));
  const title = files.length === 1 ? titleOf(files[0].name) : 'Immagini ' + new Date().toLocaleDateString('it-IT');
  await db.putMany('pages', pages);
  await db.put('notebooks', { id, title, folder: folder === SHARED ? '' : folder, paper: 'blank', pdf: false, pages: pages.map(p => p.id), created: new Date().toISOString(), deleted: false, dirty: true, rev: 1 });
  return id;
}

// Quaderno .goodnotes: tratti e testo restano modificabili, la carta o il PDF di sfondo arriva com'è.
async function importGoodnotes(z, title, fold = folder === SHARED ? '' : folder) {
  const { pages: src, skipped } = await readGoodnotes(z);
  const id = uid(), files = [], blobs = new Map(), atts = new Map(), used = new Set(), created = new Date().toISOString();
  const addFile = (blob, f) => { const fid = uid(); blobs.set(fid, blob); files.push({ id: fid, size: blob.size, created, ...f }); return fid; };
  const bytesOf = async a => { used.add(a); return z.get('attachments/' + a)?.(); };
  // Sfondo: {pf, sizes} se è un PDF, {pic} se è un'immagine
  const background = a => {
    if (!atts.has(a)) atts.set(a, (async () => {
      const b = await bytesOf(a);
      if (!b) return {};
      if (String.fromCharCode(...b.subarray(0, 4)) !== '%PDF') return { pic: await picture(b) };
      const blob = new Blob([b], { type: 'application/pdf' }), sizes = await pdfPageSizes(blob);
      return { sizes, pf: addFile(blob, { kind: 'pdf', name: title + '.pdf' }) };
    })().catch(() => ({})));
    return atts.get(a);
  };
  const pages = [];
  let lost = skipped;
  for (const p of src) {
    const bg = p.bg ? await background(p.bg.att) : {}, size = bg.sizes?.[p.bg.n - 1];
    if (p.bg && !size && !bg.pic) lost++;
    // Senza PDF la pagina prende la misura che ha GoodNotes quando la esporta: 6/11 delle sue unità.
    const w = size?.w || r1(p.w * 6 / 11), h = size?.h || r1(p.h * 6 / 11), sx = w / p.w, sy = h / p.h, items = [];
    if (bg.pic) items.push({ ...bake(0, 0, w, h, uid(), c => c.drawImage(bg.pic, 0, 0, w, h), 2000), lock: true });
    for (const e of p.els) {
      if (e.k === 'ink' || e.k === 'text') { items.push(toItem(e, sx, sy, uid())); continue; }
      if (e.k === 'fill') {
        const xs = e.pts.map(q => q[0] * sx), ys = e.pts.map(q => q[1] * sy), x = Math.min(...xs), y = Math.min(...ys);
        const fw = Math.max(...xs) - x, fh = Math.max(...ys) - y;
        if (fw > 0 && fh > 0) items.push(bake(r1(x), r1(y), r1(fw) || 1, r1(fh) || 1, uid(), c => {
          c.globalAlpha = e.a; c.fillStyle = e.c; c.beginPath();
          xs.forEach((q, k) => c.lineTo(q - x, ys[k] - y));
          c.fill();
        }, 600));
        continue;
      }
      const b = await bytesOf(e.att), pic = b && await picture(b).catch(() => null);
      if (!pic || !(e.w > 0 && e.h > 0)) { lost++; continue; }
      const iw = e.w * sx, ih = e.h * sy, co = Math.abs(Math.cos(e.a)), si = Math.abs(Math.sin(e.a)), bw = iw * co + ih * si, bh = iw * si + ih * co;
      items.push(bake(r1(e.cx * sx - bw / 2), r1(e.cy * sy - bh / 2), r1(bw), r1(bh), uid(), c => {
        c.translate(bw / 2, bh / 2); c.rotate(e.a); c.drawImage(pic, -iw / 2, -ih / 2, iw, ih);
      }));
    }
    pages.push({ id: uid(), nb: id, bg: size ? 'pdf' : 'blank', pp: size ? p.bg.n - 1 : null, ...(size && { pf: bg.pf }), w, h, items, deleted: false, dirty: true, rev: 1 });
  }
  // Registrazioni: allegati che nessuna pagina usa e che sono audio
  for (const k of z.keys()) {
    if (!k.startsWith('attachments/') || used.has(k.slice(12))) continue;
    const b = await z.get(k)(), head = String.fromCharCode(...b.subarray(0, 12)), mp3 = head.startsWith('ID3') || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && b[1] !== 0xff && (b[1] & 6) === 2);
    if (!/^.{4}ftyp(M4A|mp4|isom)/s.test(head) && !mp3) continue;
    const mime = mp3 ? 'audio/mpeg' : 'audio/mp4', n = files.filter(f => f.kind === 'audio').length + 1;
    addFile(new Blob([b], { type: mime }), { kind: 'audio', mime, name: `Registrazione ${n}.${mp3 ? 'mp3' : 'm4a'}` });
  }
  for (const [fid, blob] of blobs) await db.put('files', blob, fid);
  await db.putMany('pages', pages);
  await db.put('notebooks', { id, title, folder: fold, paper: 'blank', pdf: false, files, pages: pages.map(p => p.id), created, deleted: false, dirty: true, rev: 1 });
  for (const f of files) await sync.queueUpload(id, f.id, f.name); // dopo il quaderno: la sync scarta i file di un quaderno che non trova
  return { id, lost, audio: files.filter(f => f.kind === 'audio').length };
}

const r1 = n => Math.round(n * 10) / 10;

// Export o backup di GoodNotes (o qualsiasi zip): un quaderno per file, nella cartella che aveva nello zip.
async function importZip(file, ids, errors, count) {
  const z = await unzip(file);
  const goodnotes = async (zip, title, dir) => {
    const { id, lost, audio } = await importGoodnotes(zip, title, dir);
    ids.push(id);
    count.audio += audio;
    if (lost) errors.push(`${title}: ${lost === 1 ? '1 elemento non importato' : lost + ' elementi non importati'}`);
  };
  if (z.has('index.notes.pb')) return goodnotes(z, titleOf(file.name)); // è un .goodnotes, qualunque estensione abbia
  const names = [...z.keys()].filter(k => !k.startsWith('__MACOSX/') && !/(^|\/)\._/.test(k) && /\.(pdf|goodnotes)$/i.test(k));
  if (!names.length) throw new Error('nessun PDF o quaderno GoodNotes dentro lo zip');
  const base = n => n.replace(/\.[^.]+$/, ''), isGn = n => /\.goodnotes$/i.test(n), both = new Set(names.filter(isGn).map(base));
  let n = 0;
  for (const name of names) {
    toast(`Importo ${++n} di ${names.length}…`, 120000);
    if (!isGn(name) && both.has(base(name))) continue; // backup in entrambi i formati: il PDF serve solo se l'altro non si legge
    const dir = name.split('/').slice(0, -1).pop() || titleOf(file.name), title = titleOf(name);
    const pdf = async k => ids.push(await importPdf(new Blob([await z.get(k)()], { type: 'application/pdf' }), title, dir));
    try {
      if (!isGn(name)) await pdf(name);
      else await goodnotes(await unzip(new Blob([await z.get(name)()])), title, dir);
    } catch (err) {
      const twin = isGn(name) && names.find(k => !isGn(k) && base(k) === base(name));
      if (twin) await pdf(twin).then(() => errors.push(`${title}: importato dal PDF, scrittura non modificabile`), e => errors.push(`${title}: ${e.message}`));
      else errors.push(`${title}: ${err.message}`);
    }
  }
}

// Copia .grafitenote: diventa un quaderno nuovo, quello che c'è già non si tocca.
async function importCopy(blob) {
  const { notebook, pages, blobs } = await unpackNotebook(blob, uid);
  for (const [fid, b] of blobs) await db.put('files', b, fid);
  await db.putMany('pages', pages);
  await db.put('notebooks', notebook);
  for (const f of notebook.files) await sync.queueUpload(notebook.id, f.id, f.name);
  sync.schedule(0);
  return notebook.id;
}

async function importFiles(files) {
  const ids = [], errors = [], count = { audio: 0 }, imgs = files.filter(f => f.type.startsWith('image/'));
  toast('Importo…', 120000);
  for (const f of files) {
    if (f.type.startsWith('image/')) continue;
    try {
      if (/\.grafitenote$/i.test(f.name)) ids.push(await importCopy(f));
      else if (/\.(zip|goodnotes)$/i.test(f.name) || f.type.includes('zip')) await importZip(f, ids, errors, count);
      else ids.push(await importPdf(await toPdf(f), titleOf(f.name)));
    } catch (err) { errors.push(`${f.name}: ${err.message}`); }
  }
  try { if (imgs.length) ids.push(await importImages(imgs)); } catch (err) { errors.push('Immagini: ' + err.message); }
  if (ids.length) sync.schedule(0);
  const done = ids.length > 1 ? `Importati ${ids.length} quaderni` : ids.length ? 'Importato' : 'Niente da importare';
  if (count.audio) toast(`${done}, con ${count.audio === 1 ? '1 registrazione' : count.audio + ' registrazioni'}: aprile dalla graffetta nel quaderno`, 8000);
  else toast(done, 2500);
  if (errors.length) alert('Da controllare:\n\n' + errors.join('\n')); // resta finché non lo leggi, a differenza del toast
  if (ids.length > 1) saveToDrive(); // con uno solo si apre, e si salva tornando alla libreria
  if (ids.length === 1) location.hash = '#/nb/' + ids[0];
  else renderLib();
}

$('#grid').addEventListener('click', async e => {
  const b = e.target.closest('.more');
  if (!b) return;
  if (b.dataset.folder) return folderMenu(b, b.dataset.folder);
  const n = await db.get('notebooks', b.dataset.id);
  if (theirs(n)) {
    return menu(b, [
      ['Rinomina', () => { const t = prompt('Nuovo nome (cambia anche per chi lo ha condiviso)', n.title); if (t?.trim()) saveNb({ ...n, title: t.trim() }); }],
      ['Esporta PDF', () => editor.exportNotebook(n).catch(err => toast('Export non riuscito: ' + err.message))],
      ['Esci dalla condivisione', async () => {
        if (!confirm(`Togliere "${n.title}" dai tuoi quaderni? Resta a chi lo ha condiviso.`)) return;
        try { await sync.unshare(n.id, me); await sync.purgeLocal(n); renderLib(); } catch (err) { toast(err.message); }
      }],
    ]);
  }
  menu(b, [
    ['Rinomina', () => { const t = prompt('Nuovo nome', n.title); if (t?.trim()) saveNb({ ...n, title: t.trim() }); }],
    ['Sposta in cartella…', () => moveMenu(b, n)],
    ['Esporta copia modificabile', () => exportCopy(n).catch(err => toast('Copia non riuscita: ' + err.message, 6000))],
    ['Condividi…', () => openShare(n)],
    ['Esporta PDF', () => editor.exportNotebook(n).catch(err => toast('Export non riuscito: ' + err.message))],
    ['Elimina', async () => {
      if (!confirm(`Eliminare "${n.title}"? Sparisce anche dagli altri dispositivi.`)) return;
      // shortcut: il PDF originale resta nello storage Supabase; da pulire a mano se lo spazio diventa un problema
      for (const p of await db.pagesOf(n.id)) await db.put('pages', { ...p, items: [], deleted: true, dirty: true, rev: (p.rev || 0) + 1 });
      saveNb({ ...n, deleted: true });
    }],
  ]);
});

let searchTimer;
$('#search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(renderLib, 200); });
$('#btn-import').onclick = () => $('#file-import').click();
$('#file-import').onchange = e => {
  const fs = [...e.target.files];
  e.target.value = '';
  if (fs.length) importFiles(fs);
};

// ---------- condivisione ----------

let shareNb = null;
async function openShare(n) {
  if (!(await sync.user().catch(() => null))) return toast('Per condividere serve l\'accesso (pulsante Accedi)');
  shareNb = n;
  $('#sharenb-form').reset();
  $('#sharenb-list').innerHTML = '';
  $('#dlg-sharenb').showModal();
  refreshShares();
}

async function refreshShares(msg = '') {
  $('#sharenb-status').textContent = msg || `Chi riceve "${shareNb.title}" lo vede e lo modifica con il suo account GrafiteNote.`;
  try {
    const list = await sync.sharesOf(shareNb.id);
    $('#sharenb-list').innerHTML = list.map(s => `<li>${esc(s.email)}${s.accepted ? '' : ' (in attesa)'} <button type="button" data-u="${s.user_id}">Togli</button></li>`).join('');
  } catch (err) { if (!msg) $('#sharenb-status').textContent = err.message; }
}

$('#sharenb-list').addEventListener('click', async e => {
  const u = e.target.dataset.u;
  if (!u) return;
  try { await sync.unshare(shareNb.id, u); refreshShares('Condivisione tolta.'); } catch (err) { refreshShares(err.message); }
});

$('#sharenb-form').addEventListener('submit', async e => {
  if (e.submitter?.value === 'cancel') return;
  e.preventDefault();
  const email = String(new FormData(e.target).get('email')).trim();
  $('#sharenb-status').textContent = 'Condivido…';
  try {
    await sync.syncNow(); // il quaderno deve essere già sul server
    const cur = await db.get('notebooks', shareNb.id);
    if (cur?.dirty || cur?.pdfPending) throw new Error('Il quaderno non è ancora sincronizzato: riprova tra qualche secondo.');
    await sync.shareNotebook(shareNb.id, email);
    e.target.reset();
    refreshShares(`Invito mandato a ${email}: quando lo accetta trova il quaderno in "${SHARED}".`);
  } catch (err) { refreshShares(err.message); }
});

// Un quaderno condiviso entra nella libreria solo dopo che lo accetti.
async function refreshInvites() {
  const list = await sync.invites().catch(err => { console.warn(err); return []; });
  $('#invites').innerHTML = list.map(v => `<li><span><b>${esc(v.sender)}</b> vuole condividere con te "${esc(v.title)}"</span>
    <button data-a="no" data-id="${esc(v.nb)}">Rifiuta</button><button data-a="ok" data-id="${esc(v.nb)}" class="primary">Accetta</button></li>`).join('');
}
$('#invites').addEventListener('click', async e => {
  const { a, id } = e.target.dataset;
  if (!a) return;
  try {
    if (a === 'ok') await sync.acceptInvite(id);
    else await sync.unshare(id, (await sync.user()).id);
    toast(a === 'ok' ? `Accettato: tra poco lo trovi in "${SHARED}"` : 'Invito rifiutato');
  } catch (err) { toast(err.message, 6000); }
  refreshInvites();
});

$('#btn-new-folder').onclick = async () => { if (await createFolder()) renderLib(); };

$('#btn-new').onclick = () => {
  const dlg = $('#dlg-new');
  dlg.querySelector('[name=title]').value = 'Quaderno ' + new Date().toLocaleDateString('it-IT');
  dlg.showModal();
};
$('#dlg-new').addEventListener('close', () => {
  const dlg = $('#dlg-new');
  if (dlg.returnValue !== 'ok') return;
  const fd = new FormData(dlg.querySelector('form'));
  const size = fd.get('size') === 'land' ? [A4[1], A4[0]] : A4;
  createNotebook(fd.get('title').trim() || 'Quaderno', { bg: fd.get('paper'), pc: fd.get('pc') || '', holes: fd.get('holes') === 'on' }, size);
});
paperPicker($('#paper-options'));

// ---------- continuità tra iPad, Mac e PC ----------

const native = (method, args = {}) => window.Capacitor.nativePromise('Quaderno', method, args);
const SITE = 'https://fpetrali-code.github.io/quaderno/';
const DEVICE = /iPad/.test(navigator.userAgent) || (/Mac/.test(navigator.userAgent) && navigator.maxTouchPoints > 1) ? 'iPad' : /Mac/.test(navigator.userAgent) ? 'Mac' : /Windows/.test(navigator.userAgent) ? 'PC' : 'altro dispositivo';
if (!localStorage.getItem('gn-dev')) localStorage.setItem('gn-dev', uid());

editor.watchPlace(({ nb, page, title }) => {
  if (isNative) native('handoff', { url: `${SITE}#/nb/${nb}/${page}`, title }).catch(() => {}); // Handoff di Apple: l'icona nel Dock del Mac
  sync.setPlace({ nb, page, dev: localStorage.getItem('gn-dev'), name: DEVICE, at: Date.now() }).catch(() => {});
});

// "Continua da iPad: Fisica, pagina 3", se l'ultimo quaderno è stato aperto altrove nelle ultime 24 ore.
async function refreshResume() {
  const el = $('#resume'), p = await sync.getPlace().catch(() => null);
  const n = p && p.dev !== localStorage.getItem('gn-dev') && Date.now() - p.at < 864e5 && await db.get('notebooks', p.nb);
  el.hidden = !n || n.deleted;
  if (el.hidden) return;
  el.href = `#/nb/${n.id}/${p.page}`;
  const at = n.pages.indexOf(p.page) + 1;
  el.innerHTML = `<b>Continua da ${esc(p.name)}</b><span>${esc(n.title)}${at ? ', pagina ' + at : ''} · ${new Date(p.at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</span>`;
}

// L'app aperta con Handoff da un altro dispositivo.
async function takeHandoff() {
  const { url } = await native('takeHandoff').catch(() => ({}));
  const m = url?.match(/#\/nb\/[\w-]+(?:\/[\w-]+)?$/);
  if (m) location.hash = m[0];
}
if (isNative) { addEventListener('handoff', takeHandoff); takeHandoff(); }

// ---------- ricerca nella scrittura a mano ----------

// L'iPad legge le pagine scritte o cambiate mentre sei nella libreria; il testo arriva poi agli altri dispositivi.
let indexing = false;
async function indexInk() {
  if (!isNative || indexing) return;
  indexing = true;
  try {
    const signed = !!(await sync.user().catch(() => null));
    const live = new Set((await activeNotebooks()).map(n => n.id));
    const todo = (await db.all('pages')).filter(p => !p.deleted && p.txt == null && live.has(p.nb) && p.items.some(it => it.p && it.t !== 'shape')).map(p => p.id);
    for (const id of todo) {
      if ($('#lib').hidden || document.visibilityState !== 'visible') break;
      const p = await db.get('pages', id);
      if (p && !(signed && p.dirty)) await sync.saveText(p, await editor.readInk(p));
    }
  } catch (err) { console.warn('lettura della scrittura', err); } finally { indexing = false; }
}

// ---------- backup (iCloud, Google Drive, OneDrive) ----------

const packed = (n, pages) => packNotebook(n, pages, key => editor.blobOf(n, key));

async function exportCopy(n) {
  toast('Preparo la copia…', 10000);
  const file = await packed(n, await editor.pagesInOrder(n));
  toast('Copia pronta', 1500);
  deliverFile(file, safeName(n.title) + '.grafitenote');
}

async function forDrive(id) {
  const n = await db.get('notebooks', id);
  if (!n || n.deleted || theirs(n)) return null; // i quaderni condivisi li archivia chi li possiede
  const pages = await editor.pagesInOrder(n);
  return { n, text: describe(n, pages), files: async () => [['grafitenote', await packed(n, pages)], ['pdf', await editor.pdfOf(n, pages)]] };
}

// Salva mostrando l'avanzamento nelle Impostazioni. ids = null: solo i quaderni in coda.
let backupProgress = null;
async function runBackup(ids) {
  try {
    return await drive.save(ids, forDrive, p => { backupProgress = p; refreshBackup(); });
  } finally {
    backupProgress = null;
    refreshBackup();
  }
}

let driveWarned = false;
async function saveToDrive() {
  if (!await drive.status() || !navigator.onLine) return;
  me = (await sync.user().catch(() => null))?.id || null;
  await drive.queueNew((await activeNotebooks()).filter(n => !theirs(n)).map(n => n.id));
  const s = await drive.status();
  if (!s.pending) return;
  try {
    const { errors } = await runBackup(null);
    if (errors.length) toast(`${s.label}: ${errors[0]}`, 6000);
  } catch (err) {
    if (!driveWarned) toast(`${s.label}: ${err.message}. Ricollegalo da Impostazioni.`, 6000);
    driveWarned = true;
  }
}

let driveFiles = [];
async function refreshDrive(msg = '') {
  const s = await drive.status(), on = s && !s.expired;
  $('#drive-status').textContent = msg || (!s
    ? 'Scegli dove salvare: GrafiteNote crea una sua cartella e ci mette ogni quaderno in PDF e in copia modificabile. Non vede gli altri tuoi file.'
    : s.expired ? `L'accesso a ${s.label} è scaduto: ricollegalo per continuare a salvare.`
      : `Collegato a ${s.label}. I quaderni si salvano quando torni alla libreria.${s.last ? ' Ultimo salvataggio: ' + new Date(s.last).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }) + '.' : ''}`);
  $('#drive-connect').innerHTML = drive.available().filter(a => !on && (!s || a.kind === s.kind))
    .map(a => `<button type="button" class="primary" data-kind="${a.kind}">${s ? 'Ricollega' : 'Collega'} ${a.label}</button>`).join('');
  $('#drive-save').hidden = !on;
  $('#drive-restore').hidden = true;
  $('#drive-off').hidden = !s;
  $('#drive-list').innerHTML = '';
  if (!on) return;
  try {
    driveFiles = await drive.list();
    $('#drive-restore').hidden = !driveFiles.length;
    $('#drive-list').innerHTML = driveFiles.map((f, i) => `<li><span class="f-name"><b>${esc(f.name.replace(/ \[[0-9a-f]{8}\]\.grafitenote$/, ''))}</b><small>${new Date(f.date).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}</small></span><button type="button" data-i="${i}">Apri copia</button></li>`).join('')
      || '<li class="empty">Ancora vuoto. Tocca "Salva tutto ora" per la prima copia.</li>';
  } catch (err) { $('#drive-status').textContent = `${s.label}: ${err.message}`; }
}

$('#drive-close').onclick = () => $('#dlg-drive').close();
$('#drive-connect').onclick = async e => {
  const kind = e.target.dataset.kind;
  if (!kind) return;
  connectBackup(kind, t => { $('#drive-status').textContent = t; }, refreshDrive);
};
// Il primo salvataggio parte da solo: chi collega un servizio si aspetta che i quaderni ci finiscano.
async function connectBackup(kind, say, done) {
  try {
    const wait = drive.connect(kind); // apre la finestra: prima non ci devono essere attese
    say(drive.opensWindow(kind) ? 'Completa l\'accesso nella finestra che si è aperta…' : 'Collego…');
    await wait;
    driveWarned = false;
    await done();
    saveToDrive();
  } catch (err) { await done('Collegamento non riuscito: ' + err.message); }
}
// Il backup non deve dipendere dalla sincronizzazione, che può essere lenta o bloccata.
const SYNC_BEFORE_BACKUP_MS = 15000;
$('#drive-save').onclick = async () => {
  $('#drive-status').textContent = 'Salvo i quaderni…';
  try {
    // prima le novità degli altri dispositivi, per non salvare una versione vecchia
    await Promise.race([sync.syncNow(), new Promise(r => setTimeout(r, SYNC_BEFORE_BACKUP_MS))]);
    const { saved, errors } = await runBackup((await activeNotebooks()).map(n => n.id));
    await refreshDrive([saved === 1 ? '1 quaderno salvato.' : saved ? `${saved} quaderni salvati.` : errors.length ? '' : 'Era già tutto aggiornato.', ...errors].filter(Boolean).join(' '));
  } catch (err) { refreshDrive('Salvataggio non riuscito: ' + err.message); }
};
// Domanda prima di ripristinare: dice anche che cosa resta fuori e perché.
function restoreQuestion({ todo, present, deleted }) {
  return [
    `Ripristinare ${count(todo.length, 'quaderno', 'quaderni')} su questo dispositivo?`,
    present.length && `${count(present.length, 'quaderno c\'è già e non viene toccato', 'quaderni ci sono già e non vengono toccati')}.`,
    deleted.length && `${count(deleted.length, 'quaderno che avevi eliminato resta fuori: se lo rivuoi usa', 'quaderni che avevi eliminato restano fuori: se li rivuoi usa')} "Apri copia".`,
  ].filter(Boolean).join('\n\n');
}

// Una copia alla volta: se si interrompe, quelle già fatte restano e la prossima volta si riprende dalle altre.
async function restoreAll(files, onProgress) {
  const errors = [];
  let restored = 0;
  for (const [i, f] of files.entries()) {
    onProgress(i + 1);
    try {
      const id = await importCopy(await drive.read(f)), n = await db.get('notebooks', id);
      await drive.adopt(id, copyKey(f.name), describe(n, await editor.pagesInOrder(n)));
      restored++;
    } catch (err) {
      errors.push(`${f.name}: ${err.message}`);
      if (err.login || !navigator.onLine) break;
    }
  }
  return { restored, errors };
}

let restoring = false;
$('#drive-restore').onclick = async () => {
  if (restoring) return;
  restoring = true;
  const say = t => { $('#drive-status').textContent = t; };
  try {
    say('Controllo quali quaderni mancano…');
    const known = [...await db.all('notebooks'), ...await sync.cloudNotebooks()];
    const plan = planRestore(await drive.list(), known, await drive.restoredNames());
    if (!plan.todo.length) {
      return await refreshDrive(`Niente da ripristinare: ${count(plan.present.length, 'quaderno già presente', 'quaderni già presenti')}, ${count(plan.deleted.length, 'eliminato da te', 'eliminati da te')}.`);
    }
    if (!confirm(restoreQuestion(plan))) return await refreshDrive();
    const { restored, errors } = await restoreAll(plan.todo, n => say(`Ripristino ${n} di ${plan.todo.length}… Non chiudere l'app.`));
    await refreshDrive(`${count(restored, 'quaderno ripristinato', 'quaderni ripristinati')} su ${plan.todo.length}.`);
    if ($('#editor').hidden) renderLib();
    if (errors.length) alert('Non ripristinati:\n\n' + errors.join('\n'));
  } catch (err) {
    await refreshDrive('Ripristino non riuscito: ' + err.message);
  } finally { restoring = false; }
};

$('#drive-off').onclick = async () => {
  if (!confirm('Scollegare il backup? I file già salvati restano nel tuo account.')) return;
  await drive.disconnect();
  refreshDrive();
};
$('#drive-list').onclick = async e => {
  const f = driveFiles[e.target.dataset.i];
  if (!f) return;
  $('#drive-status').textContent = 'Scarico la copia…';
  try {
    const id = await importCopy(await drive.read(f));
    $('#dlg-drive').close();
    location.hash = '#/nb/' + id;
  } catch (err) { refreshDrive('Copia non aperta: ' + err.message); }
};

// ---------- account e stato sync ----------

const STATUS = {
  ok: 'Sincronizzato', syncing: 'Sincronizzo…', offline: 'Offline: sincronizzo appena torna la rete',
  signedout: 'Non collegato: le note restano solo qui', off: 'Solo su questo dispositivo', error: 'Errore di sincronizzazione',
};
sync.on((type, data) => {
  if (type === 'status') {
    const label = STATUS[data.s] + (data.msg ? ': ' + data.msg : '');
    document.querySelectorAll('.dot').forEach(d => { d.dataset.s = data.s; d.title = label; d.setAttribute('aria-label', label); });
  }
  if (type === 'pulled') $('#editor').hidden ? (renderLib(), refreshResume(), setTimeout(indexInk, 4000)) : editor.remoteChanged(data);
  if (type === 'warn') toast(data, 6000);
});

async function refreshAcct(msg = '') {
  const u = await sync.user().catch(() => null), conf = sync.configured();
  $('#acct-login').hidden = !conf || !!u;
  $('#acct-in').hidden = $('#acct-up').hidden = !conf || !!u;
  $('#acct-out').hidden = !u;
  $('#acct-status').textContent = msg || (!conf
    ? 'Sync non configurata: inserisci i dati del progetto Supabase in config.js (vedi README).'
    : u ? `Collegato come ${u.email}. ${STATUS[sync.status.s] || ''}` : 'Accedi con lo stesso account su iPad, Mac e PC per vedere gli stessi quaderni.');
  $('#acct-label').textContent = u ? 'Sync' : 'Accedi';
}

const AUTH_ERRORS = {
  invalid_credentials: 'Email o password sbagliata. Se non la ricordi, tocca "Password dimenticata?".',
  email_not_confirmed: 'Prima conferma l\'email: apri il link che hai ricevuto.',
  signup_disabled: 'Le iscrizioni sono chiuse: chiedi a chi gestisce GrafiteNote.',
  email_address_not_authorized: 'Non riesco a mandare email a questo indirizzo: chiedi a chi gestisce GrafiteNote.',
  over_email_send_rate_limit: 'Troppe email in poco tempo: riprova tra un\'ora.',
};

$('#btn-account').onclick = () => { refreshAcct(); $('#dlg-account').showModal(); };
// Invio accede: da solo attiverebbe il primo pulsante del modulo.
$('#acct-login').addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('input')) { e.preventDefault(); $('#acct-in').click(); }
});
$('#acct-form').addEventListener('submit', async e => {
  const v = e.submitter?.value;
  if (v === 'cancel') return;
  e.preventDefault();
  if (v === 'forgot' && !(e.target.email.value.trim() && e.target.email.checkValidity())) {
    e.target.email.focus();
    return refreshAcct('Scrivi la tua email, poi tocca di nuovo "Password dimenticata?".');
  }
  const fd = new FormData(e.target), email = String(fd.get('email')).trim(), pw = String(fd.get('password'));
  try {
    if (v === 'in') await sync.signIn(email, pw);
    if (v === 'up' && !(await sync.signUp(email, pw))) return refreshAcct('Ti è arrivata una mail di conferma: apri il link, poi torna qui e premi Accedi.');
    if (v === 'forgot') {
      await sync.forgotPassword(email);
      return refreshAcct('Se questa email è registrata, tra poco arriva un link per scegliere una nuova password. Controlla anche la posta indesiderata.');
    }
    if (v === 'out') await sync.signOut();
    await refreshAcct();
    refreshInvites();
    if (v !== 'out') $('#dlg-account').close();
  } catch (err) {
    refreshAcct(AUTH_ERRORS[err.code] || err.message);
  }
});

// ---------- impostazioni ----------

const count = (n, one, many) => `${n.toLocaleString('it-IT')} ${n === 1 ? one : many}`;
const size = mb => (mb >= 1000 ? `${(mb / 1024).toLocaleString('it-IT', { maximumFractionDigits: 2 })} GB` : `${Number(mb).toLocaleString('it-IT', { maximumFractionDigits: 1 })} MB`);
const when = ms => new Date(ms).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });

// Nell'app iPad versione e build vengono da Apple; sul sito dal nome della cache, che cambia a ogni pubblicazione.
async function version() {
  if (isNative) {
    const v = await window.Capacitor.nativePromise('Quaderno', 'appInfo', {});
    return `App ${v.version}, build ${v.build}`;
  }
  const v = Math.max(...(await caches.keys()).map(k => +k.match(/^quaderno-v(\d+)$/)?.[1] || 0));
  return v > 0 ? `Sito, versione ${v}` : 'Sito';
}

async function refreshSettings() {
  const put = (id, t) => { $(id).textContent = t; };
  const u = await sync.user().catch(() => null), s = sync.status, synced = +localStorage.getItem('gn-synced');
  put('#set-acct', u ? u.email : 'Nessun account collegato');
  put('#set-status', STATUS[s.s] + (s.msg ? ': ' + s.msg : '') + (u && synced ? `. Ultima sincronizzazione completa: ${when(synced)}` : ''));
  put('#set-acct-btn', u ? 'Gestisci' : 'Accedi');
  $('#set-sync').checked = sync.syncOn();
  $('#set-files').checked = sync.filesOn();
  $('#set-files').disabled = !sync.syncOn();
  $('#set-now').disabled = !u || !sync.syncOn() || s.s === 'syncing';
  const w = await sync.pending();
  put('#set-pending', w.notebooks + w.pages + w.files
    ? [w.notebooks && count(w.notebooks, 'quaderno', 'quaderni'), w.pages && count(w.pages, 'pagina', 'pagine'), w.files && count(w.files, 'file', 'file')].filter(Boolean).join(', ')
    : 'Niente');
}

// Dati che non cambiano a ogni giro di sincronizzazione: si leggono all'apertura.
async function refreshInfo() {
  const put = (id, p) => { $(id).textContent = '…'; p.then(t => { $(id).textContent = t; }, () => { $(id).textContent = 'Non disponibile'; }); };
  put('#set-version', version());
  refreshBackup();
  put('#set-local', (async () => {
    const nbs = await activeNotebooks(), ids = new Set(nbs.map(n => n.id));
    const pages = (await db.all('pages')).filter(p => !p.deleted && ids.has(p.nb)).length, used = (await navigator.storage?.estimate?.())?.usage;
    return `${count(nbs.length, 'quaderno', 'quaderni')}, ${count(pages, 'pagina', 'pagine')}${used ? ', circa ' + size(used / 1048576) : ''}`;
  })());
  put('#set-cloud', sync.usage().then(c => (c ? `File: ${size(c.files_mb)} su ${size(c.files_max)}. Note: ${size(c.notes_mb)} su ${size(c.notes_max)}.`
    : navigator.onLine ? 'Accedi per vederlo.' : 'Sei offline.')));
}

// Una riga per servizio. Se ne usa uno alla volta: collegarne un altro sposta lì i prossimi salvataggi.
let backupStatus = null;
async function refreshBackup(msg = '') {
  backupStatus = await drive.status();
  $('#set-backup').innerHTML = drive.available().map(a => {
    const used = backupStatus?.kind === a.kind;
    const label = !used ? 'Collega' : backupStatus.expired ? 'Ricollega' : 'Gestisci';
    return `<li><span class="f-name">${esc(a.label)}<small>${esc(used ? backupSummary(backupStatus, backupProgress, when) : a.about)}</small></span><button data-kind="${a.kind}" aria-label="${label} ${esc(a.label)}">${label}</button></li>`;
  }).join('') || '<li><span class="f-name">Nessun servizio disponibile in questa versione</span></li>';
  $('#set-backup-msg').textContent = msg;
  $('#set-backup-msg').hidden = !msg;
}
$('#set-backup').onclick = e => {
  const kind = e.target.dataset.kind, current = backupStatus;
  if (!kind) return;
  if (current?.kind === kind && !current.expired) { $('#dlg-drive').showModal(); refreshDrive(); return; }
  if (current && current.kind !== kind && !confirm(`Spostare il backup da ${current.label} a un altro servizio? I file già salvati in ${current.label} restano lì.`)) return;
  connectBackup(kind, refreshBackup, refreshBackup);
};

$('#btn-settings').onclick = () => { refreshSettings(); refreshInfo(); $('#dlg-settings').showModal(); };
$('#set-close').onclick = () => $('#dlg-settings').close();
$('#set-acct-btn').onclick = () => $('#btn-account').click();
for (const d of ['#dlg-account', '#dlg-drive']) $(d).addEventListener('close', () => { if ($('#dlg-settings').open) { refreshSettings(); refreshInfo(); } });
sync.on(type => { if (type === 'status' && $('#dlg-settings').open) refreshSettings(); });
for (const [id, key] of [['#set-sync', 'gn-sync'], ['#set-files', 'gn-sync-files']]) {
  $(id).onchange = e => { localStorage.setItem(key, e.target.checked ? 'on' : 'off'); refreshSettings(); sync.schedule(0); };
}
$('#set-now').onclick = async () => { await sync.syncNow(); refreshInfo(); };
$('#set-copy').onclick = async () => {
  const text = [`GrafiteNote: ${$('#set-version').textContent}`, `Dispositivo: ${DEVICE}, ${navigator.userAgent}`,
    `Sincronizzazione: ${$('#set-status').textContent}`, `Cloud: quaderni ${sync.syncOn() ? 'sì' : 'no'}, file ${sync.filesOn() ? 'sì' : 'no'}`,
    `Da caricare: ${$('#set-pending').textContent}`, `Backup: ${backupStatus ? `${backupStatus.label}. ${backupSummary(backupStatus, backupProgress, when)}` : 'non collegato'}`,
    `Sul dispositivo: ${$('#set-local').textContent}`, `Nel cloud: ${$('#set-cloud').textContent}`].join('\n');
  navigator.clipboard.writeText(text).then(() => $('#set-copy').textContent = 'Copiato', () => $('#set-copy').textContent = 'Non riuscito');
  setTimeout(() => { $('#set-copy').textContent = 'Copia'; }, 2500);
};
$('#set-update').hidden = isNative || !('serviceWorker' in navigator);
$('#set-update').onclick = async () => {
  const b = $('#set-update'), say = t => { b.textContent = t; };
  say('Controllo…');
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    await reg.update();
    const next = reg.installing || reg.waiting;
    if (!next) return say('Già aggiornata');
    say('Aggiorno…');
    next.addEventListener('statechange', () => { if (next.state === 'activated') location.reload(); if (next.state === 'redundant') say('Riprova'); });
  } catch { say('Riprova'); }
};

// ---------- avvio ----------

navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
setInterval(() => document.visibilityState === 'visible' && sync.schedule(0), 15000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { sync.schedule(0); if ($('#editor').hidden) { refreshResume(); refreshInvites(); } } });
addEventListener('online', () => sync.schedule(0));
addEventListener('hashchange', route);
// Il recupero avviato dal pannello di Supabase torna sulla pagina principale.
if (/[#&]type=recovery(&|$)/.test(location.hash)) location.replace('reset.html' + location.hash);
route();
refreshAcct();
sync.schedule(0);
