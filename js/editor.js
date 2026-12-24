// Editor di un quaderno: pagine in colonna, strumenti, zoom, pannello pagine.
import * as db from './db.js';
import * as sync from './sync.js';
import {
  uid, A4, PAPER_COLOR, LABEL_COLOR, HOLE_COLOR, holeMarks, strokeSvg, strokeAlpha, fillSvg, addPoint, paperMarks, SHAPES,
  bbox, unionBox, inBox, hitStroke, fillAt, lassoPick, transform, shapePoints, recognizeShape, wrapText,
} from './ink.js';
import { gridMarks, gridText, tableHeight, frame } from './grid.js';
import { openGrid } from './griddlg.js';
import { loadPdf, renderPdfPage, exportPdf, pdfPageSizes } from './pdfdoc.js';
import { imageData, imagePages, toPdf } from './importers.js';
import { $, esc, menu, toast, deliverFile, safeName, paperPicker, isNative, base64Of } from './ui.js';

const MAX_PX = 6e6; // pixel massimi per canvas: Safari su iPad ha un tetto alla memoria totale dei canvas
const COLORS = ['#000000', '#007aff', '#ff3b30', '#34c759', '#ff9500', '#af52de', '#ffcc00', '#5ac8fa'];
const FONT = '-apple-system, "Segoe UI", Roboto, sans-serif';

const WRITERS = ['pen', 'fountain', 'pencil', 'marker', 'brush', 'hl'];
// Spessori fine, medio e grosso di ogni strumento; il cursore arriva al doppio del grosso.
const SIZES = { pen: [1, 2, 4], fountain: [1.5, 2.5, 5], pencil: [1.2, 2, 5], marker: [3, 5, 10], brush: [5, 9, 18], hl: [8, 14, 24], shape: [1, 2, 4], eraser: [6, 12, 30] };
const DASHES = { '': ['Continuo', ''], dash: ['Tratteggiato', '3.4 3.6'], dot: ['Punteggiato', '.1 3.4'] };
const DEFAULTS = {
  tool: 'pen', writer: 'pen', shape: 'line', textSize: 16, finger: false, dash: {},
  colors: { pen: '#000000', fountain: '#000000', pencil: '#3a3a3c', marker: '#007aff', brush: '#000000', hl: '#ffcc00', shape: '#000000', text: '#000000', fill: '#ffcc00' },
  widths: Object.fromEntries(Object.entries(SIZES).map(([t, s]) => [t, s[1]])),
};
const saved = JSON.parse(localStorage.getItem('quaderno.tools') || '{}');
// colori e spessori si uniscono voce per voce: chi ha già usato l'app non ha quelli degli strumenti nuovi
const st = { ...DEFAULTS, ...saved, colors: { ...DEFAULTS.colors, ...saved.colors }, widths: { ...DEFAULTS.widths, ...saved.widths } };
if (!(st.shape in Object.assign({}, ...Object.values(SHAPES)))) st.shape = 'line';
const saveSt = () => localStorage.setItem('quaderno.tools', JSON.stringify(st));

const scroller = $('#scroller'), pagesEl = $('#pages'), panelEl = $('#ed-panel'), panelList = $('#ed-panel-list');
let nb = null, pages = [], io = null, panelIo = null, rec = null;
// PDF di origine aperti con pdf.js: chiave '' = PDF importato col quaderno, altrimenti id del PDF aggiunto (p.pf).
// null = in caricamento (o non disponibile offline: si riprova dopo qualche secondo).
const docs = new Map();
const els = new Map(); // id pagina -> { el, bg, ink, q, task }
let zoom = 1, fit = 1, zoomTimer = 0, raf = 0;
let hist = { undo: [], redo: [] }, sel = null, act = null, editing = null, clip = null;
const pathCache = new WeakMap(), imgCache = new Map();
const measureCtx = document.createElement('canvas').getContext('2d');

const live = Object.assign(document.createElement('canvas'), { className: 'live' });
const selDiv = Object.assign(document.createElement('div'), { className: 'sel' });
selDiv.innerHTML = '<div class="sel-menu"><button data-a="edit" hidden>Modifica</button><button data-a="copy">Copia</button><button data-a="dup">Duplica</button><button data-a="del">Elimina</button><button data-a="listen" hidden>Ascolta</button></div><div class="sel-handle"></div>';
selDiv.querySelector('.sel-menu').addEventListener('click', e => e.target.dataset.a && selAction(e.target.dataset.a));

const K = () => fit * zoom;
const pageById = id => pages.find(p => p.id === id);

// ---------- apertura e struttura ----------

export async function openNotebook(id, pageId) {
  const n = await db.get('notebooks', id);
  if (!n || n.deleted) return false;
  close();
  nb = n;
  hist = { undo: [], redo: [] };
  zoom = 1;
  $('#ed-title').textContent = nb.title;
  pages = await loadPages();
  build();
  if (pageId) scrollToPage(pageId);
  syncToolbar();
  place(0);
  return true;
}

export function close() {
  stopRec();
  commitText();
  clearSel();
  io?.disconnect();
  els.forEach((r, id) => unmount(id));
  els.clear();
  pagesEl.innerHTML = '';
  stopNote();
  clearTimeout(placeTimer);
  docs.forEach(d => d?.destroy());
  docs.clear();
  nb = null;
  pages = [];
}

async function loadPages() {
  const byId = new Map((await db.pagesOf(nb.id)).map(p => [p.id, p]));
  return nb.pages.map(id => byId.get(id)).filter(p => p && !p.deleted);
}

// File del quaderno (PDF di origine, allegati, audio): dal dispositivo, altrimenti dal cloud.
export async function blobOf(n, key) {
  return (await db.get('files', key || n.id)) || (await (key ? sync.fetchFile(n, key) : sync.fetchPdf(n)).catch(() => null));
}

function docFor(p) {
  const key = p.pf || '';
  if (!docs.has(key)) loadDoc(key);
  return docs.get(key) || null;
}

async function loadDoc(key) {
  docs.set(key, null);
  const id = nb.id, blob = await blobOf(nb, key);
  const doc = blob && nb?.id === id ? await loadPdf(blob).catch(() => null) : null;
  if (nb?.id !== id) return doc?.destroy();
  if (!doc) return setTimeout(() => docs.get(key) === null && docs.delete(key), 10000);
  docs.set(key, doc);
  els.forEach((r, pid) => r.ink && (pageById(pid)?.pf || '') === key && paint(pid));
  if (!panelEl.hidden) renderPanel();
}

function build(keepScroll = false) {
  const top = scroller.scrollTop;
  clearSel();
  io?.disconnect();
  els.forEach((r, id) => unmount(id));
  els.clear();
  pagesEl.innerHTML = '';
  io = new IntersectionObserver(
    es => es.forEach(e => (e.isIntersecting ? mount(e.target.dataset.id) : unmount(e.target.dataset.id))),
    { root: scroller, rootMargin: '800px 0px' },
  );
  for (const p of pages) {
    const el = document.createElement('div');
    el.className = 'page';
    el.dataset.id = p.id;
    pagesEl.append(el);
    els.set(p.id, { el });
    io.observe(el);
  }
  layout();
  scroller.scrollTop = keepScroll ? top : 0;
  counter();
  if (!panelEl.hidden) renderPanel();
}

function layout() {
  const maxW = Math.max(A4[0], ...pages.map(p => p.w));
  fit = Math.min((scroller.clientWidth - 40) / maxW, 1.5);
  const k = K();
  for (const p of pages) {
    const r = els.get(p.id);
    if (r) { r.el.style.width = p.w * k + 'px'; r.el.style.height = p.h * k + 'px'; }
  }
}

// ---------- disegno delle pagine ----------

function canvas(cls) { return Object.assign(document.createElement('canvas'), { className: cls }); }
function sizeCanvas(c, p, q) { c.width = Math.round(p.w * q); c.height = Math.round(p.h * q); }
const resolution = p => Math.min(K() * devicePixelRatio, Math.sqrt(MAX_PX / (p.w * p.h)));

function mount(id) {
  const r = els.get(id);
  if (!r || r.ink) return;
  r.bg = canvas('bg');
  r.ink = canvas('ink');
  r.el.prepend(r.bg, r.ink);
  paint(id);
}

function unmount(id) {
  const r = els.get(id);
  if (!r?.ink) return;
  r.task?.cancel();
  for (const c of [r.bg, r.ink]) { c.width = c.height = 0; c.remove(); }
  r.bg = r.ink = null;
}

function paint(id) {
  const r = els.get(id), p = pageById(id);
  if (!r?.ink || !p) return;
  r.q = resolution(p);
  sizeCanvas(r.bg, p, r.q);
  sizeCanvas(r.ink, p, r.q);
  const ctx = r.bg.getContext('2d');
  ctx.setTransform(r.q, 0, 0, r.q, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, p.w, p.h);
  const doc = p.bg === 'pdf' && docFor(p);
  if (p.bg !== 'pdf') drawPaper(ctx, p);
  else if (doc) { r.task?.cancel(); r.task = renderPdfPage(doc, p.pp, ctx, r.q); }
  else { ctx.fillStyle = '#9ca3af'; ctx.font = `14px ${FONT}`; ctx.fillText('Caricamento PDF…', 24, 36); }
  paintInk(id);
}

function drawPaper(ctx, p) {
  if (p.pc) { ctx.fillStyle = p.pc; ctx.fillRect(0, 0, p.w, p.h); }
  const { L, D, C, T } = paperMarks(p.bg, p.w, p.h);
  ctx.strokeStyle = ctx.fillStyle = PAPER_COLOR;
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  for (const [a, b, c, d] of L) { ctx.moveTo(a, b); ctx.lineTo(c, d); }
  for (const [x, y, r] of C) { ctx.moveTo(x + r, y); ctx.arc(x, y, r, 0, 7); }
  ctx.stroke();
  ctx.beginPath();
  for (const [x, y] of D) { ctx.moveTo(x + 0.9, y); ctx.arc(x, y, 0.9, 0, 7); }
  ctx.fill();
  ctx.fillStyle = LABEL_COLOR;
  ctx.font = `9px ${FONT}`;
  ctx.textBaseline = 'alphabetic';
  for (const [x, y, t] of T) ctx.fillText(t, x, y);
  if (p.holes) {
    ctx.fillStyle = HOLE_COLOR;
    ctx.beginPath();
    for (const [x, y] of holeMarks(p.h)) { ctx.moveTo(x + 6, y); ctx.arc(x, y, 6, 0, 7); }
    ctx.fill();
    ctx.stroke();
  }
}

function paintInk(id, skip) {
  const r = els.get(id), p = pageById(id);
  if (!r?.ink || !p) return;
  const ctx = r.ink.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, r.ink.width, r.ink.height);
  ctx.setTransform(r.q, 0, 0, r.q, 0, 0);
  drawItems(ctx, skip ? p.items.filter(it => !skip.has(it.i)) : p.items, () => paintInk(id, skip));
}

function drawItems(ctx, items, onImg) {
  for (const it of items) {
    ctx.globalAlpha = 1;
    if (it.t === 'grid') drawGrid(ctx, it);
    else if (it.p) {
      if (it.f) { ctx.fillStyle = it.f; ctx.fill(new Path2D(fillSvg(it))); }
      ctx.globalAlpha = strokeAlpha(it);
      ctx.fillStyle = it.c;
      ctx.fill(strokePath(it));
    }
    else if (it.t === 'text') {
      ctx.fillStyle = it.c;
      ctx.textBaseline = 'top';
      textLines(ctx, it).forEach((l, i) => ctx.fillText(l, it.x, it.y + i * it.s * 1.25));
    } else if (it.t === 'img') {
      const im = image(it.src, onImg);
      if (im) ctx.drawImage(im, it.x, it.y, it.w, it.h);
    }
  }
  ctx.globalAlpha = 1;
}

function strokePath(it) {
  let p = pathCache.get(it);
  if (!p) pathCache.set(it, (p = new Path2D(strokeSvg(it))));
  return p;
}

const textWidth = (t, s) => { measureCtx.font = `${s}px ${FONT}`; return measureCtx.measureText(t).width; };
function drawGrid(ctx, it) {
  let marks = pathCache.get(it);
  if (!marks) pathCache.set(it, (marks = gridMarks(it, textWidth).map(m => (m.d ? { ...m, path: new Path2D(m.d) } : m))));
  ctx.textBaseline = 'alphabetic';
  for (const m of marks) {
    ctx.globalAlpha = m.a ?? 1;
    ctx.fillStyle = m.c;
    if (m.path) ctx.fill(m.path);
    else { ctx.font = `${m.s}px ${FONT}`; ctx.fillText(m.v, m.x, m.y); }
  }
}

function textLines(ctx, it) {
  ctx.font = `${it.s}px ${FONT}`;
  return wrapText(it.v, it.w, t => ctx.measureText(t).width);
}

function image(src, onload) {
  let im = imgCache.get(src);
  if (!im) { im = new Image(); im.onload = onload; im.src = src; imgCache.set(src, im); }
  return im.complete && im.naturalWidth ? im : null;
}

// ---------- modifiche e annulla ----------

function commit(p, items, before = p.items) {
  hist.undo.push({ id: p.id, before, after: items });
  if (hist.undo.length > 300) hist.undo.shift();
  hist.redo = [];
  apply(p, items);
}

function apply(p, items) {
  p.items = items;
  p.txt = null; // la scrittura è cambiata: il testo per la ricerca va riletto
  paintInk(p.id);
  savePage(p);
  undoButtons();
  const th = panelEl.hidden ? null : panelList.querySelector(`[data-id="${p.id}"]`);
  if (th) thumb(th);
}

async function savePage(p) {
  p.dirty = true;
  p.rev = (p.rev || 0) + 1;
  await db.put('pages', p);
  sync.schedule();
}

async function saveNb() {
  nb.dirty = true;
  nb.rev = (nb.rev || 0) + 1;
  await db.put('notebooks', nb);
  sync.schedule();
}

function undo() {
  commitText();
  const h = hist.undo.pop(), p = h && pageById(h.id);
  if (!p) return;
  hist.redo.push(h);
  clearSel();
  apply(p, h.before);
}

function redo() {
  const h = hist.redo.pop(), p = h && pageById(h.id);
  if (!p) return;
  hist.undo.push(h);
  clearSel();
  apply(p, h.after);
}

function undoButtons() {
  $('#ed-undo').disabled = !hist.undo.length;
  $('#ed-redo').disabled = !hist.redo.length;
}

// ---------- penna, gomma, forme, lazo ----------

const pressure = e => (e.pointerType === 'pen' ? e.pressure || 0.5 : 0.5);
function pt(e, rect) { const k = K(); return [(e.clientX - rect.left) / k, (e.clientY - rect.top) / k]; }

pagesEl.addEventListener('pointerdown', e => {
  const el = e.target.closest('.page');
  if (!el || act || e.button > 0 || e.target.closest('.sel-menu, textarea')) return;
  if (st.tool === 'text') return; // ci pensa il click, qui sotto
  if (e.pointerType === 'touch' && !st.finger) return; // col dito si scorre
  const id = el.dataset.id, p = pageById(id), rect = el.getBoundingClientRect(), [x, y] = pt(e, rect);
  if (editing) commitText();
  const t = st.tool;
  e.preventDefault();
  try { el.setPointerCapture(e.pointerId); } catch {} // eventi sintetici: niente cattura, il gesto va lo stesso
  const base = { id, el, rect, pen: e.pointerType === 'pen' };
  const dash = st.dash[t] && { d: st.dash[t] };
  if (t === 'fill') {
    const items = fillAt(p.items, x, y, st.colors.fill);
    return items ? commit(p, items) : toast('Tocca dentro una forma chiusa: un rettangolo, un cerchio o un tratto che si richiude');
  }
  if (WRITERS.includes(t)) {
    act = { ...base, kind: 'draw', it: { i: uid(), t, c: st.colors[t], w: st.widths[t], ...dash, p: [] } };
    addPoint(act.it, x, y, pressure(e));
    if (rec?.nbId === nb.id) act.it.a = [rec.fid, Math.round((Date.now() - rec.t0) / 1000)]; // file audio e secondo
    holdStill(e);
  } else if (t === 'shape') {
    act = { ...base, kind: 'shape', x0: x, y0: y, it: { i: uid(), t: 'shape', c: st.colors.shape, w: st.widths.shape, ...dash, p: shapePoints(st.shape, x, y, x, y) } };
  } else if (t === 'eraser') {
    act = { ...base, kind: 'erase', before: p.items };
    eraseAt(p, x, y);
  } else if (t === 'lasso') {
    const h = sel?.pid === id && selHit(x, y);
    if (h) act = { ...base, kind: h, x0: x, y0: y, box: unionBox(selItems()) };
    else { clearSel(); act = { ...base, kind: 'lasso', poly: [[x, y]] }; }
  }
  if (!act) return;
  const r = els.get(id);
  if (!r.ink) mount(id);
  el.append(live);
  sizeCanvas(live, p, r.q);
  drawLive();
});

// Il testo si apre al click e non al pointerdown: subito dopo il pointerdown il browser sposta il fuoco
// sulla pagina, e la casella appena creata si chiuderebbe vuota. Il click arriva solo per un tocco fermo,
// quindi vale anche col dito senza intralciare lo scorrimento, e su iPad basta ad aprire la tastiera.
pagesEl.addEventListener('click', e => {
  const el = e.target.closest('.page');
  if (st.tool !== 'text' || !el || e.target.closest('.sel-menu, textarea')) return;
  if (editing) commitText();
  const id = el.dataset.id, p = pageById(id), [x, y] = pt(e, el.getBoundingClientRect());
  const hit = p.items.findLast(it => (it.t === 'text' || it.t === 'grid') && inBox(bbox(it), x, y));
  if (hit?.t === 'grid') return editGrid(id, hit);
  editText(id, hit || { i: uid(), t: 'text', x, y, w: Math.max(80, Math.min(320, p.w - x - 12)), h: st.textSize * 1.25, s: st.textSize, c: st.colors.text, v: '' }, !hit);
});

pagesEl.addEventListener('pointermove', e => {
  if (!act) return;
  const [x, y] = pt(e, act.rect), p = pageById(act.id);
  if (act.snapped) return;
  if (act.kind === 'draw') {
    if (Math.hypot(e.clientX - act.still[0], e.clientY - act.still[1]) > 4) holdStill(e);
    for (const ev of e.getCoalescedEvents?.() || [e]) addPoint(act.it, ...pt(ev, act.rect), pressure(ev));
    act.pred = (e.getPredictedEvents?.() || []).flatMap(ev => [...pt(ev, act.rect), pressure(ev)]);
  }
  else if (act.kind === 'shape') { act.x1 = x; act.y1 = y; act.it.p = shapePoints(st.shape, act.x0, act.y0, x, y); }
  else if (act.kind === 'erase') eraseAt(p, x, y);
  else if (act.kind === 'lasso') act.poly.push([x, y]);
  else if (act.kind === 'move' || act.kind === 'scale') {
    if (!act.moved) paintInk(act.id, sel.ids); // nasconde gli originali mentre li trascini
    const [a, b] = act.box;
    act.moved = act.kind === 'move'
      ? selItems().map(it => transform(it, x - act.x0, y - act.y0))
      : selItems().map(it => transform(it, 0, 0, Math.max(0.1, Math.hypot(x - a, y - b) / Math.hypot(act.x0 - a, act.y0 - b)), a, b));
    showSel(act.moved);
  }
  drawLive();
});

// Penna tenuta ferma a fine tratto: linee, rettangoli ed ellissi fatti a mano diventano dritti.
let holdTimer = 0;
function holdStill(e) {
  clearTimeout(holdTimer);
  if (act.it.t === 'hl') { act.still = [e.clientX, e.clientY]; return; }
  act.still = [e.clientX, e.clientY];
  holdTimer = setTimeout(() => {
    const p = act?.kind === 'draw' && recognizeShape(act.it.p);
    if (!p) return;
    act.it = { ...act.it, t: 'shape', p };
    act.kind = 'shape';
    act.snapped = true;
    act.pred = null;
    drawLive();
  }, 600);
}

function endAct() {
  clearTimeout(holdTimer);
  if (!act) return;
  const a = act, p = pageById(a.id);
  act = null;
  live.remove();
  if (!p) return;
  // forma con un solo tocco: misura già pronta, centrata nel punto
  if (a.kind === 'shape' && !a.snapped && Math.hypot((a.x1 ?? a.x0) - a.x0, (a.y1 ?? a.y0) - a.y0) < 5) a.it.p = shapePoints(st.shape, a.x0 - 60, a.y0 - 40, a.x0 + 60, a.y0 + 40);
  if (a.kind === 'draw' || a.kind === 'shape') commit(p, [...p.items, a.it]);
  else if (a.kind === 'erase') { if (p.items !== a.before) commit(p, p.items, a.before); }
  else if (a.kind === 'lasso') { const ids = lassoPick(p.items, a.poly); if (ids.length) setSel(a.id, ids); }
  else if (a.moved) {
    const m = new Map(a.moved.map(it => [it.i, it]));
    commit(p, p.items.map(it => m.get(it.i) || it));
    showSel();
  }
}
pagesEl.addEventListener('pointerup', endAct);
pagesEl.addEventListener('pointercancel', endAct);

// Annulla il gesto in corso senza salvarlo (es. arriva un secondo dito per lo zoom).
function cancelAct() {
  if (!act) return;
  const a = act, p = pageById(a.id);
  act = null;
  live.remove();
  if (a.kind === 'erase' && p) p.items = a.before;
  if (p) paintInk(p.id);
  if (sel) showSel();
}

function drawLive() {
  if (raf) return;
  raf = requestAnimationFrame(() => {
    raf = 0;
    if (!act) return;
    const q = els.get(act.id).q, ctx = live.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, live.width, live.height);
    ctx.setTransform(q, 0, 0, q, 0, 0);
    if (act.it) {
      ctx.globalAlpha = strokeAlpha(act.it);
      ctx.fillStyle = act.it.c;
      const it = act.pred?.length ? { ...act.it, p: [...act.it.p, ...act.pred] } : act.it;
      ctx.fill(new Path2D(strokeSvg(it, act.kind === 'shape')));
      ctx.globalAlpha = 1;
    } else if (act.kind === 'lasso') {
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#007aff';
      ctx.lineWidth = 1.2 / K();
      ctx.beginPath();
      act.poly.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
    } else if (act.moved) drawItems(ctx, act.moved);
  });
}

function eraseAt(p, x, y) {
  const r = st.widths.eraser / 2, keep = p.items.filter(it => !hitStroke(it, x, y, r));
  if (keep.length !== p.items.length) { p.items = keep; paintInk(p.id); }
}

// ---------- selezione ----------

function selItems() {
  const p = sel && pageById(sel.pid);
  return p ? p.items.filter(it => sel.ids.has(it.i)) : [];
}

const selGrid = () => { const its = selItems(); return its.length === 1 && its[0].t === 'grid' ? its[0] : null; };

function setSel(pid, ids) { sel = { pid, ids: new Set(ids) }; showSel(); }

function clearSel() { sel = null; selDiv.remove(); }

function showSel(items) {
  if (!sel) return;
  const b = unionBox(items || selItems()), r = els.get(sel.pid);
  if (!b || !r) return clearSel();
  selDiv.querySelector('[data-a=listen]').hidden = !noteAudio();
  selDiv.querySelector('[data-a=edit]').hidden = !selGrid();
  const k = K();
  Object.assign(selDiv.style, { left: b[0] * k - 4 + 'px', top: b[1] * k - 4 + 'px', width: (b[2] - b[0]) * k + 8 + 'px', height: (b[3] - b[1]) * k + 8 + 'px' });
  if (selDiv.parentNode !== r.el) r.el.append(selDiv);
}

function selHit(x, y) {
  const b = unionBox(selItems());
  if (!b) return null;
  const tol = 18 / K();
  if (Math.abs(x - b[2]) < tol && Math.abs(y - b[3]) < tol) return 'scale';
  return inBox([b[0] - tol / 2, b[1] - tol / 2, b[2] + tol / 2, b[3] + tol / 2], x, y) ? 'move' : null;
}

function selAction(a) {
  const p = sel && pageById(sel.pid);
  if (!p) return;
  if (a === 'listen') playNote();
  if (a === 'edit') editGrid(p.id, selGrid());
  if (a === 'del') { commit(p, p.items.filter(it => !sel.ids.has(it.i))); clearSel(); }
  if (a === 'copy') { clip = selItems(); $('#ed-paste').hidden = false; toast('Copiato: usa Incolla su qualsiasi pagina'); }
  if (a === 'dup') {
    const copies = selItems().map(it => transform({ ...it, i: uid() }, 15, 15));
    commit(p, [...p.items, ...copies]);
    setSel(p.id, copies.map(c => c.i));
  }
}

function paste() {
  const p = pages[currentIdx()];
  if (!clip || !p) return;
  const copies = clip.map(it => ({ ...it, i: uid() }));
  commit(p, [...p.items, ...copies]);
  setTool('lasso');
  setSel(p.id, copies.map(c => c.i));
}

// ---------- testo e immagini ----------

function editText(id, it, isNew) {
  const r = els.get(id), k = K(), ta = document.createElement('textarea');
  ta.className = 'text-edit';
  ta.value = it.v;
  ta.setAttribute('aria-label', 'Testo');
  Object.assign(ta.style, { left: it.x * k + 'px', top: it.y * k + 'px', width: it.w * k + 'px', fontSize: it.s * k + 'px', color: it.c, fontFamily: FONT });
  const grow = () => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 'px'; };
  ta.addEventListener('input', grow);
  ta.addEventListener('blur', () => commitText());
  r.el.append(ta);
  editing = { id, it, isNew, ta };
  paintInk(id, new Set([it.i]));
  ta.focus();
  grow();
}

function commitText() {
  if (!editing) return;
  const { id, it, isNew, ta } = editing;
  editing = null;
  ta.remove();
  const p = pageById(id);
  if (!p) return;
  const v = ta.value.replace(/\s+$/, '');
  if (!v) return isNew ? paintInk(id) : commit(p, p.items.filter(x => x.i !== it.i));
  const nit = { ...it, v };
  nit.h = textLines(measureCtx, nit).length * nit.s * 1.25;
  if (!isNew && v === it.v && nit.c === it.c) return paintInk(id);
  commit(p, isNew ? [...p.items, nit] : p.items.map(x => (x.i === it.i ? nit : x)));
}

async function insertImage(file) {
  const im = await imageData(file);
  const p = pages[currentIdx()];
  const w = Math.min(p.w * 0.6, im.w / 2), h = (w * im.h) / im.w;
  const it = { i: uid(), t: 'img', x: (p.w - w) / 2, y: Math.max(20, (p.h - h) / 2), w, h, src: im.src };
  commit(p, [...p.items, it]);
  setTool('lasso');
  setSel(p.id, [it.i]);
}

// Tabella o grafico: nuovo ({ k }) al centro della pagina, oppure uno esistente da modificare al suo posto.
function editGrid(id, old) {
  openGrid(old, data => {
    const p = pageById(id);
    if (!p) return;
    const s = old.s || 12, isNew = !old.p, table = data.k === 'table';
    let [x, y, x1, y1] = isNew ? [0, 0, 0, 0] : frame(old);
    let w = isNew ? Math.min(p.w - 80, table ? data.r[0].length * 130 : 420) : x1 - x, h = y1 - y;
    if (table) h = tableHeight(data.r, w, s, textWidth);
    else if (isNew || old.k === 'table') h = w * 0.62;
    if (isNew) { x = (p.w - w) / 2; y = Math.max(20, (p.h - h) / 2); }
    const it = { i: old.i || uid(), t: 'grid', c: old.c || (table ? '#8e8e93' : '#257de0'), w: old.w || 0.7, s, ...data, v: gridText(data), p: shapePoints('rect', x, y, x + w, y + h) };
    commit(p, isNew ? [...p.items, it] : p.items.map(o => (o.i === it.i ? it : o)));
    setTool('lasso');
    setSel(p.id, [it.i]);
  });
}

// ---------- zoom, gesti, scorrimento ----------

function setZoom(z, cx = scroller.clientWidth / 2, cy = scroller.clientHeight / 2) {
  z = Math.min(4, Math.max(0.5, z));
  if (Math.abs(z - zoom) < 0.001) return;
  commitText();
  const ratio = z / zoom, sx = scroller.scrollLeft + cx, sy = scroller.scrollTop + cy;
  zoom = z;
  layout();
  scroller.scrollLeft = sx * ratio - cx;
  scroller.scrollTop = sy * ratio - cy;
  if (sel) showSel();
  clearTimeout(zoomTimer);
  zoomTimer = setTimeout(() => els.forEach((r, id) => r.ink && paint(id)), 200);
}

let pinch = null, tap3 = 0;
// Con lo strumento Testo la matita deve poter generare un click, che preventDefault sul tocco annullerebbe.
const drawingTouch = e => act?.pen || (st.tool !== 'text' && [...e.touches].some(t => t.touchType === 'stylus'));
const dist = ts => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
const midOf = ts => [(ts[0].clientX + ts[1].clientX) / 2, (ts[0].clientY + ts[1].clientY) / 2];

scroller.addEventListener('touchstart', e => {
  // la matita (e il palmo mentre si scrive) non devono far scorrere la pagina
  if (drawingTouch(e)) { e.preventDefault(); return; }
  if (st.finger && e.touches.length === 1 && st.tool !== 'text') e.preventDefault();
  if (e.touches.length === 2) {
    e.preventDefault();
    cancelAct();
    pinch = { d: dist(e.touches), z: zoom, m: midOf(e.touches), t: Date.now(), moved: false };
  }
  if (e.touches.length === 3) { pinch = null; tap3 = Date.now(); }
}, { passive: false });

scroller.addEventListener('touchmove', e => {
  if (drawingTouch(e)) { e.preventDefault(); return; }
  if (!pinch || e.touches.length !== 2) return;
  e.preventDefault();
  const d = dist(e.touches), m = midOf(e.touches), rect = scroller.getBoundingClientRect();
  if (Math.abs(d - pinch.d) > 12 || Math.hypot(m[0] - pinch.m[0], m[1] - pinch.m[1]) > 12) pinch.moved = true;
  if (!pinch.moved) return;
  setZoom(pinch.z * (d / pinch.d), m[0] - rect.left, m[1] - rect.top);
  scroller.scrollLeft -= m[0] - (pinch.last || pinch.m)[0];
  scroller.scrollTop -= m[1] - (pinch.last || pinch.m)[1];
  pinch.last = m;
}, { passive: false });

scroller.addEventListener('touchend', e => {
  if (e.touches.length) return;
  if (pinch && !pinch.moved && Date.now() - pinch.t < 300) undo(); // tocco con due dita = annulla
  if (tap3 && Date.now() - tap3 < 350) redo(); // tocco con tre dita = ripeti
  pinch = null;
  tap3 = 0;
});

document.addEventListener('gesturestart', e => e.preventDefault()); // niente zoom di sistema su iPad

scroller.addEventListener('wheel', e => {
  if (!e.ctrlKey) return; // ctrl + rotella (o pinch sul trackpad) = zoom
  e.preventDefault();
  const rect = scroller.getBoundingClientRect();
  setZoom(zoom * Math.exp(-e.deltaY / 300), e.clientX - rect.left, e.clientY - rect.top);
}, { passive: false });

function currentIdx() {
  const mid = scroller.getBoundingClientRect().top + scroller.clientHeight / 2;
  let best = 0;
  pages.forEach((p, i) => { if (els.get(p.id)?.el.getBoundingClientRect().top <= mid) best = i; });
  return best;
}

let scrollRaf = 0;
scroller.addEventListener('scroll', () => {
  if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; counter(); if (nb) place(); });
});
function counter() { $('#ed-counter').textContent = pages.length ? `${currentIdx() + 1} / ${pages.length}` : ''; }

let resizeTimer;
addEventListener('resize', () => {
  if (!nb) return;
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { layout(); els.forEach((r, id) => r.ink && paint(id)); if (sel) showSel(); }, 150);
});

// ---------- pagine ----------

function newPage(bg, ref, items = [], pp = null) {
  return { id: uid(), nb: nb.id, bg, pp, w: ref?.w || A4[0], h: ref?.h || A4[1], items, deleted: false, dirty: true, rev: 0 };
}

// look: { bg, pc, holes }: modello, colore della carta, fori ad anelli
async function addPage(look) {
  const ref = pages[currentIdx()];
  const p = { ...newPage(look.bg, ref?.bg === 'pdf' ? null : ref), pc: look.pc || '', holes: !!look.holes };
  nb.pages.splice(ref ? nb.pages.indexOf(ref.id) + 1 : nb.pages.length, 0, p.id);
  await savePage(p);
  await saveNb();
  pages = await loadPages();
  build(true);
  scrollToPage(p.id);
}

async function pageAction(a, id) {
  const i = nb.pages.indexOf(id), p = pageById(id);
  if (!p) return;
  if (a === 'up' || a === 'down') {
    const j = a === 'up' ? i - 1 : i + 1;
    if (j < 0 || j >= nb.pages.length) return;
    [nb.pages[i], nb.pages[j]] = [nb.pages[j], nb.pages[i]];
  } else if (a === 'dup') {
    const np = { ...newPage(p.bg, p, p.items, p.pp), pf: p.pf, pc: p.pc, holes: p.holes };
    nb.pages.splice(i + 1, 0, np.id);
    await savePage(np);
  } else if (a === 'del') {
    if (pages.length < 2) return toast('Un quaderno deve avere almeno una pagina');
    if (!confirm(`Eliminare la pagina ${pages.indexOf(p) + 1}?`)) return;
    p.deleted = true;
    await savePage(p);
    nb.pages = nb.pages.filter(x => x !== id);
  }
  await saveNb();
  pages = await loadPages();
  build(true);
}

// Pagine nuove da file, dopo la pagina corrente: immagini (una pagina ciascuna), PDF, Word, PowerPoint.
async function addPagesFrom(files) {
  const ref = pages[currentIdx()], add = [], errors = [];
  toast('Importo…', 60000);
  for (const f of files) {
    try {
      if (f.type.startsWith('image/')) { for (const pg of await imagePages([f])) add.push(newPage('blank', pg, pg.items)); continue; }
      const blob = await toPdf(f), sizes = await pdfPageSizes(blob), fid = uid();
      await db.put('files', blob, fid);
      nb.files = [...(nb.files || []), { id: fid, kind: 'pdf', name: f.name, size: blob.size, created: new Date().toISOString() }];
      await sync.queueUpload(nb.id, fid, f.name);
      sizes.forEach((sz, i) => add.push({ ...newPage('pdf', sz, [], i), pf: fid }));
    } catch (err) { errors.push(`${f.name}: ${err.message}`); }
  }
  toast(errors.length ? errors.join(' · ') : `Aggiunte ${add.length} pagine`, errors.length ? 8000 : 2500);
  if (!add.length) return;
  nb.pages.splice(ref ? nb.pages.indexOf(ref.id) + 1 : nb.pages.length, 0, ...add.map(p => p.id));
  for (const p of add) await savePage(p);
  await saveNb();
  pages = await loadPages();
  build(true);
  scrollToPage(add[0].id);
}

function scrollToPage(id) { els.get(id)?.el.scrollIntoView({ block: 'start' }); }

// Dove sto scrivendo: serve agli altri dispositivi per riprendere da qui (vedi app.js).
let placeTimer = 0, onPlace = null;
export const watchPlace = fn => { onPlace = fn; };
function place(ms = 4000) {
  clearTimeout(placeTimer);
  placeTimer = setTimeout(() => { const p = pages[currentIdx()]; if (nb && p) onPlace?.({ nb: nb.id, page: p.id, title: nb.title }); }, ms);
}

function renderPanel() {
  panelIo?.disconnect();
  panelList.innerHTML = '';
  panelIo = new IntersectionObserver(es => es.forEach(e => { if (e.isIntersecting) { thumb(e.target); panelIo.unobserve(e.target); } }), { root: panelList, rootMargin: '400px 0px' });
  pages.forEach((p, i) => {
    const li = document.createElement('div');
    li.className = 'thumb';
    li.dataset.id = p.id;
    li.innerHTML = `<canvas style="aspect-ratio:${p.w}/${p.h}"></canvas><div class="thumb-bar"><span>${i + 1}</span>`
      + '<button data-a="up" aria-label="Sposta su">↑</button><button data-a="down" aria-label="Sposta giù">↓</button>'
      + '<button data-a="dup" aria-label="Duplica pagina">⧉</button><button data-a="del" aria-label="Elimina pagina">✕</button></div>';
    panelList.append(li);
    panelIo.observe(li);
  });
}

async function thumb(li) {
  const p = pageById(li.dataset.id);
  if (!p) return;
  const c = li.querySelector('canvas'), q = 240 / p.w, ctx = c.getContext('2d');
  sizeCanvas(c, p, q);
  ctx.setTransform(q, 0, 0, q, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, p.w, p.h);
  const doc = p.bg === 'pdf' && docFor(p);
  if (p.bg !== 'pdf') drawPaper(ctx, p);
  else if (doc) { await renderPdfPage(doc, p.pp, ctx, q).promise; ctx.setTransform(q, 0, 0, q, 0, 0); }
  drawItems(ctx, p.items, () => thumb(li));
}

panelList.addEventListener('click', e => {
  const li = e.target.closest('.thumb');
  if (!li) return;
  const a = e.target.dataset.a;
  a ? pageAction(a, li.dataset.id) : scrollToPage(li.dataset.id);
});

// ---------- cambi arrivati dal cloud ----------

export async function remoteChanged(changed) {
  if (!nb) return;
  const nbRow = changed.find(c => c.store === 'notebooks' && c.row.id === nb.id)?.row;
  const rows = changed.filter(c => c.store === 'pages' && c.row.nb === nb.id).map(c => c.row);
  if (nbRow?.deleted) { location.hash = ''; return; }
  let rebuild = false;
  if (nbRow) {
    rebuild = JSON.stringify(nbRow.pages) !== JSON.stringify(nb.pages);
    nb = nbRow;
    $('#ed-title').textContent = nb.title;
  }
  if (rebuild || rows.some(r => r.deleted || !pageById(r.id))) { pages = await loadPages(); return build(true); }
  for (const row of rows) {
    if (act?.id === row.id || editing?.id === row.id) continue; // la modifica locale in corso vince
    pages[pages.findIndex(p => p.id === row.id)] = row;
    paintInk(row.id);
    if (sel?.pid === row.id) showSel();
  }
}

// ---------- export ----------

// Pagine salvate di un quaderno, in ordine e senza quelle eliminate.
export async function pagesInOrder(n) {
  const byId = new Map((await db.pagesOf(n.id)).map(p => [p.id, p]));
  return n.pages.map(id => byId.get(id)).filter(p => p && !p.deleted);
}

export async function pdfOf(n, list) {
  const blobs = new Map();
  for (const key of new Set(list.filter(p => p.bg === 'pdf').map(p => p.pf || ''))) {
    const b = await blobOf(n, key);
    if (!b) throw new Error('PDF originale non disponibile offline');
    blobs.set(key, b);
  }
  return exportPdf(list, key => blobs.get(key));
}

export async function exportNotebook(n) {
  toast('Preparo il PDF…', 10000);
  const out = await pdfOf(n, await pagesInOrder(n));
  toast('PDF pronto', 1500);
  deliverFile(out, safeName(n.title) + '.pdf');
}

// ---------- barra strumenti ----------

const colorsEl = $('#ed-colors');
colorsEl.innerHTML = COLORS.map(c => `<button class="sw" data-c="${c}" style="--c:${c}" aria-label="Colore ${c}"></button>`).join('')
  + '<label class="sw custom" title="Altro colore"><input type="color" id="ed-color" aria-label="Altro colore"></label>';
colorsEl.addEventListener('click', e => e.target.dataset.c && setColor(e.target.dataset.c));
$('#ed-color').addEventListener('input', e => setColor(e.target.value));

function setColor(c) {
  if (st.tool === 'lasso' && sel) { // con una selezione attiva il colore la ricolora
    const p = pageById(sel.pid);
    commit(p, p.items.map(it => (sel.ids.has(it.i) && it.t !== 'img' ? { ...it, c } : it)));
    return showSel();
  }
  if (!(st.tool in st.colors)) return;
  st.colors[st.tool] = c;
  if (editing) { editing.it = { ...editing.it, c }; editing.ta.style.color = c; }
  saveSt();
  syncToolbar();
}

let prevTool = 'pen';
function setTool(t) {
  if (t !== st.tool) prevTool = st.tool;
  commitText();
  if (t !== 'lasso') clearSel();
  st.tool = t;
  if (WRITERS.includes(t)) st.writer = t;
  saveSt();
  syncToolbar();
}

function syncToolbar() {
  document.querySelectorAll('#editor [data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === st.tool));
  const color = st.colors[st.tool];
  colorsEl.querySelectorAll('.sw[data-c]').forEach(b => b.classList.toggle('on', b.dataset.c === color));
  const t = st.tool, sizes = SIZES[t], writes = WRITERS.includes(t);
  const write = $('#ed-write'), pen = $(`#ed-pens [data-tool=${st.writer}]`);
  write.innerHTML = pen.innerHTML;
  write.title = 'Scrivi: ' + pen.title;
  write.setAttribute('aria-label', write.title);
  write.setAttribute('aria-pressed', writes);
  $('#ed-pens').hidden = !writes;
  $('#ed-sizes').hidden = !sizes;
  if (sizes) {
    const slider = $('#ed-width');
    slider.max = Math.max(sizes[2] * 2, st.widths[t]);
    slider.value = st.widths[t];
    document.querySelectorAll('#ed-sizes [data-size]').forEach(b => b.setAttribute('aria-pressed', sizes[b.dataset.size] === st.widths[t]));
  }
  const dash = $('#ed-dash');
  dash.hidden = !writes && t !== 'shape';
  dash.innerHTML = dashIcon(st.dash[t] || '');
  dash.setAttribute('aria-label', 'Tipo di tratto: ' + DASHES[st.dash[t] || ''][0]);
  colorsEl.hidden = !(t in st.colors) && t !== 'lasso';
  $('#ed-shape').hidden = t !== 'shape';
  $('#ed-shape').innerHTML = shapeIcon(st.shape) + Object.assign({}, ...Object.values(SHAPES))[st.shape];
  $('#ed-textsize').hidden = st.tool !== 'text';
  $('#ed-textsize').value = st.textSize;
  $('#ed-finger').setAttribute('aria-pressed', st.finger);
  $('#ed-paste').hidden = !clip;
  undoButtons();
}

const dashIcon = d => `<svg viewBox="0 0 20 20"><path d="M2.5 10h15" stroke-width="2"${d && ` stroke-dasharray="${DASHES[d][1]}"`}/></svg>`;
function shapeIcon(kind) {
  const box = { square: [14, 14], circle: [14, 14], star: [15, 14], brace: [7, 16], line: [15, 12], cylinder: [12, 16] }[kind] || [17, 13], x = (20 - box[0]) / 2, y = (20 - box[1]) / 2;
  return `<svg viewBox="0 0 20 20"><path stroke-width="1.4" d="${fillSvg({ p: shapePoints(kind, x, y, x + box[0], y + box[1]) }).slice(0, -1)}"/></svg>`;
}
$('#ed-write').onclick = () => setTool(st.writer);
$('#ed-sizes').addEventListener('click', e => {
  const b = e.target.closest('[data-size]');
  if (b) { st.widths[st.tool] = SIZES[st.tool][b.dataset.size]; saveSt(); syncToolbar(); }
});
$('#ed-dash').onclick = e => menu(e.currentTarget, Object.entries(DASHES).map(([d, [name]]) => [dashIcon(d) + name, () => { st.dash[st.tool] = d; saveSt(); syncToolbar(); }]), 'withicon');
$('#ed-shape').onclick = e => menu(e.currentTarget, Object.entries(SHAPES).flatMap(([group, kinds]) => [[group],
  ...Object.entries(kinds).map(([k, name]) => [shapeIcon(k) + `<span>${name}</span>`, () => { st.shape = k; saveSt(); syncToolbar(); }])]), 'shapes');
$('#ed-insert').onclick = e => menu(e.currentTarget, [
  ['Tabella…', () => editGrid(pages[currentIdx()].id, { k: 'table' })],
  ['Grafico…', () => editGrid(pages[currentIdx()].id, { k: 'bar' })],
  ['Immagine…', () => $('#file-img').click()],
  [rec ? 'Ferma registrazione' : 'Registra audio', () => (rec ? stopRec() : startRec())],
  ['Allegati e registrazioni…', openFiles],
]);

document.querySelectorAll('#editor [data-tool]').forEach(b => (b.onclick = () => setTool(b.dataset.tool)));
// Doppio tocco o pressione laterale della Pencil, inviati dall'app iOS secondo la preferenza scelta in Impostazioni.
window.addEventListener('pencilaction', e => {
  if ($('#editor').hidden) return;
  const a = e.action ?? e.detail?.action;
  if (a === 'previous') setTool(prevTool);
  else if (a !== 'none') setTool(st.tool === 'eraser' ? prevTool : 'eraser');
});
$('#ed-width').oninput = e => { if (st.tool in st.widths) { st.widths[st.tool] = +e.target.value; saveSt(); syncToolbar(); } };
$('#ed-textsize').onchange = e => { st.textSize = +e.target.value; saveSt(); };
$('#ed-undo').onclick = undo;
$('#ed-redo').onclick = redo;
$('#ed-paste').onclick = paste;
$('#ed-zoomin').onclick = () => setZoom(zoom * 1.25);
$('#ed-zoomout').onclick = () => setZoom(zoom / 1.25);
$('#ed-finger').onclick = () => { st.finger = !st.finger; saveSt(); syncToolbar(); toast(st.finger ? 'Disegno col dito attivo: due dita per scorrere' : 'Col dito ora scorri, scrivi con la matita'); };
$('#file-img').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) insertImage(f).catch(err => toast('Immagine non leggibile: ' + err.message)); };
const lookOf = p => (p && p.bg !== 'pdf' ? { bg: p.bg, pc: p.pc || '', holes: !!p.holes } : { bg: nb.paper && nb.paper !== 'pdf' ? nb.paper : 'blank', pc: '', holes: false });
$('#ed-addpage').onclick = e => menu(e.currentTarget, [
  ['Pagina come questa', () => addPage(lookOf(pages[currentIdx()]))],
  ['Scegli modello…', openPaperDlg],
  ['Da immagini, PDF, Word o PowerPoint…', () => $('#file-pages').click()],
]);

function openPaperDlg() {
  const p = pages[currentIdx()], dlg = $('#dlg-paper');
  paperPicker($('#paper-pick'), { ...lookOf(p), paper: lookOf(p).bg, size: p && p.bg !== 'pdf' ? [p.w, p.h] : A4 });
  $('#paper-change').hidden = !p || p.bg === 'pdf';
  dlg.showModal();
}
$('#dlg-paper').addEventListener('close', async () => {
  const dlg = $('#dlg-paper'), v = dlg.returnValue;
  if (v !== 'add' && v !== 'change') return;
  const fd = new FormData(dlg.querySelector('form'));
  const look = { bg: fd.get('paper'), pc: fd.get('pc') || '', holes: fd.get('holes') === 'on' };
  if (v === 'add') return addPage(look);
  const p = pages[currentIdx()];
  if (!p || p.bg === 'pdf') return;
  Object.assign(p, look);
  await savePage(p);
  paint(p.id);
  if (!panelEl.hidden) renderPanel();
});
$('#file-pages').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length && nb) addPagesFrom(fs); };
$('#ed-panel-btn').onclick = () => {
  panelEl.hidden = !panelEl.hidden;
  $('#ed-panel-btn').setAttribute('aria-pressed', !panelEl.hidden);
  if (!panelEl.hidden) renderPanel();
  layout();
  els.forEach((r, id) => r.ink && paint(id));
};
$('#ed-export').onclick = () => nb && exportNotebook(nb).catch(err => toast('Export non riuscito: ' + err.message));

document.addEventListener('keydown', e => {
  if (!nb || e.target.matches('input, textarea, select')) return;
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
  else if (mod && e.key.toLowerCase() === 'c' && sel) selAction('copy');
  else if (mod && e.key.toLowerCase() === 'v' && clip) paste();
  else if ((e.key === 'Delete' || e.key === 'Backspace') && sel) selAction('del');
});

// ---------- allegati e registrazioni ----------

const fmtSize = b => (b > 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');
const fmtDur = s => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

function renderFiles() {
  const list = (nb?.files || []).filter(f => f.kind !== 'pdf');
  $('#files-list').innerHTML = list.length ? list.map(f => `<li data-id="${esc(f.id)}">
    <span class="f-kind">${f.kind === 'audio' ? 'Audio' : esc((f.name.split('.').pop() || 'file').slice(0, 4).toUpperCase())}</span>
    <span class="f-name"><b>${esc(f.name)}</b><small>${f.kind === 'audio' && f.dur ? fmtDur(f.dur) + ' · ' : ''}${fmtSize(f.size || 0)} · ${new Date(f.created).toLocaleDateString('it-IT')}</small></span>
    <button data-a="${f.kind === 'audio' ? 'play' : 'open'}">${f.kind === 'audio' ? 'Ascolta' : 'Apri'}</button>${f.kind === 'audio' && isNative ? '<button data-a="tx">Trascrivi</button>' : ''}
    <button data-a="del" aria-label="Elimina ${esc(f.name)}">Elimina</button></li>`).join('')
    : '<li class="empty">Nessun allegato. Registra l’audio di una lezione o allega un file qualsiasi.</li>';
  $('#files-rec').textContent = rec ? 'Ferma registrazione' : 'Registra audio';
}

$('#files-list').addEventListener('click', async e => {
  const li = e.target.closest('li[data-id]'), a = e.target.dataset.a;
  const f = li && nb?.files?.find(x => x.id === li.dataset.id);
  if (!f || !a) return;
  if (a === 'del') {
    if (!confirm(`Eliminare "${f.name}"?`)) return;
    // shortcut: il file resta nello storage Supabase, come i PDF dei quaderni eliminati
    nb.files = nb.files.filter(x => x.id !== f.id);
    await db.del('files', f.id);
    await saveNb();
    return renderFiles();
  }
  e.target.disabled = true;
  const blob = await blobOf(nb, f.id);
  e.target.disabled = false;
  if (!blob) return toast('File non disponibile: serve la connessione per scaricarlo');
  if (a === 'open') return deliverFile(blob, f.name);
  if (a === 'tx') return transcribe(nb.id, f, blob);
  const au = Object.assign(document.createElement('audio'), { controls: true, autoplay: true, src: URL.createObjectURL(blob) });
  e.target.replaceWith(au);
});

function openFiles() { renderFiles(); loadLangs(); $('#dlg-files').showModal(); }
$('#files-add').onclick = () => $('#file-any').click();
$('#files-close').onclick = () => $('#dlg-files').close();
$('#files-rec').onclick = () => (rec ? stopRec() : startRec());
$('#rec-stop').onclick = () => stopRec();
$('#file-any').onchange = async e => {
  const fs = [...e.target.files];
  e.target.value = '';
  for (const f of fs) {
    const fid = uid(), blob = new Blob([await f.arrayBuffer()], { type: f.type || 'application/octet-stream' });
    await db.put('files', blob, fid);
    nb.files = [...(nb.files || []), { id: fid, kind: 'file', name: f.name, mime: blob.type, size: blob.size, created: new Date().toISOString() }];
    await sync.queueUpload(nb.id, fid, f.name);
  }
  if (fs.length) { await saveNb(); renderFiles(); }
};

// Un registratore ha solo stop(), che restituisce l'audio. Nel browser usa MediaRecorder.
async function webRecorder() {
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('Registrazione audio non supportata da questo browser');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    .catch(() => { throw new Error('Microfono non disponibile: controlla il permesso nelle impostazioni'); });
  // audio/mp4 prima: è l'unico che Safari registra e lo riproducono tutti
  const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm'].find(m => MediaRecorder.isTypeSupported(m)) || '';
  const mr = new MediaRecorder(stream, { audioBitsPerSecond: 64000, ...(mime ? { mimeType: mime } : {}) }), chunks = [];
  mr.ondataavailable = e => e.data.size && chunks.push(e.data);
  const done = new Promise(res => { mr.onstop = () => res(new Blob(chunks, { type: (mr.mimeType || mime || 'audio/mp4').split(';')[0] })); });
  mr.start(1000);
  return {
    stop() {
      if (mr.state !== 'inactive') mr.stop(); // già ferma se il microfono si è scollegato
      stream.getTracks().forEach(t => t.stop());
      return done;
    },
  };
}

// Nell'app registra il codice nativo: l'app per iPad aperta su Mac non offre il microfono alla pagina web.
async function nativeRecorder() {
  await native('startRecording');
  return {
    async stop() {
      const { path } = await native('stopRecording');
      // niente controllo su res.ok: per i file audio Capacitor risponde senza codice di stato (se il file manca, fetch fallisce)
      const data = await (await fetch(window.Capacitor.convertFileSrc(path))).arrayBuffer();
      if (!data.byteLength) throw new Error('il file audio è vuoto');
      return new Blob([data], { type: 'audio/mp4' });
    },
  };
}

// shortcut: su iPad la registrazione si ferma se l'app va in background o lo schermo si blocca.
let recStarting = false; // mentre il sistema chiede il permesso un secondo tocco non deve aprire un'altra registrazione
async function startRec() {
  if (rec || recStarting || !nb) return;
  const nbId = nb.id, fid = uid();
  recStarting = true;
  try {
    const recorder = await (isNative ? nativeRecorder() : webRecorder());
    if (nb?.id !== nbId) { // quaderno chiuso durante la richiesta del permesso
      await recorder.stop();
      if (isNative) await native('discardRecording');
      return;
    }
    const t0 = Date.now(), tick = () => { $('#rec-time').textContent = fmtDur((Date.now() - t0) / 1000); };
    rec = { recorder, nbId, fid, t0, timer: setInterval(tick, 500) };
    tick();
    recUi();
  } catch (e) {
    toast(String(e.message || e), 6000);
  } finally {
    recStarting = false;
  }
}

async function stopRec() {
  if (!rec) return;
  const { recorder, nbId, fid, t0, timer } = rec, ms = Date.now() - t0;
  clearInterval(timer);
  rec = null;
  recUi();
  try {
    await saveRec(nbId, fid, await recorder.stop(), ms);
    if (isNative) await native('discardRecording'); // ora l'audio è nell'archivio dell'app
  } catch (e) { toast('Registrazione non salvata: ' + (e.message || e), 6000); }
}

function recUi() {
  $('#rec-bar').hidden = !rec;
  if ($('#dlg-files').open) renderFiles();
}

async function saveRec(nbId, fid, blob, ms) {
  if (!blob.size) return toast('Registrazione vuota: niente da salvare');
  const ext = blob.type.includes('webm') ? 'webm' : 'm4a';
  const name = `Registrazione ${new Date().toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' }).replace(/\//g, '-')}.${ext}`;
  const f = { id: fid, kind: 'audio', name, mime: blob.type, size: blob.size, dur: Math.round(ms / 1000), created: new Date().toISOString() };
  await db.put('files', blob, fid);
  if (nb?.id === nbId) { nb.files = [...(nb.files || []), f]; await saveNb(); if ($('#dlg-files').open) renderFiles(); }
  else await db.update('notebooks', nbId, cur => cur && { ...cur, files: [...(cur.files || []), f], dirty: true, rev: (cur.rev || 0) + 1 });
  await sync.queueUpload(nbId, fid, name);
  toast('Registrazione salvata negli allegati del quaderno');
  if (isNative) transcribe(nbId, f, blob);
}

// Tratti scritti durante una registrazione: selezionali e "Ascolta" fa partire l'audio da quel momento.
const player = $('#note-player');
function noteAudio() {
  const it = selItems().filter(x => x.a && nb.files?.some(f => f.id === x.a[0])).sort((a, b) => a.a[1] - b.a[1])[0];
  return it && { f: nb.files.find(f => f.id === it.a[0]), at: Math.max(0, it.a[1] - 3) }; // poco prima: si scrive dopo aver sentito
}
async function playNote() {
  const { f, at } = noteAudio() || {}, blob = f && await blobOf(nb, f.id);
  if (!blob) return toast('Registrazione non disponibile: serve la connessione per scaricarla');
  stopNote();
  const au = player.querySelector('audio');
  au.src = URL.createObjectURL(blob);
  au.onloadedmetadata = () => { au.currentTime = at; au.play().catch(() => {}); };
  player.hidden = false;
}
function stopNote() {
  const au = player.querySelector('audio');
  au.pause();
  if (au.src) URL.revokeObjectURL(au.src);
  au.removeAttribute('src');
  player.hidden = true;
}
player.querySelector('button').onclick = stopNote;

// ---------- trascrizione (riconoscimento vocale di iPadOS, solo nell'app) ----------

const lang = () => localStorage.getItem('gn-lang') || 'it-IT';
$('#files-lang').onchange = e => localStorage.setItem('gn-lang', e.target.value);

let langsLoaded = false;
async function loadLangs() {
  if (!isNative || langsLoaded) return;
  try {
    const { locales } = await window.Capacitor.nativePromise('Quaderno', 'speechLocales', {});
    locales.sort((a, b) => a.name.localeCompare(b.name, 'it'));
    $('#files-lang').innerHTML = locales.map(l => `<option value="${l.id}">${esc(l.name)}${l.offline ? '' : ' (serve internet)'}</option>`).join('');
    $('#files-lang').value = locales.some(l => l.id === lang()) ? lang() : 'it-IT';
    $('#files-lang-row').hidden = false;
    langsLoaded = true;
  } catch { /* app vecchia senza il metodo: niente scelta lingua */ }
}

// Testo e lingua restano nei dati del file, così un secondo "Trascrivi" non rifà il lavoro.
async function setFileMeta(nbId, fid, patch) {
  const put = files => files.map(x => (x.id === fid ? { ...x, ...patch } : x));
  if (nb?.id === nbId) { nb.files = put(nb.files || []); await saveNb(); }
  else await db.update('notebooks', nbId, cur => cur && { ...cur, files: put(cur.files || []), dirty: true, rev: (cur.rev || 0) + 1 });
}

async function transcribe(nbId, f, blob) {
  let { tx, txLang: l = lang(), txIt } = f;
  if (!tx) {
    toast('Trascrizione in corso…', 4000);
    try {
      const r = await window.Capacitor.nativePromise('Quaderno', 'transcribe', { data: await base64Of(blob), ext: f.name.split('.').pop(), locale: l });
      tx = (r.text || '').trim();
    } catch (e) { return toast(String(e.message || e), 6000); }
    if (!tx) return toast('Nessuna parola riconosciuta nella registrazione');
    await setFileMeta(nbId, f.id, { tx, txLang: l });
  }
  // lingua diversa dall'italiano: traduzione con il traduttore di iPadOS
  if (!l.startsWith('it') && !txIt) {
    try {
      txIt = (await native('translate', { text: tx, from: l })).text || '';
      if (txIt) await setFileMeta(nbId, f.id, { txIt });
    } catch (e) { toast(String(e.message || e), 6000); }
  }
  if (nb?.id !== nbId) return toast('Trascrizione pronta: la trovi con "Trascrivi" negli allegati del quaderno', 5000);
  $('#dlg-files').close();
  await addTextPages(`Trascrizione · ${f.name.replace(/\.\w+$/, '')}\n\n${tx}${txIt ? `\n\nTraduzione in italiano\n\n${txIt}` : ''}`);
}

// ---------- assistente (motori Apple sull'iPad, nessuna chiave) ----------

const native = (method, args = {}) => window.Capacitor.nativePromise('Quaderno', method, args);

// La pagina com'è a schermo (carta o PDF, tratti, testi, foto) in JPEG, da cui l'iPad legge il testo.
async function pageImage(p) {
  const c = document.createElement('canvas'), q = Math.min(1.6, 1400 / Math.max(p.w, p.h)), ctx = c.getContext('2d');
  sizeCanvas(c, p, q);
  ctx.setTransform(q, 0, 0, q, 0, 0);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, p.w, p.h);
  if (p.bg !== 'pdf') drawPaper(ctx, p);
  else {
    const key = p.pf || '';
    if (!docs.get(key)) await loadDoc(key);
    const doc = docs.get(key);
    if (doc) { await renderPdfPage(doc, p.pp, ctx, q).promise; ctx.setTransform(q, 0, 0, q, 0, 0); }
  }
  await Promise.all(p.items.filter(it => it.t === 'img').map(it => new Promise(res => {
    const im = image(it.src, res);
    if (im) res();
    else setTimeout(res, 3000);
  })));
  drawItems(ctx, p.items, () => {});
  return c.toDataURL('image/jpeg', 0.85);
}

let assistText = '';
async function assist(azione, which) {
  const list = which === 'all' ? pages.slice(0, 20) : [pages[currentIdx()]].filter(Boolean);
  if (!list.length) return;
  let domanda = '';
  if (azione === 'domanda') {
    domanda = prompt('Cosa vuoi chiedere su questa pagina?') || '';
    if (!domanda.trim()) return;
  }
  const dlg = $('#dlg-claude'), out = $('#claude-out');
  out.textContent = 'Lettura della pagina…';
  $('#claude-actions').hidden = true;
  dlg.showModal();
  try {
    const images = [];
    for (const p of list) images.push((await pageImage(p)).split(',')[1]);
    const testo = (await native('readText', { images })).pages.map(t => t.trim()).filter(Boolean).join('\n\n');
    if (!testo) throw new Error('nessuna scritta riconosciuta');
    let cut = false;
    if (azione === 'trascrizione') assistText = testo;
    else {
      out.textContent = 'Apple Intelligence sta scrivendo…';
      const r = await native('ask', { azione, testo, domanda });
      assistText = r.text || '';
      cut = r.cut;
    }
    out.textContent = assistText + (cut ? '\n\n(appunti lunghi: ho letto solo la prima parte)' : '');
    $('#claude-actions').hidden = !assistText;
  } catch (err) {
    out.textContent = 'Non è stato possibile: ' + (err.message || err);
  }
  if (which === 'all' && pages.length > 20) out.textContent += '\n\n(lette solo le prime 20 pagine)';
}

// Il testo dell'assistente o di una trascrizione come pagine nuove dopo quella corrente, una casella di testo per pagina.
async function addTextPages(text) {
  const ref = pages[currentIdx()], base = ref && ref.bg !== 'pdf' ? ref : null;
  const w = base?.w || A4[0], h = base?.h || A4[1], s = 13, x = 48, y = 56, tw = w - 2 * x, per = Math.floor((h - y - 50) / (s * 1.25));
  const ctx = document.createElement('canvas').getContext('2d');
  ctx.font = `${s}px ${FONT}`;
  const lines = wrapText(text, tw, t => ctx.measureText(t).width);
  const at = ref ? nb.pages.indexOf(ref.id) + 1 : nb.pages.length, added = [];
  for (let i = 0; i < lines.length; i += per) {
    const p = { ...newPage('blank', base), pc: base?.pc || '', holes: !!base?.holes,
      items: [{ i: uid(), t: 'text', x, y, w: tw, h: s * 1.25, s, c: st.colors.text, v: lines.slice(i, i + per).join('\n') }] };
    added.push(p.id);
    await savePage(p);
  }
  nb.pages.splice(at, 0, ...added);
  await saveNb();
  pages = await loadPages();
  build(true);
  scrollToPage(added[0]);
  toast(added.length > 1 ? `Aggiunte ${added.length} pagine` : 'Aggiunta una pagina');
}

// Testo dei soli tratti di una pagina, per la ricerca. Solo nell'app iPad.
export async function readInk(p) {
  const c = document.createElement('canvas'), q = Math.min(2, 1800 / Math.max(p.w, p.h)), ctx = c.getContext('2d');
  sizeCanvas(c, p, q);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.setTransform(q, 0, 0, q, 0, 0);
  drawItems(ctx, p.items.filter(it => it.p), () => {});
  const r = await native('readText', { images: [c.toDataURL('image/jpeg', 0.85).split(',')[1]] });
  c.width = c.height = 0;
  return r.pages[0].trim();
}

// ---------- chiedi all'AI che preferisci ----------
// Senza chiavi: GrafiteNote prepara il PDF e la richiesta, la conversazione avviene nell'app o nel sito scelto, col tuo account.

const AIS = { claude: ['Claude', 'https://claude.ai/new'], chatgpt: ['ChatGPT', 'https://chatgpt.com/'], gemini: ['Gemini', 'https://gemini.google.com/app'] };
const aiForm = $('#ai-form');
function aiPick() {
  const [name, url] = AIS[aiForm.elements.ai.value];
  $('#ai-open').textContent = 'Apri ' + name;
  $('#ai-open').href = url;
}
function openAi() {
  aiForm.elements.ai.value = AIS[localStorage.getItem('gn-ai')] ? localStorage.getItem('gn-ai') : 'claude';
  $('#ai-status').textContent = '';
  $('#ai-open').hidden = true;
  aiPick();
  $('#dlg-ai').showModal();
}
aiForm.addEventListener('change', e => {
  if (e.target.name === 'ai') { localStorage.setItem('gn-ai', e.target.value); aiPick(); }
  if (e.target.name === 'preset') aiForm.elements.ask.value = e.target.value;
});
$('#ai-go').onclick = async () => {
  const n = nb, page = pages[currentIdx()], all = aiForm.elements.what.value === 'all';
  const copied = navigator.clipboard.writeText(aiForm.elements.ask.value).then(() => true, () => false); // subito, finché vale il tocco
  $('#ai-status').textContent = 'Preparo il PDF…';
  try {
    const out = await pdfOf(n, all ? pages : [page]);
    deliverFile(out, safeName(n.title) + (all ? '' : ` - pagina ${pages.indexOf(page) + 1}`) + '.pdf');
    const name = AIS[aiForm.elements.ai.value][0];
    $('#ai-status').textContent = (await copied ? 'Richiesta copiata. ' : 'Copia tu la richiesta qui sopra. ')
      + (isNative ? `Scegli ${name} nel foglio di condivisione e incolla la richiesta. Se ${name} non c'è, salva il PDF in File e apri ${name} da qui.` : `Apri ${name}, trascina nella chat il PDF appena scaricato e incolla la richiesta.`);
    $('#ai-open').hidden = false;
  } catch (err) { $('#ai-status').textContent = 'Non è stato possibile: ' + (err.message || err); }
};
async function pasteAnswer() {
  const text = await navigator.clipboard.readText().catch(() => null);
  if (text === null) return toast('Non posso leggere gli appunti: consenti "Incolla" e riprova');
  if (!text.trim()) return toast('Prima copia la risposta dell\'AI, poi torna qui');
  addTextPages(text);
}

let aiStatus;
$('#ed-claude').onclick = async e => {
  const btn = e.currentTarget;
  if (isNative) aiStatus ||= await native('aiStatus').catch(() => ({}));
  menu(btn, [
    ...(isNative ? [['Trascrivi la scrittura a mano', () => assist('trascrizione')]] : []),
    ...(aiStatus?.llm ? [
      ['Riassumi questa pagina', () => assist('riassunto')],
      ['Riassumi tutto il quaderno', () => assist('riassunto', 'all')],
      ['Fai una domanda su questa pagina…', () => assist('domanda')],
    ] : []),
    ['Chiedi a Claude, ChatGPT o Gemini…', openAi],
    ['Incolla la risposta come pagina', pasteAnswer],
  ]);
};
$('#claude-copy').onclick = () => navigator.clipboard.writeText(assistText).then(() => toast('Copiato'), () => toast('Copia non riuscita'));
$('#claude-page').onclick = () => { $('#dlg-claude').close(); addTextPages(assistText); };
