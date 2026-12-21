// Sync con Supabase: ogni record locale modificato ha dirty=true e un contatore rev.
// Push dei record dirty, poi pull di quelli cambiati sul server dall'ultima volta.
// shortcut: vince l'ultima scrittura per pagina intera; se due dispositivi modificano la stessa
// pagina nello stesso momento, una delle due modifiche si perde. Basta finché scrivi da un dispositivo alla volta.
import * as db from './db.js';
import { CONFIG } from '../config.js';

let sb = null, busy = false, again = false, timer = null;
const listeners = new Set();
export const on = fn => listeners.add(fn);
const emit = (type, data) => listeners.forEach(fn => fn(type, data));

export let status = { s: 'off' };
function setStatus(s, msg = '') { status = { s, msg }; emit('status', status); }

export const configured = () => !!(CONFIG.supabaseUrl && CONFIG.supabaseKey);

export function client() {
  if (!sb && configured() && globalThis.supabase) {
    sb = globalThis.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey);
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

export async function signUp(email, password) {
  // Senza emailRedirectTo Supabase usa il Referer, che il browser riduce al solo dominio (404 su GitHub Pages).
  const emailRedirectTo = new URL('.', location.href).href;
  const { data, error } = await client().auth.signUp({ email, password, options: { emailRedirectTo } });
  if (error) throw error;
  if (data.session) { await db.put('meta', '', 'lastPull'); schedule(0); }
  return !!data.session; // false = serve conferma via email
}

export async function signOut() {
  await client()?.auth.signOut();
  setStatus('signedout');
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
const strip = ({ dirty, rev, pdfPending, updated_at, ...r }) => r;

export function schedule(ms = 2500) {
  clearTimeout(timer);
  timer = setTimeout(run, ms);
}

async function run() {
  if (busy) { again = true; return; }
  const c = client();
  if (!c) return setStatus('off');
  if (!navigator.onLine) return setStatus('offline');
  const u = await user();
  if (!u) return setStatus('signedout');
  busy = true;
  setStatus('syncing');
  try {
    await push(c, u);
    const changed = await pull(c);
    setStatus('ok');
    if (changed.length) emit('pulled', changed);
  } catch (e) {
    console.error(e);
    setStatus('error', e.message || String(e));
  } finally {
    busy = false;
    if (again) { again = false; schedule(500); }
  }
}

async function push(c, u) {
  for (const nb of (await db.all('notebooks')).filter(n => n.pdfPending && !n.deleted)) {
    const blob = await db.get('files', nb.id);
    if (!blob) continue;
    const { error } = await c.storage.from('pdf').upload(`${u.id}/${nb.id}.pdf`, blob, { upsert: true, contentType: 'application/pdf' });
    if (error) throw error;
    await db.update('notebooks', nb.id, cur => cur && { ...cur, pdfPending: false });
  }
  for (const store of ['notebooks', 'pages']) {
    const dirty = (await db.all(store)).filter(r => r.dirty);
    for (let i = 0; i < dirty.length; i += 20) {
      const chunk = dirty.slice(i, i + 20);
      const { data, error } = await c.from(store).upsert(chunk.map(strip)).select('id,updated_at');
      if (error) throw error;
      const rev = new Map(chunk.map(r => [r.id, r.rev || 0]));
      for (const row of data) await db.update(store, row.id, cur => afterPush(cur, rev.get(row.id), row));
    }
  }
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
        if (await db.update(store, row.id, cur => takeRemote(cur, row) && row)) changed.push({ store, row });
        if (row.updated_at > max) max = row.updated_at;
      }
      if (data.length < 500) break;
    }
  }
  await db.put('meta', max, 'lastPull');
  return changed;
}

export async function fetchPdf(nbId) {
  const c = client(), u = await user();
  if (!c || !u) return null;
  const { data, error } = await c.storage.from('pdf').download(`${u.id}/${nbId}.pdf`);
  if (error) throw error;
  await db.put('files', data, nbId);
  return data;
}
