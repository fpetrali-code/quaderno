// Cartelle della libreria. Una cartella è solo un nome scritto nei quaderni: quelle ancora vuote
// non hanno un quaderno che le ricordi, quindi il loro nome si salva a parte su questo dispositivo.
export const SHARED = 'Condivisi con me';
export const MAX_NAME = 80;

const same = (a, b) => a.toLocaleLowerCase('it') === b.toLocaleLowerCase('it');

// Nomi senza doppioni in ordine alfabetico, con i quaderni condivisi sempre in fondo.
export function folderNames(used, saved = []) {
  return [...new Set([...used, ...saved].filter(Boolean))]
    .sort((a, b) => (a === SHARED) - (b === SHARED) || a.localeCompare(b, 'it'));
}

// Restituisce il nome ripulito oppure lancia un errore da mostrare. `current` è il nome attuale in una rinomina.
export function checkFolderName(input, existing, current = '') {
  const name = input.trim();
  if (!name) throw new Error('Scrivi un nome per la cartella');
  if (name.length > MAX_NAME) throw new Error(`Il nome può avere al massimo ${MAX_NAME} caratteri`);
  if (same(name, SHARED)) throw new Error(`"${SHARED}" è un nome riservato`);
  if (existing.some(f => f !== current && same(f, name))) throw new Error(`Esiste già una cartella "${name}"`);
  return name;
}
