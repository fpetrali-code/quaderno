// I quaderni come li sincronizza l'app: la cartella GrafiteNote/sync dentro il OneDrive di questo computer.
// Non serve accesso né rete, ci pensa il client OneDrive.
import { readFile, readdir, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';
import { cleanNotebook, cleanPage } from '../js/ink.js';
import { fileOf, nextDate, dateOf } from '../js/merge.js';

const exists = p => access(p).then(() => true, () => false);

// "Apps" cambia nome con la lingua dell'account (App, Applicazioni…): si cerca in tutte le cartelle di primo livello.
export async function findDir(env = process.env) {
  if (env.GRAFITENOTE_DIR) return env.GRAFITENOTE_DIR;
  for (const root of new Set([env.OneDriveCommercial, env.OneDriveConsumer, env.OneDrive].filter(Boolean))) {
    for (const d of await readdir(root).catch(() => [])) {
      const dir = join(root, d, 'GrafiteNote', 'sync');
      if (await exists(join(dir, 'note'))) return dir;
    }
  }
  throw new Error('Non trovo la cartella GrafiteNote in OneDrive. Collega OneDrive nell\'app, aspetta che il client OneDrive di questo computer abbia scaricato la cartella, oppure indicala con la variabile GRAFITENOTE_DIR.');
}

export async function open(dir) {
  const note = join(dir, 'note');
  const read = async (store, id) => {
    const row = JSON.parse(await readFile(join(note, fileOf(store, id)), 'utf8'));
    return store === 'notebooks' ? cleanNotebook(row) : cleanPage(row);
  };
  const all = async store => {
    const ids = (await readdir(note)).map(f => f.match(/^([qp])-([\w-]{1,64})\.json$/)).filter(m => m && fileOf(store, m[2]) === m[0]).map(m => m[2]), out = [];
    // a gruppi: con migliaia di pagine aprirle tutte insieme supera il limite di file aperti
    for (let i = 0; i < ids.length; i += 50) out.push(...await Promise.all(ids.slice(i, i + 50).map(id => read(store, id).catch(() => null))));
    return out.filter(r => r && !r.deleted);
  };
  const write = (store, row) => writeFile(join(note, fileOf(store, row.id)), JSON.stringify({ ...row, at: nextDate(dateOf(row)) }));
  return {
    notebooks: () => all('notebooks'),
    pages: () => all('pages'),
    async notebook(id) {
      const n = /^[\w-]{1,64}$/.test(id) && await read('notebooks', id).catch(() => null);
      if (!n || n.deleted) throw new Error('Quaderno non trovato: usa elenca_quaderni per avere gli id.');
      return n;
    },
    page: id => read('pages', id).catch(() => null),
    file: async id => readFile(join(dir, 'file', id)),
    // Prima le pagine, poi il quaderno, poi l'avviso agli altri dispositivi.
    async save(notebook, pages) {
      for (const p of pages) await write('pages', p);
      await write('notebooks', notebook);
      await writeFile(join(dir, 'segno.json'), JSON.stringify({ at: new Date().toISOString() }));
    },
  };
}
