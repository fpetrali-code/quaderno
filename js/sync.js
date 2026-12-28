// Sync con Supabase: ogni record locale modificato ha dirty=true e un contatore rev.
// Push dei record dirty, poi pull di quelli cambiati sul server dall'ultima volta.
// shortcut: vince l'ultima scrittura per pagina intera; se due dispositivi modificano la stessa
// pagina nello stesso momento, una delle due modifiche si perde. Basta finché scrivi da un dispositivo alla volta.
import * as db from './db.js';
import { cleanPage, cleanNotebook } from './ink.js';
import { CONFIG } from '../config.js';

let sb = null, busy = false, again = false, timer = null;
const listeners = new Set();
export const on = fn => listeners.add(fn);
const emit = (type, data) => listeners.forEach(fn => fn(type, data));

export let status = { s: 'off' };
function setStatus(s, msg = '') { status = { s, msg }; emit('status', status); }

// Scelte di questo dispositivo, nelle Impostazioni.
export const syncOn = () => localStorage.getItem('gn-sync') !== 'off';
export const filesOn = () => localStorage.getItem('gn-sync-files') !== 'off';

export const configured = () => !!(CONFIG.supabaseUrl && CONFIG.supabaseKey);

export function client() {
  if (!sb && configured() && globalThis.supabase) {
    sb = globalThis.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
      auth: { detectSessionInUrl: false }, // altrimenti un link potrebbe farti entrare nell'account di chi lo ha scritto
    });
  }
  return sb;
}

export async function user() {
  const c = client();
  if (!c) return null;
  const { data } = await c.auth.getSession();
  return data.session?.user || null;
}

export async function signIn(email, password) {
  const { error } = await client().auth.signInWithPassword({ email, password });
  if (error) throw error;
  await db.put('meta', '', 'lastPull');
  schedule(0);
}

// Senza un indirizzo di ritorno Supabase usa il Referer, che il browser riduce al solo dominio (404 su GitHub Pages).
// Nell'app iOS l'indirizzo è capacitor://localhost: il link deve portare al sito.
const siteUrl = () => (location.protocol.startsWith('http') ? new URL('.', location.href).href : 'https://fpetrali-code.github.io/quaderno/');

export async function signUp(email, password) {
  const { data, error } = await client().auth.signUp({ email, password, options: { emailRedirectTo: siteUrl() } });
  if (error) throw error;
  if (data.session) { await db.put('meta', '', 'lastPull'); schedule(0); }
  return !!data.session; // false = serve conferma via email
}

export async function forgotPassword(email) {
  const { error } = await client().auth.resetPasswordForEmail(email, { redirectTo: siteUrl() + 'reset.html' });
  if (error) throw error;
}

export async function signOut() {
  if (channel) client().removeChannel(channel);
  channel = null;
  await client()?.auth.signOut();
  setStatus('signedout');
}

// ---------- continuità tra dispositivi ----------

// Canale privato dell'utente: chi salva avvisa gli altri suoi dispositivi, che scaricano subito invece di aspettare
// il giro ogni 15 secondi. Il messaggio è vuoto; se il canale non va, resta il giro.
let channel = null;
async function listen(c, u) {
  if (channel) return;
  channel = c.channel('user:' + u.id, { config: { private: true } });
  await c.realtime.setAuth();
  channel.on('broadcast', { event: 'saved' }, () => schedule(200)).subscribe();
}

// Ultimo punto aperto, nei dati dell'account: { nb, page, dev, name, at }.
export async function setPlace(place) {
  if (syncOn() && navigator.onLine && await user()) await client().auth.updateUser({ data: { place } });
}
export async function getPlace() {
  if (!navigator.onLine || !await user()) return null;
  return (await client().auth.getUser()).data.user?.user_metadata?.place || null;
}

// Testo letto dalla scrittura a mano: va sul server solo se la pagina è ancora quella letta, senza riscrivere i tratti.
export async function saveText(p, txt) {
  const c = client();
  if (c && syncOn() && p.updated_at && await user()) {
    const { data, error } = await c.from('pages').update({ txt }).eq('id', p.id).eq('updated_at', p.updated_at).select('updated_at');
    if (error) throw error;
    if (!data.length) return;
    await db.update('pages', p.id, cur => cur && !cur.dirty && cur.updated_at === p.updated_at && { ...cur, txt, updated_at: data[0].updated_at });
  } else await db.update('pages', p.id, cur => cur && (cur.rev || 0) === (p.rev || 0) && { ...cur, txt });
}

// Logica pura, coperta dai test.
export function afterPush(cur, pushedRev, row) {
  if (!cur) return null;
  const o = { ...cur, updated_at: row.updated_at };
  if ((cur.rev || 0) === pushedRev) o.dirty = false; // nessuna modifica nel frattempo
  return o;
}
export function takeRemote(cur, row) {
  return !cur || (!cur.dirty && cur.updated_at !== row.updated_at);
}
// Righe da inviare adesso. Una riga rifiutata aspetta il suo turno, a meno che nel frattempo sia stata modificata.
// rejected: Map id -> { rev, until }
export function readyToSend(rows, rejected, now) {
  return rows.filter(r => {
    if (!r.dirty) return false;
    const refusal = rejected.get(r.id);
    return !refusal || refusal.rev !== (r.rev || 0) || now >= refusal.until;
  });
}
// Il server rifiuta le pagine di un quaderno che non ha mai ricevuto: inviarle prima spreca solo rete.
export function pagesWithNotebook(pages, notebooks) {
  const missing = new Set(notebooks.filter(n => n.dirty && !n.updated_at).map(n => n.id));
  return pages.filter(p => !missing.has(p.nb));
}
const strip = ({ dirty, rev, pdfPending, updated_at, owner, ...r }) => r;
const MAX_FILE = 50 * 1024 * 1024; // limite per file del piano gratuito Supabase

export function schedule(ms = 2500) {
  clearTimeout(timer);
  timer = setTimeout(run, ms);
}

async function run() {
  if (busy) { again = true; return; }
  const c = client();
  if (!c || !syncOn()) return setStatus('off');
  if (!navigator.onLine) return setStatus('offline');
  const u = await user();
  if (!u) return setStatus('signedout');
  busy = true;
  setStatus('syncing');
  try {
    listen(c, u).catch(console.warn);
    await purgeUnshared(c, u);
    await pushFiles(c, u);
    if (await pushRows(c) && channel?.state === 'joined') channel.send({ type: 'broadcast', event: 'saved', payload: {} });
    const changed = await pull(c);
    if (rowError) setStatus('error', 'il cloud ha rifiutato alcune pagine o quaderni, che restano su questo dispositivo: ' + rowError);
    else if (fileError) setStatus('error', `quaderni aggiornati, ma alcuni file (audio, PDF, allegati) restano solo su questo dispositivo: ${fileError}`);
    else {
      localStorage.setItem('gn-synced', Date.now());
      setStatus('ok');
    }
    if (changed.length) emit('pulled', changed);
  } catch (e) {
    console.error(e);
    setStatus('error', e.message || String(e));
  } finally {
    busy = false;
    if (again) { again = false; schedule(500); }
  }
}

// Un file troppo grande resta solo su questo dispositivo: avvisa e non blocca il resto della sync.
async function upload(c, path, blob, name) {
  if (blob.size > MAX_FILE) { emit('warn', `"${name}" supera i 50 MB: resta solo su questo dispositivo`); return; }
  const { error } = await c.storage.from('pdf').upload(path, blob, { contentType: blob.type || 'application/octet-stream' });
  if (error && !/exists|duplicate/i.test(error.message + error.error)) throw error; // i file non cambiano mai: se c'è già, è lo stesso
}

// Un file rifiutato (es. spazio cloud finito) non deve fermare quaderni e pagine: resta in coda e si riprova
// più tardi. L'attesa evita di rispedire centinaia di MB a ogni giro di sync, cioè ogni 15 secondi.
const RETRY_REFUSED_MS = 10 * 60 * 1000;
let filesBlockedUntil = 0, fileError = '';

async function pushFiles(c, u) {
  if (!filesOn()) { fileError = ''; return; } // restano in coda
  if (Date.now() < filesBlockedUntil) return;
  fileError = '';
  try {
    await uploadQueued(c, u);
  } catch (e) {
    console.error(e);
    fileError = e.message || String(e);
    filesBlockedUntil = Date.now() + RETRY_REFUSED_MS;
  }
}

async function uploadQueued(c, u) {
  for (const nb of (await db.all('notebooks')).filter(n => n.pdfPending && !n.deleted)) {
    const blob = await db.get('files', nb.id);
    if (blob) await upload(c, `${nb.owner || u.id}/${nb.id}.pdf`, blob, nb.title);
    await db.update('notebooks', nb.id, cur => cur && { ...cur, pdfPending: false });
  }
  for (const k of (await db.keys('files')).filter(k => String(k).startsWith('up:'))) {
    const fid = k.slice(3), mark = await db.get('files', k);
    const n = await db.get('notebooks', mark.nb), blob = await db.get('files', fid);
    if (n && !n.deleted && blob) await upload(c, `${n.owner || u.id}/${n.id}/${fid}`, blob, mark.name || 'file');
    await db.del('files', k);
  }
}

// Una riga rifiutata (regole, spazio finito) resta in coda, non ferma le altre e si riprova più tardi:
// ogni pagina può pesare diversi MB e il giro riparte ogni 15 secondi.
const rejectedRows = new Map();
let rowError = '';
async function pushRows(c) {
  let sent = false;
  for (const store of ['notebooks', 'pages']) {
    const all = await db.all(store), rows = store === 'pages' ? pagesWithNotebook(all, await db.all('notebooks')) : all;
    const dirty = readyToSend(rows, rejectedRows, Date.now());
    const chunks = [];
    for (let i = 0; i < dirty.length; i += 20) chunks.push(dirty.slice(i, i + 20));
    while (chunks.length) {
      const chunk = chunks.shift();
      const { data, error } = await c.from(store).upsert(chunk.map(strip)).select('id,updated_at');
      if (error && !error.code) throw error; // rete assente
      if (error && chunk.length > 1) { chunks.unshift(...chunk.map(r => [r])); continue; }
      if (error) {
        console.error(error);
        rowError = error.message;
        rejectedRows.set(chunk[0].id, { rev: chunk[0].rev || 0, until: Date.now() + RETRY_REFUSED_MS });
        continue;
      }
      const rev = new Map(chunk.map(r => [r.id, r.rev || 0]));
      for (const row of data) {
        rejectedRows.delete(row.id);
        await db.update(store, row.id, cur => afterPush(cur, rev.get(row.id), row));
      }
      sent = true;
    }
  }
  if (!rejectedRows.size) rowError = '';
  return sent;
}

async function pull(c) {
  const last = (await db.get('meta', 'lastPull')) || '';
  // un minuto di sovrapposizione per non perdere righe salvate a cavallo dell'ultimo pull
  const since = last ? new Date(Date.parse(last) - 60000).toISOString() : '1970-01-01T00:00:00Z';
  let max = last;
  const changed = [];
  for (const store of ['notebooks', 'pages']) {
    for (let from = 0; ; from += 500) {
      const { data, error } = await c.from(store).select('*').gt('updated_at', since).order('updated_at').range(from, from + 499);
      if (error) throw error;
      for (const { user_id, ...row } of data) {
        if (store === 'notebooks') row.owner = user_id;
        const safe = store === 'notebooks' ? cleanNotebook(row) : cleanPage(row);
        if (await db.update(store, row.id, cur => takeRemote(cur, row) && safe)) changed.push({ store, row: safe });
        if (row.updated_at > max) max = row.updated_at;
      }
      if (data.length < 500) break;
    }
  }
  await db.put('meta', max, 'lastPull');
  return changed;
}

// Quaderni condivisi con me che il proprietario ha smesso di condividere: spariscono da qui.
async function purgeUnshared(c, u) {
  const theirs = (await db.all('notebooks')).filter(n => n.owner && n.owner !== u.id);
  if (!theirs.length) return;
  const { data, error } = await c.from('shares').select('nb').eq('user_id', u.id);
  if (error) throw error;
  const ok = new Set(data.map(r => r.nb)), gone = theirs.filter(n => !ok.has(n.id));
  for (const n of gone) await purgeLocal(n);
  if (gone.length) emit('pulled', gone.map(n => ({ store: 'notebooks', row: { ...n, deleted: true } })));
}

export async function purgeLocal(n) {
  rejectedRows.delete(n.id);
  for (const p of await db.pagesOf(n.id)) {
    rejectedRows.delete(p.id);
    await db.del('pages', p.id);
  }
  for (const f of n.files || []) await db.del('files', f.id);
  await db.del('files', n.id);
  await db.del('notebooks', n.id);
}

// File da caricare alla prossima sync (il file vero è già in 'files' con chiave fid).
export async function queueUpload(nbId, fid, name) {
  await db.put('files', { nb: nbId, name }, 'up:' + fid);
  schedule(0);
}

async function download(path, key) {
  const c = client(), u = await user();
  if (!c || !u) return null;
  const { data, error } = await c.storage.from('pdf').download(path(u));
  if (error) throw error;
  await db.put('files', data, key);
  return data;
}
export const fetchPdf = n => download(u => `${n.owner || u.id}/${n.id}.pdf`, n.id);
export const fetchFile = (n, fid) => download(u => `${n.owner || u.id}/${n.id}/${fid}`, fid);

export async function syncNow() { clearTimeout(timer); filesBlockedUntil = 0; rejectedRows.clear(); await run(); }

// Cosa manca ancora nel cloud.
export async function pending() {
  const [nbs, pages, keys] = await Promise.all([db.all('notebooks'), db.all('pages'), db.keys('files')]);
  return {
    notebooks: nbs.filter(n => n.dirty).length, pages: pages.filter(p => p.dirty).length,
    files: nbs.filter(n => n.pdfPending && !n.deleted).length + keys.filter(k => String(k).startsWith('up:')).length,
  };
}
// Spazio usato nel cloud: { notes_mb, notes_max, files_mb, files_max }.
export async function usage() {
  if (!navigator.onLine || !await user()) return null;
  const { data, error } = await client().rpc('my_usage');
  if (error) throw error;
  return data[0];
}

export async function shareNotebook(nbId, email) {
  const { error } = await client().rpc('share_notebook', { nb_id: nbId, target_email: email });
  if (error) throw error;
}
export async function sharesOf(nbId) {
  const { data, error } = await client().from('shares').select('user_id,email,accepted').eq('nb', nbId).order('created_at');
  if (error) throw error;
  return data;
}
// Inviti da accettare: [{ nb, title, sender }].
export async function invites() {
  if (!navigator.onLine || !await user()) return [];
  const { data, error } = await client().rpc('my_invites');
  if (error) throw error;
  return data;
}
export async function acceptInvite(nbId) {
  const { error } = await client().rpc('accept_invite', { nb_id: nbId });
  if (error) throw error;
  schedule(0);
}
export async function unshare(nbId, userId) {
  const { error } = await client().from('shares').delete().eq('nb', nbId).eq('user_id', userId);
  if (error) throw error;
}
