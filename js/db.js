// Archivio locale (IndexedDB): l'app funziona tutta offline, il cloud è una copia.
let dbp;

function open() {
  return (dbp ??= new Promise((res, rej) => {
    const r = indexedDB.open('quaderno', 1);
    r.onupgradeneeded = () => {
      const d = r.result;
      d.createObjectStore('notebooks', { keyPath: 'id' });
      d.createObjectStore('pages', { keyPath: 'id' }).createIndex('nb', 'nb');
      d.createObjectStore('files'); // PDF originale (chiave = id quaderno), allegati e audio (chiave = id file), 'up:<id file>' = da caricare
      d.createObjectStore('meta');
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
}

async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => res(req?.result);
    t.onerror = t.onabort = () => rej(t.error);
  });
}

export const get = (s, k) => tx(s, 'readonly', o => o.get(k));
export const put = (s, v, k) => tx(s, 'readwrite', o => o.put(v, k));
export const all = s => tx(s, 'readonly', o => o.getAll());
export const pagesOf = nbId => tx('pages', 'readonly', o => o.index('nb').getAll(nbId));
export const del = (s, k) => tx(s, 'readwrite', o => o.delete(k));
export const keys = s => tx(s, 'readonly', o => o.getAllKeys());
export const putMany = (s, vals) => tx(s, 'readwrite', o => { vals.forEach(v => o.put(v)); });

// Legge e scrive nella stessa transazione, così la sync non sovrascrive una modifica appena salvata.
// fn(attuale) restituisce il nuovo valore, oppure null/undefined per non scrivere.
export async function update(store, key, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, 'readwrite');
    const o = t.objectStore(store);
    let wrote = false;
    const g = o.get(key);
    g.onsuccess = () => {
      const next = fn(g.result);
      if (next) { o.keyPath ? o.put(next) : o.put(next, key); wrote = true; }
    };
    t.oncomplete = () => res(wrote);
    t.onerror = t.onabort = () => rej(t.error);
  });
}
