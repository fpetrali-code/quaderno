// Accesso a OneDrive o Google Drive. Ci stanno il PDF e la copia modificabile di ogni quaderno e, solo su OneDrive,
// la cartella "sync" con cui i dispositivi si tengono allineati (vedi sync.js).
// I permessi richiesti valgono solo per i file creati da GrafiteNote, non per il resto del drive.
// L'app non ha segreti: sul sito accesso con PKCE (Microsoft) o token breve (Google), nell'app iPad PKCE per entrambi.
import { CONFIG } from '../config.js';
import * as db from './db.js';
import { isNative, safeName } from './ui.js';

const SITE = () => new URL('oauth.html', document.baseURI).href;
const APPS = {
  google: {
    label: 'Google Drive',
    clientId: () => (isNative ? CONFIG.googleIosClientId : CONFIG.googleClientId),
    redirect: id => (isNative ? id.split('.').reverse().join('.') + ':/oauth2redirect' : SITE()),
    auth: 'https://accounts.google.com/o/oauth2/v2/auth', token: 'https://oauth2.googleapis.com/token',
    scope: 'https://www.googleapis.com/auth/drive.file',
    code: isNative, // sul sito Google non dà un codice senza segreto: il token dura un'ora e poi si ricollega
    extra: { prompt: 'select_account' },
  },
  microsoft: {
    label: 'OneDrive',
    clientId: () => CONFIG.microsoftClientId,
    redirect: () => (isNative ? 'msauth.it.golduck.grafitenote://auth' : SITE()),
    auth: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize', token: 'https://login.microsoftonline.com/common/oauth2/v2.0/token',
    scope: 'Files.ReadWrite.AppFolder offline_access',
    code: true,
    extra: { prompt: 'select_account', response_mode: 'fragment' },
  },
};

export const available = () => Object.keys(APPS).filter(k => APPS[k].clientId()).map(k => ({ kind: k, label: APPS[k].label }));

const load = () => db.get('meta', 'drive');
const store = d => db.put('meta', d, 'drive');
const patch = p => db.update('meta', 'drive', d => d && { ...d, ...(typeof p === 'function' ? p(d) : p) });

export async function status() {
  const d = await load();
  return d ? { kind: d.kind, label: APPS[d.kind].label, expired: Date.now() > d.exp && !d.refresh, account: d.account, pending: d.pending.length, last: d.last } : null;
}

// ---------- accesso ----------

const b64url = b => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const random = () => b64url(crypto.getRandomValues(new Uint8Array(32)));
const loginError = msg => Object.assign(new Error(msg), { login: true });

function popupAnswer(popup, url, state) {
  return new Promise((ok, ko) => {
    const ch = new BroadcastChannel('grafitenote-oauth');
    const end = (fn, v) => { clearTimeout(t); ch.close(); fn(v); };
    // la chiusura della finestra non si vede da qui (Google e Microsoft la isolano): si aspetta e basta
    const t = setTimeout(() => end(ko, new Error('accesso non completato')), 5 * 60000);
    ch.onmessage = e => { if (new URLSearchParams(e.data.split(/[?#]/).slice(1).join('&')).get('state') === state) end(ok, e.data); };
    popup.location = url;
  });
}

// okOther() decide se proseguire quando l'account OneDrive non è quello usato finora su questo dispositivo.
export async function connect(kind, okOther) {
  const app = APPS[kind], clientId = app.clientId(), redirect = app.redirect(clientId);
  const popup = isNative ? null : window.open('', 'grafitenote-oauth', 'width=520,height=700'); // subito, finché vale il tocco
  if (!isNative && !popup) throw new Error('il browser ha bloccato la finestra di accesso, consentila e riprova');
  const state = random(), verifier = random();
  const old = await load(), same = old?.kind === kind;
  const q = { client_id: clientId, redirect_uri: redirect, scope: app.scope, state, response_type: app.code ? 'code' : 'token', ...app.extra };
  if (same) delete q.prompt; // si ricollega: se il browser ricorda l'account, la finestra si chiude da sola
  if (app.code) Object.assign(q, { code_challenge: b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))), code_challenge_method: 'S256' });
  const url = app.auth + '?' + new URLSearchParams(q);
  const back = isNative
    ? (await window.Capacitor.nativePromise('Quaderno', 'webAuth', { url, scheme: redirect.split(':')[0] })).url
    : await popupAnswer(popup, url, state);
  const r = new URLSearchParams(back.split(/[?#]/).slice(1).join('&'));
  if (r.get('state') !== state) throw new Error('risposta di accesso non valida');
  if (r.get('error')) throw new Error(r.get('error') === 'access_denied' ? 'accesso annullato' : r.get('error_description') || r.get('error'));
  const t = app.code
    ? await tokenRequest(app, { client_id: clientId, grant_type: 'authorization_code', code: r.get('code'), redirect_uri: redirect, code_verifier: verifier })
    : Object.fromEntries(r);
  if (!t.access_token) throw new Error('accesso non riuscito');
  // La cartella dell'app identifica l'account: ricollegare lo stesso non fa rispedire tutto.
  let account = null;
  if (kind === 'microsoft') {
    const r2 = await fetch(`${M}/special/approot?$select=id`, { headers: { Authorization: 'Bearer ' + t.access_token } });
    if (!r2.ok) throw new Error((await r2.json().catch(() => null))?.error?.message || `errore ${r2.status}`);
    account = (await r2.json()).id;
    const last = await db.get('meta', 'account');
    if (last && last !== account && !okOther()) throw new Error('accesso annullato');
    await db.put('meta', account, 'account');
  }
  const keep = same && (!old.account || old.account === account);
  await store({ kind, account, ...tokens(t), saved: keep ? old.saved : {}, pending: old?.pending || [], last: keep ? old.last : null });
}

export const disconnect = () => db.del('meta', 'drive');

const tokens = t => ({ access: t.access_token, exp: Date.now() + (Number(t.expires_in) || 3600) * 1000 - 60000, ...(t.refresh_token && { refresh: t.refresh_token }) });

async function tokenRequest(app, data) {
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  let ok, body;
  if (isNative) { // richiesta nativa: Microsoft rifiuta quelle di una pagina web per le app installate
    const r = await window.Capacitor.nativePromise('CapacitorHttp', 'request', { method: 'POST', url: app.token, headers, data, responseType: 'json' });
    ok = r.status < 300;
    body = typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  } else {
    const r = await fetch(app.token, { method: 'POST', headers, body: new URLSearchParams(data) });
    ok = r.ok;
    body = await r.json();
  }
  if (!ok) throw body?.error === 'invalid_grant' ? loginError('accesso scaduto') : new Error(body?.error_description || 'accesso non riuscito');
  return body;
}

let refreshing = null; // più richieste insieme chiedono un solo rinnovo
const access = () => (refreshing ??= token().finally(() => { refreshing = null; }));
async function token() {
  const d = await load();
  if (!d) throw loginError('archivio non collegato');
  if (Date.now() < d.exp) return d.access;
  if (!d.refresh) throw loginError('accesso scaduto');
  const app = APPS[d.kind], t = tokens(await tokenRequest(app, { client_id: app.clientId(), grant_type: 'refresh_token', refresh_token: d.refresh, scope: app.scope })
    .catch(async e => { if (e.login) await patch({ refresh: null, exp: 0 }); throw e; }));
  await patch(t);
  return t.access;
}

async function api(url, opts = {}, tries = 3) {
  const r = await fetch(url, { ...opts, headers: { ...opts.headers, Authorization: 'Bearer ' + await access() } });
  if (r.status === 401) { await patch({ exp: 0 }); throw loginError('accesso scaduto'); }
  if ((r.status === 429 || r.status === 503) && tries) { // troppe richieste: il servizio dice quanto aspettare
    await new Promise(ok => setTimeout(ok, (Number(r.headers.get('Retry-After')) || 10) * 1000));
    return api(url, opts, tries - 1);
  }
  if (!r.ok) throw Object.assign(new Error((await r.json().catch(() => null))?.error?.message || `errore ${r.status}`), { status: r.status });
  return r;
}
const json = async (...a) => (await api(...a)).json();
const asJson = (method, data) => ({ method, headers: { 'Content-Type': 'application/json; charset=UTF-8' }, body: JSON.stringify(data) });

// ---------- i due servizi: elenco, scrittura, lettura ----------

const G = 'https://www.googleapis.com/drive/v3/files', GU = 'https://www.googleapis.com/upload/drive/v3/files', FOLDER = 'application/vnd.google-apps.folder';
const googleFolder = async () => {
  const q = new URLSearchParams({ q: `name = 'GrafiteNote' and mimeType = '${FOLDER}' and trashed = false`, fields: 'files(id)' });
  return (await json(`${G}?${q}`)).files[0]?.id || (await json(`${G}?fields=id`, asJson('POST', { name: 'GrafiteNote', mimeType: FOLDER }))).id;
};
const M = 'https://graph.microsoft.com/v1.0/me/drive', URL_KEY = '@microsoft.graph.downloadUrl';
// il contenuto passa da un indirizzo temporaneo che non vuole il token
async function fetchFrom(url) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`errore ${r.status}`);
  return r.blob();
}

const SERVICES = {
  google: {
    async list() {
      const parent = await googleFolder(), out = [];
      let page = '';
      do {
        const q = new URLSearchParams({ q: `'${parent}' in parents and trashed = false`, fields: 'nextPageToken,files(id,name,size,modifiedTime)', pageSize: 1000, ...(page && { pageToken: page }) });
        const r = await json(`${G}?${q}`);
        out.push(...r.files.map(f => ({ id: f.id, name: f.name, size: Number(f.size), date: f.modifiedTime })));
        page = r.nextPageToken;
      } while (page);
      return out;
    },
    async put(old, name, blob) {
      const meta = old ? { name } : { name, parents: [await googleFolder()] };
      const start = await api(`${GU}${old ? '/' + old.id : ''}?uploadType=resumable`, asJson(old ? 'PATCH' : 'POST', meta));
      await api(start.headers.get('Location'), { method: 'PUT', headers: { 'Content-Type': blob.type }, body: blob });
    },
    read: async f => (await api(`${G}/${f.id}?alt=media`)).blob(),
  },
  microsoft: {
    async list() {
      const out = [];
      let url = `${M}/special/approot/children?$top=200&$select=id,name,size,lastModifiedDateTime,file`;
      while (url) {
        const r = await json(url);
        out.push(...r.value.filter(f => f.file).map(f => ({ id: f.id, name: f.name, size: f.size, date: f.lastModifiedDateTime })));
        url = r['@odata.nextLink'];
      }
      return out;
    },
    async put(old, name, blob) {
      if (blob.size > 250e6) throw new Error('OneDrive accetta file fino a 250 MB');
      await api(old ? `${M}/items/${old.id}/content` : `${M}/special/approot:/${encodeURIComponent(name)}:/content`, { method: 'PUT', headers: { 'Content-Type': blob.type }, body: blob });
      if (old && old.name !== name) await api(`${M}/items/${old.id}`, asJson('PATCH', { name }));
    },
    read: async f => fetchFrom((await json(`${M}/items/${f.id}`))[URL_KEY]),
  },
};
const service = async () => SERVICES[(await load())?.kind] || Promise.reject(loginError('archivio non collegato'));

export const list = async () => (await (await service()).list()).filter(f => f.name.endsWith('.grafitenote')).sort((a, b) => b.date.localeCompare(a.date));
export const read = async f => (await service()).read(f);

// ---------- file della sincronizzazione, solo su OneDrive ----------

const inSync = path => `${M}/special/approot:/sync/${path}`;
const orNull = p => p.catch(e => { if (e.status === 404) return null; throw e; });

export const remote = {
  // Contenuto di una cartella: nome -> { tag, url }. Il tag (cTag) cambia quando cambia il contenuto.
  async list(dir) {
    const out = new Map();
    let url = `${inSync(dir)}:/children?$top=1000&$select=id,name,cTag,content.downloadUrl`;
    while (url) {
      const r = await orNull(json(url));
      if (!r) break; // cartella non ancora creata
      for (const f of r.value) out.set(f.name, { tag: f.cTag, url: f[URL_KEY] });
      url = r['@odata.nextLink'];
    }
    return out;
  },
  tag: async path => (await orNull(json(`${inSync(path)}?$select=id,cTag`)))?.cTag || null,
  // Le cartelle che mancano le crea OneDrive. Restituisce il nuovo tag.
  async put(path, blob) {
    if (blob.size > 250e6) throw new Error('OneDrive accetta file fino a 250 MB');
    return (await json(`${inSync(path)}:/content`, { method: 'PUT', headers: { 'Content-Type': blob.type || 'application/octet-stream' }, body: blob })).cTag;
  },
  async read(path, url) {
    url ||= (await orNull(json(inSync(path))))?.[URL_KEY];
    return url ? fetchFrom(url) : null;
  },
  size: async () => (await json(`${M}/special/approot?$select=id,size`)).size,
};

// ---------- salvataggio ----------

const tail = (n, ext) => ` [${n.id.slice(0, 8)}].${ext}`; // riconosce il file anche se il quaderno cambia nome
const hash = async s => b64url(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));

// Segna un quaderno aperto: si salva quando si torna alla libreria, o alla prossima apertura dell'app.
export async function touch(id) {
  const d = await load();
  if (d && !d.pending.includes(id)) await patch(c => ({ pending: [...c.pending, id] }));
}

let running = null;
// make(id) -> null se il quaderno non va salvato, altrimenti { n, text, files: async () => [[estensione, blob], ...] }.
// Restituisce quanti ne ha salvati e gli errori; quelli non riusciti restano in attesa.
export function save(ids, make) {
  return (running = (running || Promise.resolve()).catch(() => {}).then(async () => {
    const s = await service(), errors = [];
    let there = ids && await s.list(), saved = 0; // a richiesta si controlla anche che i file ci siano ancora
    for (const id of ids ?? (await load()).pending) {
      try {
        const m = await make(id), h = m && await hash(m.text);
        if (m && ((await load()).saved[id] !== h || (ids && !there.some(f => f.name.endsWith(tail(m.n, 'grafitenote')))))) {
          there ??= await s.list();
          for (const [ext, blob] of await m.files()) await s.put(there.find(f => f.name.endsWith(tail(m.n, ext))), safeName(m.n.title).slice(0, 100) + tail(m.n, ext), blob);
          await patch(c => ({ saved: { ...c.saved, [id]: h }, last: new Date().toISOString() }));
          saved++;
        }
        await patch(c => ({ pending: c.pending.filter(x => x !== id) }));
      } catch (e) {
        if (e.login || !navigator.onLine) throw e;
        await touch(id);
        errors.push(e.message);
      }
    }
    return { saved, errors };
  }));
}
