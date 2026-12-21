// node --test   (dalla cartella mcp)
import test from 'node:test';
import assert from 'node:assert/strict';
import { Resvg } from '@resvg/resvg-js';
import { pageSvg, textPages, pickPages, typedText, hasDrawing } from './pages.mjs';

test('intervalli di pagine', () => {
  assert.deepEqual(pickPages('', 3), [0, 1, 2]);
  assert.deepEqual(pickPages(undefined, 30).length, 10);
  assert.deepEqual(pickPages('2-4,1,9', 5), [1, 2, 3, 0]);
  assert.throws(() => pickPages('a-b', 5));
});

test('testo lungo diviso su più pagine, a capo mantenuti', () => {
  const pages = textPages(Array.from({ length: 120 }, (_, i) => 'Riga ' + i).join('\n'), 'nb1');
  assert.ok(pages.length >= 3);
  assert.ok(pages.every(p => p.nb === 'nb1' && p.items.length === 1 && p.items[0].t === 'text'));
  assert.equal(pages.map(p => p.items[0].v).join('\n').split('\n').length, 120);
  assert.equal(textPages('', 'x').length, 1);
});

test('una pagina con tratto, testo e carta diventa un PNG', () => {
  const p = { w: 595, h: 842, bg: 'cornell', pc: '#fff6c7', holes: true, items: [
    { i: 'a', t: 'pen', c: '#1f2937', w: 2, p: [100, 100, 0.5, 200, 150, 0.5, 300, 120, 0.5] },
    { i: 'b', t: 'text', x: 60, y: 300, w: 300, s: 14, c: '#000', v: 'Ciao <mondo> & "amici"' },
  ] };
  assert.deepEqual(typedText(p), ['Ciao <mondo> & "amici"']);
  assert.ok(hasDrawing(p));
  const svg = pageSvg(p);
  assert.ok(svg.includes('&#60;mondo&#62;'));
  const png = new Resvg(svg, { fitTo: { mode: 'width', value: 952 } }).render();
  assert.equal(png.width, 952);
  assert.ok(png.asPng().length > 1000);
});
