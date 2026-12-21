// Test della logica pura: node --test tests/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  outline, svgPath, addPoint, bbox, hitStroke, inPoly, lassoPick, transform, shapePoints, wrapText, paperMarks, A4,
} from '../js/ink.js';
import { afterPush, takeRemote } from '../js/sync.js';
import { exportPdf } from '../js/pdfdoc.js';

const stroke = (pts, extra = {}) => ({ i: 'a', t: 'pen', c: '#1f2937', w: 2, p: pts.flatMap(([x, y]) => [x, y, 0.5]), ...extra });

test('il contorno del tratto diventa un path chiuso con soli M/Q/Z', () => {
  const d = svgPath(outline(stroke([[10, 10], [50, 40], [90, 10]])));
  assert.match(d, /^M[\d.\- ]+(Q[\d.\- ]+)+Z$/);
  assert.equal(svgPath([]), '');
});

test('un tocco singolo produce comunque un punto visibile', () => {
  assert.ok(svgPath(outline(stroke([[20, 20]]))).length > 10);
});

test('addPoint scarta i punti troppo vicini', () => {
  const s = stroke([]);
  addPoint(s, 0, 0, 0.5); addPoint(s, 0.2, 0.2, 0.5); addPoint(s, 5, 5, 0.7);
  assert.deepEqual(s.p, [0, 0, 0.5, 5, 5, 0.7]);
});

test('gomma: colpisce il tratto vicino, ignora quello lontano e testo/immagini', () => {
  const s = stroke([[0, 0], [100, 0]]);
  assert.ok(hitStroke(s, 50, 3, 3));
  assert.ok(!hitStroke(s, 50, 20, 3));
  assert.ok(!hitStroke({ t: 'text', x: 0, y: 0, w: 100, h: 20 }, 10, 10, 5));
});

test('lazo: prende i tratti con almeno metà dei punti dentro e il testo col centro dentro', () => {
  const poly = [[0, 0], [100, 0], [100, 100], [0, 100]];
  const inside = stroke([[10, 10], [20, 20], [30, 30]], { i: 'in' });
  const half = stroke([[50, 50], [150, 50]], { i: 'half' });
  const out = stroke([[150, 150], [160, 160], [10, 10]], { i: 'out' });
  const text = { i: 'txt', t: 'text', x: 20, y: 20, w: 40, h: 20 };
  assert.deepEqual(lassoPick([inside, half, out, text], poly), ['in', 'half', 'txt']);
  assert.ok(inPoly(50, 50, poly) && !inPoly(150, 50, poly));
});

test('transform sposta e scala tratti, testo e immagini', () => {
  const s = transform(stroke([[10, 10], [20, 10]]), 5, 0, 2, 10, 10);
  assert.deepEqual([s.p[0], s.p[3], s.w], [15, 35, 4]);
  const t = transform({ t: 'text', x: 10, y: 10, w: 100, h: 20, s: 16 }, 0, 0, 0.5, 0, 0);
  assert.deepEqual([t.x, t.w, t.h, t.s], [5, 50, 10, 8]);
});

test('forme: il rettangolo si chiude e la freccia torna sulla punta', () => {
  const r = shapePoints('rect', 0, 0, 60, 30);
  assert.deepEqual([r[0], r[1]], [r.at(-3), r.at(-2)]);
  const b = bbox({ t: 'shape', w: 0, p: shapePoints('ellipse', 0, 0, 40, 20) });
  assert.ok(Math.abs(b[2] - 40) < 0.2 && Math.abs(b[3] - 20) < 0.2);
  assert.ok(shapePoints('arrow', 0, 0, 100, 0).length > shapePoints('line', 0, 0, 100, 0).length);
});

test('a capo automatico rispetta la larghezza e gli invii', () => {
  const lines = wrapText('uno due tre\nquattro', 7, t => t.length);
  assert.deepEqual(lines, ['uno due', 'tre', 'quattro']);
});

test('carte: righe, quadretti e puntini dentro la pagina', () => {
  for (const k of ['lines', 'grid', 'dots']) {
    const { L, D } = paperMarks(k, ...A4);
    assert.ok(L.length + D.length > 10, k);
    assert.ok([...L.flat(), ...D.flat()].every(v => v >= 0 && v <= A4[1]));
  }
  assert.equal(paperMarks('blank', ...A4).L.length, 0);
});

test('sync: dopo il push resta dirty se la pagina è cambiata nel frattempo', () => {
  const row = { id: 'p', updated_at: 'T2' };
  assert.equal(afterPush({ id: 'p', rev: 3, dirty: true }, 3, row).dirty, false);
  assert.equal(afterPush({ id: 'p', rev: 4, dirty: true }, 3, row).dirty, true);
  assert.equal(afterPush(undefined, 3, row), null);
});

test('sync: il remoto non sovrascrive modifiche locali non ancora inviate', () => {
  assert.ok(takeRemote(undefined, { updated_at: 'T1' }));
  assert.ok(!takeRemote({ dirty: true, updated_at: 'T0' }, { updated_at: 'T1' }));
  assert.ok(!takeRemote({ dirty: false, updated_at: 'T1' }, { updated_at: 'T1' }));
  assert.ok(takeRemote({ dirty: false, updated_at: 'T0' }, { updated_at: 'T1' }));
});

test('export: PDF con carta, inchiostro, evidenziatore, testo, foto e pagina PDF originale', async () => {
  const { PDFDocument } = await import('../vendor/pdf-lib.esm.min.js');
  const srcDoc = await PDFDocument.create();
  srcDoc.addPage([400, 300]);
  const src = new Blob([await srcDoc.save()]);
  const png = 'data:image/png;base64,' + readFileSync(new URL('../icons/icon-192.png', import.meta.url)).toString('base64');
  const pages = [
    { bg: 'lines', w: 595, h: 842, items: [
      stroke([[50, 50], [200, 120], [300, 60]]),
      stroke([[50, 200], [300, 200]], { t: 'hl', c: '#facc15', w: 14 }),
      { i: 't', t: 'text', x: 60, y: 300, w: 200, h: 40, s: 16, c: '#dc2626', v: 'Città è più bella 😀 ok' },
      { i: 'im', t: 'img', x: 60, y: 400, w: 96, h: 96, src: png },
    ] },
    { bg: 'pdf', pp: 0, w: 400, h: 300, items: [stroke([[10, 10], [390, 290]])] },
  ];
  const out = await exportPdf(pages, src);
  const doc = await PDFDocument.load(await out.arrayBuffer());
  assert.equal(doc.getPageCount(), 2);
  assert.deepEqual(Object.values(doc.getPage(1).getSize()), [400, 300]);
});
