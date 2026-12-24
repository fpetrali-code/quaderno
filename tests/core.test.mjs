// Test della logica pura: node --test tests/core.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  outline, svgPath, addPoint, bbox, hitStroke, inPoly, lassoPick, transform, shapePoints, recognizeShape, wrapText, paperMarks, holeMarks, PAPERS, A4, cleanPage, cleanNotebook,
} from '../js/ink.js';
import { afterPush, takeRemote } from '../js/sync.js';
import { exportPdf } from '../js/pdfdoc.js';
import { readGoodnotes, toItem } from '../js/goodnotes.js';
import { zip, packNotebook, unpackNotebook } from '../js/archive.js';
import { folderNames, checkFolderName, SHARED, MAX_NAME } from '../js/folders.js';
import { notYetSaved, backupSummary, planRestore, copyTag, copyKey } from '../js/backup.js';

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

// Larghezza a metà di un tratto dritto, misurata di traverso alla sua direzione.
function midWidth(t, dx, dy, pressure = 0.5) {
  const pts = Array.from({ length: 41 }, (_, k) => [100 + dx * k * 2, 100 + dy * k * 2, pressure]);
  const poly = outline({ t, w: 4, p: pts.flat() }), len = Math.hypot(dx, dy), [mx, my] = pts[20];
  const near = poly.filter(([x, y]) => Math.abs((x - mx) * dx + (y - my) * dy) / len < 8);
  const side = near.map(([x, y]) => ((x - mx) * -dy + (y - my) * dx) / len);
  return Math.max(...side) - Math.min(...side);
}

test('stilografica: sottile lungo il taglio del pennino, piena di traverso, più larga se si preme', () => {
  const thin = midWidth('fountain', 1, -1), full = midWidth('fountain', 1, 1);
  assert.ok(full > thin * 1.7, `${full} contro ${thin}`);
  assert.ok(midWidth('fountain', 1, 1, 0.9) > midWidth('fountain', 1, 1, 0.2) * 1.7);
  assert.ok(Math.abs(midWidth('pen', 1, -1) - midWidth('pen', 1, 1)) < 0.1, 'la penna normale non dipende dalla direzione');
});

test('stilografica: anche un punto e un accento restano visibili', () => {
  assert.ok(svgPath(outline({ t: 'fountain', w: 2, p: [20, 20, 0.5] })).length > 10);
  const [x0, , x1] = outline({ t: 'fountain', w: 2, p: [20, 20, 0.5, 22, 21, 0.5] }).reduce(([a, , b], [x]) => [Math.min(a, x), 0, Math.max(b, x)], [Infinity, 0, -Infinity]);
  assert.ok(x1 - x0 > 1.5);
});

test('stilografica: con pochi punti il tratto resta pieno al centro, non si assottiglia da un capo all\'altro', () => {
  const poly = outline({ t: 'fountain', w: 4, p: [0, 0, 0.5, 50, 50, 0.5, 100, 100, 0.5] });
  const widthAt = c => { const s = poly.filter(([x, y]) => Math.abs((x + y) / 2 - c) < 4).map(([x, y]) => (x - y) / Math.SQRT2); return Math.max(...s) - Math.min(...s); };
  assert.ok(widthAt(20) > widthAt(50) * 0.9, `${widthAt(20)} contro ${widthAt(50)}`);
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

test('carte e modelli: tutti i segni dentro la pagina, in verticale e in orizzontale', () => {
  for (const [w, h] of [A4, [A4[1], A4[0]]]) {
    for (const k of Object.keys(PAPERS).filter(k => k !== 'blank')) {
      const { L, D, C, T } = paperMarks(k, w, h);
      assert.ok(L.length + D.length + C.length > 10, k);
      const xs = [...L.flatMap(l => [l[0], l[2]]), ...D.map(d => d[0]), ...C.flatMap(c => [c[0] - c[2], c[0] + c[2]]), ...T.map(x => x[0])];
      const ys = [...L.flatMap(l => [l[1], l[3]]), ...D.map(d => d[1]), ...C.flatMap(c => [c[1] - c[2], c[1] + c[2]]), ...T.map(x => x[1])];
      assert.ok(xs.every(v => v >= 0 && v <= w) && ys.every(v => v >= 0 && v <= h), k + ' ' + w);
    }
    assert.ok(holeMarks(h).every(([x, y]) => x > 0 && y > 6 && y < h - 6));
  }
  assert.equal(paperMarks('blank', ...A4).L.length, 0);
  assert.deepEqual(paperMarks('cornell', ...A4).T.map(x => x[2]), ['Titolo e data', 'Parole chiave e domande', 'Appunti', 'Riassunto']);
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
  const out = await exportPdf(pages, () => src);
  const doc = await PDFDocument.load(await out.arrayBuffer());
  assert.equal(doc.getPageCount(), 2);
  assert.deepEqual(Object.values(doc.getPage(1).getSize()), [400, 300]);
});

// ---------- import ----------

import { deflateRawSync } from 'node:zlib';
import { unzip, breakLines } from '../js/importers.js';

// Zip minimale (CRC a zero: il lettore non lo controlla).
function makeZip(files) {
  const enc = new TextEncoder(), locals = [], central = [];
  let off = 0;
  for (const [name, text, deflate] of files) {
    const n = enc.encode(name), raw = enc.encode(text), data = deflate ? deflateRawSync(raw) : raw;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(deflate ? 8 : 0, 8);
    lh.writeUInt32LE(data.length, 18); lh.writeUInt32LE(raw.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(deflate ? 8 : 0, 10);
    ch.writeUInt32LE(data.length, 20); ch.writeUInt32LE(raw.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, data);
    central.push(ch, n);
    off += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return new Uint8Array(Buffer.concat([...locals, cd, end]));
}

test('zip: legge file salvati e compressi, anche in sottocartelle', async () => {
  const z = await unzip(new Blob([makeZip([['Corso/Lezione 1.pdf', 'uno', false], ['Corso/Lezione 2.pdf', 'due due due due due', true], ['vuota/', '', false]])]));
  assert.deepEqual([...z.keys()], ['Corso/Lezione 1.pdf', 'Corso/Lezione 2.pdf']);
  assert.equal(new TextDecoder().decode(await z.get('Corso/Lezione 1.pdf')()), 'uno');
  assert.equal(new TextDecoder().decode(await z.get('Corso/Lezione 2.pdf')()), 'due due due due due');
  await assert.rejects(unzip(new Blob([new Uint8Array(50)])), /zip non valido/);
});

test('impaginazione: va a capo entro la larghezza, spezza le parole lunghe, rispetta gli a capo', async () => {
  const { PDFDocument, StandardFonts } = await import('../vendor/pdf-lib.esm.min.js');
  const doc = await PDFDocument.create(), r = await doc.embedFont(StandardFonts.Helvetica);
  const F = { r, b: await doc.embedFont(StandardFonts.HelveticaBold), i: r, bi: r };
  const lines = breakLines([
    { t: 'Questa è una frase abbastanza lunga da andare a capo più volte ', size: 12 },
    { t: 'grassetto', size: 12, b: true },
    { br: true, size: 12 },
    { t: 'Supercalifragilistichespiralidoso', size: 12 },
  ], 100, F);
  assert.ok(lines.length >= 5);
  for (const l of lines) assert.ok(l.w <= 100.01, `riga troppo larga: ${l.w}`);
  assert.ok(lines.some(l => l.parts.some(p => p.f === F.b && p.t === 'grassetto')));
  assert.equal(breakLines([{ t: '', size: 11 }], 100, F).length, 1); // paragrafo vuoto = una riga vuota
});

test('lazo: non seleziona le immagini importate come pagina', () => {
  const items = [{ i: 'bg', t: 'img', x: 0, y: 0, w: 100, h: 100, lock: true }, { i: 'im', t: 'img', x: 10, y: 10, w: 20, h: 20 }];
  assert.deepEqual(lassoPick(items, [[0, 0], [100, 0], [100, 100], [0, 100]]), ['im']);
});

test('export: pagine da due PDF diversi nello stesso quaderno', async () => {
  const { PDFDocument } = await import('../vendor/pdf-lib.esm.min.js');
  const mk = async size => { const d = await PDFDocument.create(); d.addPage(size); d.addPage(size); return new Blob([await d.save()]); };
  const blobs = { '': await mk([400, 300]), f2: await mk([200, 500]) };
  const pages = [
    { bg: 'pdf', pp: 1, w: 400, h: 300, items: [] },
    { bg: 'pdf', pp: 0, pf: 'f2', w: 200, h: 500, items: [stroke([[10, 10], [150, 400]])] },
  ];
  const doc = await PDFDocument.load(await (await exportPdf(pages, k => blobs[k])).arrayBuffer());
  assert.deepEqual(doc.getPages().map(p => Object.values(p.getSize())), [[400, 300], [200, 500]]);
});

// Mini quaderno .goodnotes: campi protobuf come [numero, valore]; stringhe, byte ed elenchi hanno la lunghezza davanti, i numeri sono float.
const vint = n => { const o = []; while (n > 127) { o.push((n % 128) | 128); n = Math.floor(n / 128); } return Buffer.from([...o, n]); };
const len = b => Buffer.concat([vint(b.length), b]);
const pb = fields => Buffer.concat(fields.flatMap(([n, v]) => {
  if (typeof v === 'number') { const b = Buffer.alloc(4); b.writeFloatLE(v); return [vint(n * 8 + 5), b]; }
  return [vint(n * 8 + 2), len(Array.isArray(v) ? pb(v) : Buffer.from(v))];
}));
const stream = (...recs) => Buffer.concat(recs.map(r => len(pb(r))));

test('goodnotes: ordine delle pagine, pagine e tratti eliminati, tratto, forma, testo, elementi sconosciuti', async () => {
  const u = n => `00000000-0000-0000-0000-0000000000${n}`;
  // tratto a sfera largo 4, da (10,10) a (90,10), dentro un blocco non compresso
  const g = Buffer.alloc(200);
  let o = g.write('tpl\0\0\0\0\0vuA(v)A(S(uu))A(S(uuuu))\0', 'latin1');
  const u16 = v => { o = g.writeUInt16LE(v, o); }, u32 = v => { o = g.writeUInt32LE(v, o); }, f32 = v => { o = g.writeFloatLE(v, o); };
  u16(1); f32(4); u32(2); u16(0); u16(1); u32(1); f32(10); f32(10); u32(1); f32(50); f32(10); f32(90); f32(10);
  const head = Buffer.from('bv4-\0\0\0\0'); head.writeUInt32LE(o, 4);
  const geo = Buffer.concat([head, g.subarray(0, o), Buffer.from('bv4$')]);
  const meta = (id, dead) => [[1, id], ...(dead ? [[3, 1]] : []), [8, 'x'], [9, 'x']];
  const page = (id, key) => [[1, id], [54, [[2, id], [3, [[1, u('90')]]], [4, [[1, key]]]]]];
  const red = [[1, 1], [4, 1]];
  const files = {
    'index.notes.pb': stream([[1, u('11')]], [[1, u('21')]], [[1, u('31')]]),
    'index.events.pb': stream(
      [[1, 'l'], [2, [[2, u('90')], [4, 'SFONDO'], [8, [[1, 800], [2, 1000]]]]]],
      page(u('10'), 'b'), page(u('20'), 'a'), page(u('30'), 'c'),
      [[1, 'e'], [56, [[2, u('30')], [3, [[1, 1]]]]]],
    ),
    ['notes/' + u('11')]: stream(
      meta(u('a1')), [[7, [[1, u('a1')], [2, geo], [4, red]]]],
      meta(u('a2'), true), [[7, [[1, u('a2')], [2, geo], [4, red]]]],
      meta(u('a3')), [[7, [[1, u('a3')], [4, red], [9, [[3, [[1, [[1, 50], [2, 50]]], [2, [[1, 20], [2, 10]]]]], [15, 2]]]]]],
      meta(u('a4')), [[99, [[1, u('a4')]]]],
    ),
    ['notes/' + u('21')]: stream(meta(u('b1')), [[8, [[1, u('b1')], [3, [[1, [[1, 5], [2, 6]]], [2, [[1, 100], [2, 20]]]]],
      [6, "{\\rtf1{\\fonttbl\\f0 Arial;}{\\colortbl;\\red255\\green0\\blue0;}\\f0\\fs48 \\cf1 Perch\\'e9 no\\\nciao \\u8364 ?}"]]]]),
  };
  const { pages, skipped } = await readGoodnotes(new Map(Object.entries(files).map(([k, v]) => [k, async () => new Uint8Array(v)])));
  assert.equal(pages.length, 2); // la terza è eliminata
  assert.deepEqual(pages[0].bg, { att: 'SFONDO', n: 1 });
  assert.equal(pages[0].w, 800);
  assert.deepEqual(pages[0].els, [{ k: 'text', x: 5, y: 6, w: 100, v: 'Perché no\nciao €', s: 24, c: '#ff0000' }]);
  assert.equal(skipped, 1); // il tipo 99
  assert.equal(pages[1].els.length, 2); // il tratto eliminato non torna
  const it = toItem(pages[1].els[0], 0.5, 0.5, 'i');
  assert.deepEqual([it.t, it.c, it.w, it.p.slice(0, 2), it.p.slice(-3, -1)], ['pen', '#ff0000', 2, [5, 5], [45, 5]]);
  const ys = outline(it).filter(([x]) => x > 15 && x < 35).map(p => p[1]);
  assert.ok(Math.abs(Math.max(...ys) - Math.min(...ys) - 2) < 0.1, 'spessore disegnato: 4 unità a metà scala = 2 punti');
  assert.deepEqual(toItem(pages[1].els[1], 1, 1, 'i').p.slice(0, 2), [40, 45]); // rettangolo 20 x 10 centrato in (50, 50)
  await assert.rejects(readGoodnotes(new Map()), /non è un quaderno/);
});

test('cartelle: elenco senza doppioni, comprese le vuote, con i condivisi in fondo', () => {
  assert.deepEqual(folderNames(['Lavoro', '', SHARED, 'Lavoro'], ['Vuota', 'Lavoro', 'Casa']), ['Casa', 'Lavoro', 'Vuota', SHARED]);
});

test('cartelle: il nome è ripulito e non può essere vuoto, troppo lungo, riservato o doppio', () => {
  assert.equal(checkFolderName('  Casa ', ['Lavoro']), 'Casa');
  assert.equal(checkFolderName('lavoro', ['Lavoro'], 'Lavoro'), 'lavoro'); // rinomina: cambiano solo le maiuscole
  assert.throws(() => checkFolderName('  ', []), /Scrivi un nome/);
  assert.throws(() => checkFolderName('x'.repeat(MAX_NAME + 1), []), /al massimo/);
  assert.throws(() => checkFolderName(SHARED.toUpperCase(), []), /riservato/);
  assert.throws(() => checkFolderName('LAVORO', ['Lavoro']), /Esiste già/);
});

test('copia .grafitenote: andata e ritorno con file, identificativi nuovi e contenuti non fidati ripuliti', async () => {
  const n = { id: 'N', title: 'Prova', folder: 'Casa', pdf: true, pdfPending: true, dirty: true, rev: 7, pages: ['P', 'Q'], files: [{ id: 'F', kind: 'audio', name: 'voce.m4a', mime: 'audio/mp4', size: 3 }, { id: 'G', kind: 'pdf', name: 'g.pdf' }] };
  const img = src => ({ i: 'x', t: 'img', x: 0, y: 0, w: 1, h: 1, src });
  const pages = [{ id: 'P', nb: 'N', bg: 'lines', pc: '"><img onerror=1>', w: 10, h: 20, items: [stroke([[1, 2]]), img('https://spia.example/a.png'), img('data:image/png;base64,AA')] }, { id: 'Q', nb: 'N', bg: 'pdf', pp: 0, pf: 'G', w: 5, h: 5, items: [] }];
  const data = { '': 'origine', F: 'aud', G: 'secondo' };
  const file = await packNotebook(n, pages, async k => new Blob([data[k]]));
  let k = 0;
  const out = await unpackNotebook(file, () => 'nuovo' + k++);
  assert.equal(out.notebook.title, 'Prova');
  assert.ok(!['N', 'P', 'Q', 'F', 'G'].some(x => JSON.stringify([out.notebook.id, out.notebook.pages, out.notebook.files.map(f => f.id)]).includes(`"${x}"`)));
  assert.deepEqual(out.pages.map(p => p.id), out.notebook.pages);
  assert.equal(out.pages[0].pc, '');
  assert.deepEqual(out.pages[0].items.map(i => i.t), ['pen', 'img']);
  assert.equal(await out.blobs.get(out.notebook.id).text(), 'origine');
  assert.equal(await out.blobs.get(out.pages[1].pf).text(), 'secondo');
  await assert.rejects(packNotebook(n, pages, async () => null), /non è su questo dispositivo/); // mai una copia incompleta
  await assert.rejects(unpackNotebook(await zip([['a.txt', new Blob(['x'])]]), () => 'z'), /non è una copia/);
});

test('forme a mano: linea, rettangolo ed ellisse si raddrizzano, la scrittura no', () => {
  const wobble = p => p.map((v, k) => (k % 3 === 2 ? v : v + Math.sin(k * 1.7) * 1.5));
  const box = p => { const b = bbox({ t: 'shape', w: 0, p }); return [b[2] - b[0], b[3] - b[1]].map(Math.round); };
  const line = recognizeShape(wobble(shapePoints('line', 0, 0, 100, 40)));
  assert.ok(line.length < 100 && Math.abs(line[line.length - 3] - 100) < 3);
  const rect = recognizeShape(wobble(shapePoints('rect', 10, 10, 110, 70)));
  const onEdge = (p, k) => p[k] === Math.min(...p.filter((_, i) => i % 3 === 0)) || p[k] === Math.max(...p.filter((_, i) => i % 3 === 0));
  assert.ok(rect.filter((_, k) => k % 3 === 0 && onEdge(rect, k)).length > 10, 'lati verticali dritti');
  const ell = recognizeShape(wobble(shapePoints('ellipse', 10, 10, 110, 70)));
  assert.equal(ell.length, 65 * 3);
  assert.ok(Math.abs(box(ell)[0] - 100) < 5);
  assert.equal(recognizeShape(shapePoints('ellipse', 0, 0, 8, 8)), null); // una "o"
  assert.equal(recognizeShape(Array.from({ length: 60 }, (_, i) => [i * 2, 20 * Math.sin(i / 3), 0.5]).flat()), null); // onda
  assert.equal(recognizeShape(shapePoints('line', 0, 0, 0, 80).concat(shapePoints('line', 0, 80, 60, 80))), null); // una "L"
});

test('righe dal server: contenuti ostili o malformati di un quaderno condiviso vengono ripuliti', () => {
  const bad = '"><img src=x onerror=alert(1)>', img = src => ({ i: 'x', t: 'img', src });
  const good = [stroke([[1, 2]]), { t: 'text', c: '#000000', v: 'ciao' }, img('data:image/png;base64,AA')];
  const p = cleanPage({ id: 'P', bg: 'lines', pc: bad, items: [...good, null, 7, img('https://spia.example/a.png'), img('C:/segreto.png'), { t: 'text', c: '#000000', v: {} }, stroke([[1, 2]], { c: bad }), stroke([['a', 2]])] });
  assert.equal(p.pc, '');
  assert.deepEqual(p.items, good);
  assert.deepEqual(cleanPage({ bg: 'blank', pc: '#fbf6e9', items: null }).items, []);
  const n = cleanNotebook({ id: 'N', title: null, folder: 'Casa', pages: ['a-1', bad, 3.5, null], files: [{ id: bad, name: 'x' }, { id: 'f1', name: 5, size: 2 }, null] });
  assert.deepEqual(n, { id: 'N', title: '', folder: 'Casa', pages: ['a-1'], files: [{ id: 'f1', name: '5', size: 2 }] });
  assert.deepEqual(cleanNotebook({ pages: null, files: null }).pages, []);
});

// ---------- tratti, riempimento, tabelle e grafici ----------

import { strokeSvg, fillAt, SHAPES } from '../js/ink.js';
import { gridMarks, gridText, num, ticks, frame, tableHeight } from '../js/grid.js';

const W = (t, s) => t.length * s * 0.5;
const grid = (k, r, extra = {}) => ({ i: 'g', t: 'grid', k, r, hd: true, title: '', v: gridText({ title: '', r }), c: '#257de0', w: 0.7, s: 12, p: shapePoints('rect', 50, 50, 450, 300), ...extra });

test('tratteggio: più pezzi, puntini compresi, e un tratto enorme non blocca il disegno', () => {
  const s = stroke([[0, 0], [100, 0]]), pieces = d => strokeSvg({ ...s, d }).split('M').length - 1;
  assert.ok(pieces('dash') > 5 && pieces('dot') > 15);
  assert.ok(strokeSvg({ ...s, p: [5, 5, 0.5], d: 'dot' }));
  assert.ok(strokeSvg({ ...s, w: 0, d: 'dot', p: [0, 0, 0.5, 1e9, 0, 0.5] }).length < 5e6);
  for (const t of ['pencil', 'marker', 'brush']) assert.match(strokeSvg({ ...s, t }), /^M[\d.\- MLQZ]+Z$/);
});

test('forme del menu: tutte disegnabili, dentro il riquadro anche trascinando al contrario', () => {
  for (const kind of Object.values(SHAPES).flatMap(Object.keys)) {
    for (const [a, b, c, d] of [[100, 100, 200, 160], [200, 160, 100, 100]]) {
      const p = shapePoints(kind, a, b, c, d);
      assert.ok(p.every(Number.isFinite), kind);
      assert.match(strokeSvg({ t: 'shape', w: 2, p }), /^M[\d.\- MLZ]+Z$/, kind);
      if (kind === 'square' || kind === 'circle') continue; // lato = trascinamento più lungo
      const o = bbox({ w: 0, p });
      assert.ok(o[0] >= 90 && o[1] >= 90 && o[2] <= 210 && o[3] <= 170, `${kind} ${o}`);
    }
    assert.ok(!strokeSvg({ t: 'shape', w: 2, p: shapePoints(kind, 5, 5, 5, 5) }).includes('NaN'), kind);
  }
});

test('riempimento: la forma più piccola sotto il dito, sotto la scrittura e sopra le forme piene più grandi', () => {
  const box = (i, a, b, f) => ({ i, t: 'shape', c: '#000000', w: 1, p: shapePoints('rect', a, a, b, b), ...(f && { f }) });
  const word = { ...stroke([[45, 45], [55, 50]]), i: 'w' }, items = [word, box('big', 0, 100), box('small', 40, 60)];
  const one = fillAt(items, 50, 52, '#ff0000');
  assert.deepEqual(one.map(it => it.i), ['small', 'w', 'big']);
  const two = fillAt(one, 10, 10, '#00ff00');
  assert.deepEqual(two.map(it => [it.i, it.f]), [['big', '#00ff00'], ['small', '#ff0000'], ['w', undefined]]);
  assert.equal(fillAt(two, 10, 10, '#00ff00').find(it => it.i === 'big').f, undefined);
  assert.equal(fillAt(items, 300, 300, '#ff0000'), null);
  assert.equal(fillAt([{ ...box('l', 0, 100), p: shapePoints('line', 0, 0, 100, 100) }], 50, 50, '#ff0000'), null);
});

test('numeri scritti all\'italiana e tacche tonde', () => {
  assert.deepEqual(['1.250,5', '1.250', '12 %', '€ 30', '-3', '0.125', '2.5', '', 'abc', '1e400'].map(num), [1250.5, 1250, 12, 30, -3, 0.125, 2.5, null, null, null]);
  assert.deepEqual(ticks(0, 21), [0, 10, 20, 30]);
  for (const [a, b] of [[-9, 7], [5, 5], [0, 1e-9], [1e14, 1e14 + 0.01], [-1e14, 1e14]]) assert.ok(ticks(a, b).length >= 2 && ticks(a, b).every(Number.isFinite));
});

test('tabelle e grafici: segni validi dentro la cornice, anche con celle vuote, testi lunghi e serie mancanti', () => {
  const r = [['', 'Entrate', 'Uscite'], ['Parolalunghissimasenzaspazi'.repeat(4), '1.200', '-3'], ['Feb', '', '7'], ['', '', '']];
  for (const it of [...['table', 'bar', 'line', 'pie'].map(k => grid(k, r, { title: 'Titolo' })), grid('table', [['']]), grid('bar', [['']]), grid('pie', [['a'], ['b']]), grid('line', [['', 'x'], ['a', '5']])]) {
    const marks = gridMarks(it, W), [x0, , x1] = frame(it);
    assert.ok(marks.length, it.k);
    for (const m of marks) {
      if (m.d) assert.match(m.d, /^M[\d.\- MLQZ]+Z$/);
      else assert.ok(Number.isFinite(m.x + m.y) && m.x >= x0 - 1 && m.x + W(m.v, m.s) <= x1 + 1, `${it.k}: ${m.v} ${m.x}`);
    }
  }
  assert.ok(tableHeight(r, 400, 12, W) > tableHeight(r.slice(2), 400, 12, W));
  const big = transform(grid('table', r), 10, 0, 2, 50, 50);
  assert.equal(big.s, 24);
  assert.equal(hitStroke(big, 60, 50, 5), false);
});

test('tabelle dal server: quelle malformate vengono scartate', () => {
  const ok = grid('table', [['a', 'b'], ['c', 'd']]);
  const bad = [{ k: 'x' }, { r: [['a'], ['b', 'c']] }, { r: [[1]] }, { r: [] }, { s: 0 }, { title: null }, { c: '#abc' }, { p: [1, 2, 0.5] }].map(e => ({ ...ok, ...e }));
  assert.deepEqual(cleanPage({ bg: 'blank', items: [ok, ...bad, stroke([[1, 2]], { f: 'url(x)' })] }).items, [ok]);
});

test('export: tabella, grafico, riempimento e tratti nuovi finiscono nel PDF', async () => {
  const items = [grid('table', [['Città', '😀'], ['a', '1']]), grid('pie', [['', 'v'], ['a', '1'], ['b', '2']]), stroke([[0, 0], [50, 50]], { t: 'pencil' }), stroke([[0, 0], [50, 50]], { d: 'dot' }),
    { i: 's', t: 'shape', c: '#000000', w: 2, f: '#ffcc00', p: shapePoints('star', 10, 10, 90, 90) }];
  const { PDFDocument } = await import('../vendor/pdf-lib.esm.min.js');
  assert.equal((await PDFDocument.load(await (await exportPdf([{ bg: 'blank', w: 595, h: 842, items }], () => null)).arrayBuffer())).getPageCount(), 1);
});

test('backup: in coda solo i quaderni mai salvati, senza ripeterli', () => {
  assert.deepEqual(notYetSaved(['a', 'b', 'c'], { saved: { a: 'x' }, pending: ['b'] }), ['c']);
});

test('backup: lo stato dice ultimo salvataggio, coda ed errori', () => {
  const state = { last: null, pending: 0, error: null, expired: false }, date = d => 'il ' + d;
  assert.equal(backupSummary(state, null, date), 'Ancora nessun salvataggio.');
  assert.equal(backupSummary({ ...state, last: '24/12', pending: 2, error: 'spazio finito.' }, null, date), 'Ultimo salvataggio: il 24/12. Da salvare: 2 quaderni. Ultimo errore: spazio finito.');
  assert.equal(backupSummary({ ...state, pending: 1 }, { done: 3, total: 9 }, date), 'Salvo 3 di 9…');
  assert.match(backupSummary({ ...state, expired: true }, null, date), /scaduto/);
});

test('ripristino: solo le copie che mancano, mai quelle presenti o eliminate', () => {
  const file = tag => ({ name: `Note [${tag}].grafitenote` }), names = { 'dddddddd-1': 'cccccccc' };
  const known = [{ id: 'aaaaaaaa-1' }, { id: 'bbbbbbbb-1', deleted: true }, { id: 'dddddddd-1' }];
  const { todo, present, deleted } = planRestore([...['aaaaaaaa', 'bbbbbbbb', 'cccccccc', 'eeeeeeee'].map(file), { name: 'a mano.grafitenote' }], known, names);
  assert.deepEqual(todo.map(f => copyKey(f.name)), ['eeeeeeee', 'a mano.grafitenote']);
  assert.deepEqual(present.map(f => copyKey(f.name)), ['aaaaaaaa', 'cccccccc']);
  assert.deepEqual(deleted.map(f => copyKey(f.name)), ['bbbbbbbb']);
});

test('ripristino: il backup continua sul file da cui viene il quaderno', () => {
  assert.equal(copyTag('dddddddd-1', { 'dddddddd-1': 'cccccccc' }), 'cccccccc');
  assert.equal(copyTag('dddddddd-1', { 'dddddddd-1': 'a mano.grafitenote' }), 'dddddddd');
  assert.equal(copyTag('dddddddd-1', {}), 'dddddddd');
});
