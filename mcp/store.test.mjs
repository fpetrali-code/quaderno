import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findDir, open } from './store.mjs';
import { textPages } from './pages.mjs';

test('trova la cartella in OneDrive, crea un quaderno e aggiunge pagine con data crescente', async t => {
  const root = mkdtempSync(join(tmpdir(), 'gn-')), dir = join(root, 'Applicazioni', 'GrafiteNote', 'sync');
  t.after(() => rmSync(root, { recursive: true }));
  await assert.rejects(findDir({ OneDrive: root }), /Non trovo/);
  mkdirSync(join(dir, 'note'), { recursive: true });
  assert.equal(await findDir({ OneDrive: root }), dir);
  const s = await open(dir), pages = textPages('ciao', 'n1');
  await s.save({ id: 'n1', title: 'Prova', folder: '', pages: pages.map(p => p.id), files: [], deleted: false }, pages);
  const n = await s.notebook('n1'), more = textPages('altro', 'n1');
  await s.save({ ...n, pages: [...n.pages, more[0].id] }, more);
  const after = await s.notebook('n1');
  assert.ok(after.at > n.at);
  assert.equal(after.pages.length, 2);
  assert.equal((await s.pages()).length, 2);
  assert.ok(JSON.parse(readFileSync(join(dir, 'segno.json'), 'utf8')).at);
  writeFileSync(join(dir, 'note', 'q-n2.json'), JSON.stringify({ id: 'n2', deleted: true }));
  assert.equal((await s.notebooks()).length, 1);
  await assert.rejects(s.notebook('../segno'), /non trovato/);
});
