// Regole del backup che non dipendono dal servizio scelto (pure, coperte dai test).

const count = n => (n === 1 ? '1 quaderno' : `${n.toLocaleString('it-IT')} quaderni`);

// Quaderni mai salvati e non ancora in coda: importati in blocco, arrivati da un altro dispositivo
// o già presenti quando si collega il servizio. Quelli già salvati si rimettono in coda quando si aprono.
export function notYetSaved(ids, { saved, pending }) {
  const queued = new Set(pending);
  return ids.filter(id => !saved[id] && !queued.has(id));
}

// status: vedi status() in drive.js; progress: { done, total } mentre salva; formatDate: data -> testo.
export function backupSummary(status, progress, formatDate) {
  if (progress) return `Salvo ${progress.done} di ${progress.total}…`;
  if (status.expired) return 'Accesso scaduto: ricollegalo per continuare a salvare.';
  return [
    status.last ? `Ultimo salvataggio: ${formatDate(status.last)}` : 'Ancora nessun salvataggio',
    status.pending && `Da salvare: ${count(status.pending)}`,
    status.error && `Ultimo errore: ${status.error.replace(/\.$/, '')}`,
  ].filter(Boolean).join('. ') + '.';
}

const SHORT_ID = /^[0-9a-f]{8}$/;
// Come si riconosce la copia di un quaderno: l'inizio del suo id, che sta nel nome del file.
// names: { idQuaderno: chiave della copia da cui è stato ripristinato }, così il backup continua sullo stesso file.
export const copyTag = (id, names) => (SHORT_ID.test(names[id]) ? names[id] : id.slice(0, 8));
// Un file messo a mano nella cartella non ha l'id nel nome: vale il nome intero.
export const copyKey = fileName => fileName.match(/ \[([0-9a-f]{8})\]\.grafitenote$/)?.[1] || fileName;

// Divide le copie in: da ripristinare, già presenti, eliminate dall'utente (che non devono ricomparire da sole).
// known: [{ id, deleted }] dei quaderni di questo dispositivo e del cloud.
export function planRestore(files, known, names) {
  const keysOf = list => new Set(list.flatMap(n => [n.id.slice(0, 8), names[n.id]]).filter(Boolean));
  const present = keysOf(known.filter(n => !n.deleted)), deleted = keysOf(known.filter(n => n.deleted));
  const plan = { todo: [], present: [], deleted: [] };
  for (const f of files) {
    const key = copyKey(f.name);
    plan[present.has(key) ? 'present' : deleted.has(key) ? 'deleted' : 'todo'].push(f);
  }
  return plan;
}
