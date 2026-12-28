// Regole della sync, senza rete né archivio: le usano l'app, i test e il connettore di Claude.

const STORES = { notebooks: 'q', pages: 'p' }; // iniziale del nome del file
export const fileOf = (store, id) => `${STORES[store]}-${id}.json`;
// Quello che va su OneDrive: senza i campi che valgono solo su questo dispositivo.
export const strip = ({ dirty, rev, pdfPending, updated_at, owner, tag, soft, ...r }) => r;

// Le righe arrivate da Supabase hanno updated_at al posto di `at`.
export const dateOf = r => r.at || r.updated_at || '';
// Sempre dopo la versione precedente, anche con l'orologio del dispositivo indietro.
export function nextDate(prev, now = Date.now()) {
  return new Date(Math.max(now, (Date.parse(prev) || 0) + 1)).toISOString();
}
// Dopo l'invio: se nel frattempo la riga è cambiata resta da inviare.
export function afterPush(cur, pushed, sent) {
  if (!cur) return null;
  const same = (cur.rev || 0) === (pushed.rev || 0) && cur.txt === pushed.txt, { soft, ...o } = cur;
  return { ...o, at: sent.at, tag: sent.tag, dirty: !same };
}
// Cosa fare di una riga letta da OneDrive: 'take' la prende, 'same' è già quella, 'push' quella locale è più recente.
export function compare(cur, row) {
  if (!cur || (!cur.dirty && dateOf(cur) < dateOf(row))) return 'take';
  return !cur.dirty && dateOf(cur) === dateOf(row) ? 'same' : 'push';
}
// Confronto con l'elenco di OneDrive: nomi da leggere e righe locali che là mancano.
export function plan(rows, list) {
  const mine = new Map(rows.map(({ store, row }) => [fileOf(store, row.id), row]));
  return {
    read: [...list.keys()].filter(name => /^[qp]-[\w-]{1,64}\.json$/.test(name) && mine.get(name)?.tag !== list.get(name).tag),
    missing: new Set([...mine.keys()].filter(name => !list.has(name))),
  };
}
