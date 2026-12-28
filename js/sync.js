// Sync tra i dispositivi attraverso il OneDrive dell'utente: ogni quaderno e ogni pagina è un piccolo file JSON in
// Apps/GrafiteNote/sync/note, i file (PDF, audio, allegati) stanno in sync/file. Nessun server nostro.
// In locale una riga modificata ha dirty=true e un contatore rev; `at` è la data della modifica, `tag` la versione
// del file su OneDrive che corrisponde alla riga, `soft` segna che è cambiato solo il testo letto dalla scrittura.
// shortcut: vince l'ultima scrittura per pagina intera; se due dispositivi modificano la stessa pagina nello stesso
// momento resta l'ultima (l'altra è nella cronologia versioni di OneDrive). Basta finché scrivi da un dispositivo alla volta.
import * as db from './db.js';
import * as drive from './drive.js';
import { cleanPage, cleanNotebook } from './ink.js';
import { fileOf, strip, dateOf, nextDate, afterPush, compare, plan } from './merge.js';
import { fetchOld } from './legacy.js';

const { remote } = drive;
let busy = false, again = false, timer = null;
const listeners = new Set();
export const on = fn => listeners.add(fn);
const emit = (type, data) => listeners.forEach(fn => fn(type, data));

export let status = { s: 'off' };
function setStatus(s, msg = '') { status = { s, msg }; emit('status', status); }

// Scelte di questo dispositivo, nelle Impostazioni.
export const syncOn = () => localStorage.getItem('gn-sync') !== 'off';
export const filesOn = () => localStorage.getItem('gn-sync-files') !== 'off';

const asJson = o => new Blob([JSON.stringify(o)], { type: 'application/json' });

// Collegato a OneDrive e con l'accesso ancora valido.
export async function connected() {
  const d = await drive.status();
  return !!d && d.kind === 'microsoft' && !d.expired;
}

// ---------- giro di sync ----------

export function schedule(ms = 2500) {
  clearTimeout(timer);
  timer = setTimeout(run, ms);
}

// Errori che fermano tutto; gli altri riguardano una sola riga o un solo file.
const fatal = e => e.login || e.status === 507 || e instanceof TypeError || !navigator.onLine;
const FULL_MS = 10 * 60 * 1000; // ogni tanto l'elenco si rilegge comunque, se un avviso si è perso
let listedAt = 0, seen = null, filesChecked = false, textWaiting = false;

async function run() {
  if (busy) { again = true; return; }
  const d = await drive.status();
  if (!syncOn()) return setStatus('off');
  if (d?.kind !== 'microsoft') return setStatus('signedout');
  if (d.expired) return setStatus('login');
  if (!navigator.onLine) return setStatus('offline');
  busy = true;
  setStatus('syncing');
  try {
    if (await db.get('meta', 'syncAccount') !== d.account) await startAccount(d.account);
    rowError = '';
    const head = await remote.tag('segno.json'); // cambia ogni volta che un dispositivo salva
    let changed = [], push = new Set();
    if (!head || head !== seen || Date.now() - listedAt > FULL_MS || textWaiting) {
      textWaiting = false;
      ({ changed, push } = await pull());
      seen = head;
      listedAt = Date.now();
    }
    if (changed.length) emit('pulled', changed);
    await pushFiles();
    if (await pushRows(push)) {
      const now = await remote.tag('segno.json'), mine = await remote.put('segno.json', asJson({ at: new Date().toISOString() }));
      if (now === seen) seen = mine; // se intanto ha salvato un altro, al prossimo giro si rilegge
    }
    if (rowError) setStatus('error', 'alcune pagine o quaderni restano su questo dispositivo: ' + rowError);
    else if (fileError) setStatus('error', `quaderni aggiornati, ma non tutti i file (audio, PDF, allegati): ${fileError}`);
    else if (!again) {
      localStorage.setItem('gn-synced', Date.now());
      setStatus('ok');
    }
  } catch (e) {
    console.error(e);
    if (e.login) setStatus('login');
    else if (!navigator.onLine) setStatus('offline');
    else setStatus('error', e.status === 507 ? 'lo spazio di OneDrive è finito' : e.message || String(e));
  } finally {
    busy = false;
    if (again) { again = false; schedule(500); }
  }
}

// Primo giro con questo account: niente di quello che c'è qui risulta ancora su OneDrive.
async function startAccount(account) {
  for (const { store, row } of await localRows()) if (row.tag) await db.update(store, row.id, cur => cur && { ...cur, tag: undefined });
  seen = null;
  filesChecked = false;
  await db.put('meta', account, 'syncAccount');
}

async function localRows() {
  const out = [];
  for (const store of ['pages', 'notebooks']) for (const row of await db.all(store)) out.push({ store, row });
  return out;
}

// Più richieste insieme; al primo errore si ferma. Nei giri lunghi dice a che punto è.
async function each(items, what, fn) {
  const it = items.values(), many = items.length > 20;
  let done = 0, stop = false;
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (const x of it) {
      if (stop) return;
      try { await fn(x); } catch (e) { stop = true; throw e; }
      if (many && ++done % 10 === 0) setStatus('syncing', `${what} ${done} di ${items.length}`);
    }
  }));
}

let rowError = '';
async function pull() {
  const list = await remote.list('note'), { read, missing } = plan(await localRows(), list), changed = [];
  await each(read, 'ricevo', async name => {
    const store = name[0] === 'q' ? 'notebooks' : 'pages', { tag, url } = list.get(name);
    let row;
    try {
      const blob = await remote.read('note/' + name, url);
      if (!blob) return;
      row = JSON.parse(await blob.text());
      if (fileOf(store, row.id) !== name) throw new Error('contenuto inatteso');
      row = store === 'notebooks' ? cleanNotebook(row) : cleanPage(row);
    } catch (e) {
      if (fatal(e)) throw e;
      console.error(name, e);
      rowError = `${name} non leggibile`;
      return;
    }
    let next = null;
    await db.update(store, row.id, cur => {
      const act = compare(cur, row);
      if (act === 'take') return (next = { ...row, tag, dirty: false, ...(cur?.pdfPending && { pdfPending: true }), ...(cur?.owner && { owner: cur.owner }) });
      if (act === 'push') { missing.add(name); return null; }
      return { ...cur, tag };
    });
    if (next) changed.push({ store, row: next });
  });
  return { changed, push: missing };
}

// Prima le pagine e poi i quaderni: chi legge non trova un quaderno senza le sue pagine.
async function pushRows(also) {
  let sent = false;
  for (const store of ['pages', 'notebooks']) {
    const rows = (await db.all(store)).filter(r => r.dirty || r.soft || also.has(fileOf(store, r.id)));
    await each(rows, 'invio', async r => {
      const at = r.dirty || r.soft || !dateOf(r) ? nextDate(dateOf(r)) : dateOf(r);
      try {
        const tag = await remote.put('note/' + fileOf(store, r.id), asJson({ ...strip(r), at }));
        await db.update(store, r.id, cur => afterPush(cur, r, { at, tag }));
        sent = true;
      } catch (e) {
        if (fatal(e)) throw e;
        console.error(e);
        rowError = e.message;
      }
    });
  }
  return sent;
}

// ---------- file: PDF di origine, audio, allegati ----------

// Un file rifiutato non deve fermare quaderni e pagine: resta in coda e si riprova più tardi.
const RETRY_FILES_MS = 10 * 60 * 1000;
let filesBlockedUntil = 0, fileError = '';

const filesOf = n => [...(n.pdf ? [['', n.title]] : []), ...(n.files || []).map(f => [f.id, f.name])];

async function pushFiles() {
  if (!filesOn()) { fileError = ''; return; } // restano in coda
  if (Date.now() < filesBlockedUntil) return;
  fileError = '';
  try {
    if (!filesChecked) await queueMissing();
    await uploadQueued();
  } catch (e) {
    if (e.login) throw e;
    console.error(e);
    fileError = e.status === 507 ? 'lo spazio di OneDrive è finito' : e.message || String(e);
  }
  if (fileError) filesBlockedUntil = Date.now() + RETRY_FILES_MS;
}

// A ogni avvio: in coda i file che su OneDrive non ci sono.
async function queueMissing() {
  const there = await remote.list('file');
  for (const n of (await db.all('notebooks')).filter(x => !x.deleted)) {
    for (const [key, name] of filesOf(n)) {
      if (there.has(key || n.id)) continue;
      if (key) await db.put('files', { nb: n.id, name }, 'up:' + key);
      else await db.update('notebooks', n.id, cur => cur && { ...cur, pdfPending: true });
    }
  }
  filesChecked = true;
}

const FILES_MS = 60000; // poi tocca a quaderni e pagine, e i file rimasti vanno al giro dopo
async function uploadQueued() {
  const until = Date.now() + FILES_MS;
  const nbs = new Map((await db.all('notebooks')).map(n => [n.id, n])), jobs = [];
  let lost = 0;
  for (const n of nbs.values()) if (n.pdfPending && !n.deleted) jobs.push({ n, key: '', name: n.title });
  for (const k of (await db.keys('files')).filter(k => String(k).startsWith('up:'))) {
    const mark = await db.get('files', k), n = nbs.get(mark.nb);
    if (!n || n.deleted) await db.del('files', k);
    else jobs.push({ n, key: k.slice(3), name: mark.name || 'file' });
  }
  await each(jobs, 'invio file', async ({ n, key, name }) => {
    if (Date.now() > until) { again = true; return; }
    const id = key || n.id;
    let blob = await db.get('files', id);
    if (!blob) {
      blob = await fetchOld(n, key).catch(() => null);
      if (blob) await db.put('files', blob, id);
      else if (!await remote.tag('file/' + id)) { lost++; return; } // può averlo un altro dispositivo: resta in coda
    }
    try {
      if (blob) await remote.put('file/' + id, blob);
      if (key) await db.del('files', 'up:' + key);
      else await db.update('notebooks', n.id, cur => cur && { ...cur, pdfPending: false });
    } catch (e) {
      if (fatal(e)) throw e;
      fileError = `"${name}": ${e.message}`;
    }
  });
  if (lost) fileError = `${lost === 1 ? '1 file non è' : lost + ' file non sono'} né qui né su OneDrive. Apri GrafiteNote sul dispositivo dove li hai aggiunti`;
}

// File da caricare alla prossima sync (il file vero è già in 'files' con chiave fid).
export async function queueUpload(nbId, fid, name) {
  await db.put('files', { nb: nbId, name }, 'up:' + fid);
  filesBlockedUntil = 0;
  schedule(0);
}

// key: '' = PDF di origine, altrimenti id del file.
export async function fetchFile(n, key) {
  const id = key || n.id;
  const blob = (await connected() && await remote.read('file/' + id).catch(e => { console.warn(e); return null; })) || await fetchOld(n, key);
  if (!blob) return null;
  // OneDrive non conserva il tipo del file: serve per audio e anteprime
  const typed = new Blob([blob], { type: key ? n.files?.find(f => f.id === key)?.mime || blob.type : 'application/pdf' });
  await db.put('files', typed, id);
  return typed;
}

export async function syncNow() { clearTimeout(timer); filesBlockedUntil = 0; seen = null; filesChecked = false; await run(); }

// Cosa manca ancora su OneDrive.
export async function pending() {
  const [nbs, pages, keys] = await Promise.all([db.all('notebooks'), db.all('pages'), db.keys('files')]);
  const todo = r => r.dirty || (!r.tag && !r.deleted);
  return {
    notebooks: nbs.filter(todo).length, pages: pages.filter(todo).length,
    files: nbs.filter(n => n.pdfPending && !n.deleted).length + keys.filter(k => String(k).startsWith('up:')).length,
  };
}

// ---------- continuità tra dispositivi ----------

// Ultimo punto aperto: { nb, page, dev, name, at }.
export async function setPlace(place) {
  if (syncOn() && navigator.onLine && await connected()) await remote.put('posto.json', asJson(place));
}
export async function getPlace() {
  if (!syncOn() || !navigator.onLine || !await connected()) return null;
  const blob = await remote.read('posto.json');
  return blob && JSON.parse(await blob.text());
}

// Testo letto dalla scrittura a mano: vale solo se la pagina è ancora quella letta.
export async function saveText(p, txt) {
  textWaiting = await db.update('pages', p.id, cur => cur && (cur.rev || 0) === (p.rev || 0) && dateOf(cur) === dateOf(p) && { ...cur, txt, soft: true }) || textWaiting;
}
