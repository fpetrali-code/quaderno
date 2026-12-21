// Libreria dei quaderni, cartelle, account e avvio dell'app.
import * as db from './db.js';
import * as sync from './sync.js';
import * as editor from './editor.js';
import { uid, A4, PAPERS } from './ink.js';
import { pdfPageSizes } from './pdfdoc.js';
import { $, esc, menu, toast } from './ui.js';

let folder = '';
const COVERS = ['#1e3a5f', '#7c2d12', '#14532d', '#4c1d95', '#831843', '#134e4a', '#713f12', '#334155'];
const cover = id => COVERS[parseInt(id.slice(0, 2), 16) % COVERS.length];

async function route() {
  const m = location.hash.match(/^#\/nb\/([\w-]+)/);
  if (m) {
    show('editor'); // prima di aprire: l'editor misura la larghezza disponibile
    if (await editor.openNotebook(m[1])) return;
    location.hash = '';
    return;
  }
  folder = decodeURIComponent(location.hash.match(/^#\/f\/(.+)/)?.[1] || '');
  editor.close();
  show('lib');
  renderLib();
}

function show(v) {
  $('#lib').hidden = v !== 'lib';
  $('#editor').hidden = v !== 'editor';
}

async function renderLib() {
  const q = $('#search').value.trim().toLowerCase();
  const all = (await db.all('notebooks')).filter(n => !n.deleted).sort((a, b) => (b.created || '').localeCompare(a.created || ''));
  let html = '', list;
  if (q) list = all.filter(n => n.title.toLowerCase().includes(q));
  else {
    list = all.filter(n => (n.folder || '') === folder);
    if (!folder) {
      const folders = [...new Set(all.map(n => n.folder).filter(Boolean))].sort((a, b) => a.localeCompare(b));
      html += folders.map(f => {
        const count = all.filter(n => n.folder === f).length;
        return `<a class="card" href="#/f/${encodeURIComponent(f)}"><div class="cover folder-cover"></div><div class="meta"><b>${esc(f)}</b><small>${count} ${count === 1 ? 'quaderno' : 'quaderni'}</small></div></a>`;
      }).join('');
    }
  }
  html += list.map(n => `<div class="card">
    <a class="cover" href="#/nb/${n.id}" style="--c:${cover(n.id)}"><span>${esc(n.title)}</span></a>
    <div class="meta"><b>${esc(n.title)}</b><small>${n.pages.length} ${n.pages.length === 1 ? 'pagina' : 'pagine'}${n.pdf ? ' · PDF' : ''}${q && n.folder ? ' · ' + esc(n.folder) : ''}</small></div>
    <button class="more" data-id="${n.id}" aria-label="Opzioni per ${esc(n.title)}">⋯</button></div>`).join('');
  $('#grid').innerHTML = html || `<p class="empty">${q ? 'Nessun quaderno trovato.' : 'Nessun quaderno. Crea il primo con "Nuovo" o importa un PDF.'}</p>`;
  $('#crumbs').innerHTML = folder && !q ? `<a href="#">Quaderni</a> › ${esc(folder)}` : '';
}

async function saveNb(n) {
  n.dirty = true;
  n.rev = (n.rev || 0) + 1;
  await db.put('notebooks', n);
  sync.schedule();
  renderLib();
}

async function createNotebook(title, paper, [w, h]) {
  const id = uid();
  const p = { id: uid(), nb: id, bg: paper, pp: null, w, h, items: [], deleted: false, dirty: true, rev: 1 };
  const n = { id, title, folder, paper, pdf: false, pages: [p.id], created: new Date().toISOString(), deleted: false, dirty: true, rev: 1 };
  await db.put('pages', p);
  await db.put('notebooks', n);
  sync.schedule();
  location.hash = '#/nb/' + id;
}

async function importPdf(file) {
  const blob = new Blob([await file.arrayBuffer()], { type: 'application/pdf' });
  const sizes = await pdfPageSizes(blob);
  const id = uid();
  const pages = sizes.map((s, i) => ({ id: uid(), nb: id, bg: 'pdf', pp: i, w: s.w, h: s.h, items: [], deleted: false, dirty: true, rev: 1 }));
  const n = {
    id, title: file.name.replace(/\.pdf$/i, ''), folder, paper: 'blank', pdf: true, pdfPending: true,
    pages: pages.map(p => p.id), created: new Date().toISOString(), deleted: false, dirty: true, rev: 1,
  };
  await db.put('files', blob, id);
  await db.putMany('pages', pages);
  await db.put('notebooks', n);
  sync.schedule(0);
  toast(`Importate ${pages.length} pagine`);
  location.hash = '#/nb/' + id;
}

$('#grid').addEventListener('click', async e => {
  const b = e.target.closest('.more');
  if (!b) return;
  const n = await db.get('notebooks', b.dataset.id);
  menu(b, [
    ['Rinomina', () => { const t = prompt('Nuovo nome', n.title); if (t?.trim()) saveNb({ ...n, title: t.trim() }); }],
    ['Sposta in cartella', () => { const f = prompt('Nome della cartella (lascia vuoto per toglierlo dalla cartella)', n.folder || ''); if (f !== null) saveNb({ ...n, folder: f.trim() }); }],
    ['Esporta PDF', () => editor.exportNotebook(n).catch(err => toast('Export non riuscito: ' + err.message))],
    ['Elimina', async () => {
      if (!confirm(`Eliminare "${n.title}"? Sparisce anche dagli altri dispositivi.`)) return;
      // shortcut: il PDF originale resta nello storage Supabase; da pulire a mano se lo spazio diventa un problema
      for (const p of await db.pagesOf(n.id)) await db.put('pages', { ...p, items: [], deleted: true, dirty: true, rev: (p.rev || 0) + 1 });
      saveNb({ ...n, deleted: true });
    }],
  ]);
});

$('#search').addEventListener('input', renderLib);
$('#btn-import').onclick = () => $('#file-pdf').click();
$('#file-pdf').onchange = async e => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  toast('Importo il PDF…', 30000);
  try { await importPdf(f); } catch (err) { toast('PDF non leggibile: ' + err.message); }
};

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
  createNotebook(fd.get('title').trim() || 'Quaderno', fd.get('paper'), size);
});
$('#paper-options').innerHTML = Object.entries(PAPERS).map(([k, label], i) =>
  `<label class="paper-opt"><input type="radio" name="paper" value="${k}"${i === 1 ? ' checked' : ''}><span class="paper-prev p-${k}"></span>${label}</label>`).join('');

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
  if (type === 'pulled') $('#editor').hidden ? renderLib() : editor.remoteChanged(data);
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

$('#btn-account').onclick = () => { refreshAcct(); $('#dlg-account').showModal(); };
$('#acct-form').addEventListener('submit', async e => {
  const v = e.submitter?.value;
  if (v === 'cancel') return;
  e.preventDefault();
  const fd = new FormData(e.target), email = String(fd.get('email')).trim(), pw = String(fd.get('password'));
  try {
    if (v === 'in') await sync.signIn(email, pw);
    if (v === 'up' && !(await sync.signUp(email, pw))) return refreshAcct('Ti è arrivata una mail di conferma: apri il link, poi torna qui e premi Accedi.');
    if (v === 'out') await sync.signOut();
    await refreshAcct();
    if (v !== 'out') $('#dlg-account').close();
  } catch (err) {
    refreshAcct(err.message);
  }
});

// ---------- avvio ----------

navigator.storage?.persist?.();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js');
setInterval(() => document.visibilityState === 'visible' && sync.schedule(0), 15000);
document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && sync.schedule(0));
addEventListener('online', () => sync.schedule(0));
addEventListener('hashchange', route);
route();
refreshAcct();
sync.schedule(0);
