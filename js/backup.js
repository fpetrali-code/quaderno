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
