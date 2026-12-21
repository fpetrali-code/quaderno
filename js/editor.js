// Editor di un quaderno: pagine in colonna, strumenti, zoom, pannello pagine.
import * as db from './db.js';
import * as sync from './sync.js';
import {
  uid, A4, HL_ALPHA, PAPER_COLOR, PAPERS, outline, svgPath, addPoint, paperMarks,
  bbox, unionBox, inBox, hitStroke, lassoPick, transform, shapePoints, wrapText,
} from './ink.js';
import { loadPdf, renderPdfPage, exportPdf } from './pdfdoc.js';
import { $, menu, toast, deliverPdf, safeName } from './ui.js';

const MAX_PX = 6e6; // pixel massimi per canvas: Safari su iPad ha un tetto alla memoria totale dei canvas
const COLORS = ['#1f2937', '#2563eb', '#dc2626', '#16a34a', '#ea580c', '#7c3aed', '#facc15', '#22d3ee'];
const FONT = '-apple-system, "Segoe UI", Roboto, sans-serif';

const st = Object.assign(
  {
    tool: 'pen', shape: 'line', textSize: 16, finger: false,
    colors: { pen: '#1f2937', hl: '#facc15', shape: '#1f2937', text: '#1f2937' },
    widths: { pen: 2, hl: 14, shape: 2, eraser: 12 },
  },
  JSON.parse(localStorage.getItem('quaderno.tools') || '{}'),
);
const saveSt = () => localStorage.setItem('quaderno.tools', JSON.stringify(st));

const scroller = $('#scroller'), pagesEl = $('#pages'), panelEl = $('#ed-panel'), panelList = $('#ed-panel-list');
let nb = null, pages = [], pdfDoc = null, io = null, panelIo = null;
const els = new Map(); // id pagina -> { el, bg, ink, q, task }
let zoom = 1, fit = 1, zoomTimer = 0, raf = 0;
let hist = { undo: [], redo: [] }, sel = null, act = null, editing = null, clip = null;
const pathCache = new WeakMap(), imgCache = new Map();
const measureCtx = document.createElement('canvas').getContext('2d');

const live = Object.assign(document.createElement('canvas'), { className: 'live' });
const selDiv = Object.assign(document.createElement('div'), { className: 'sel' });
selDiv.innerHTML = '<div class="sel-menu"><button data-a="copy">Copia</button><button data-a="dup">Duplica</button><button data-a="del">Elimina</button></div><div class="sel-handle"></div>';
selDiv.querySelector('.sel-menu').addEventListener('click', e => e.target.dataset.a && selAction(e.target.dataset.a));

const K = () => fit * zoom;
const pageById = id => pages.find(p => p.id === id);

// ---------- apertura e struttura ----------

export async function openNotebook(id) {
  const n = await db.get('notebooks', id);
  if (!n || n.deleted) return false;
  close();
  nb = n;
  hist = { undo: [], redo: [] };
  zoom = 1;
  $('#ed-title').textContent = nb.title;
  pages = await loadPages();
  build();
  syncToolbar();
  if (nb.pdf) loadNbPdf();
  return true;
}

export function close() {
  commitText();
  clearSel();
  io?.disconnect();
  els.forEach((r, id) => unmount(id));
  els.clear();
  pagesEl.innerHTML = '';
  pdfDoc?.destroy();
  pdfDoc = null;
  nb = null;
  pages = [];
}

async function loadPages() {
  const byId = new Map((await db.pagesOf(nb.id)).map(p => [p.id, p]));
  return nb.pages.map(id => byId.get(id)).filter(p => p && !p.deleted);
}

async function loadNbPdf() {
  const id = nb.id;
  let blob = await db.get('files', id);
  if (!blob) blob = await sync.fetchPdf(id).catch(() => null);
  if (!blob || nb?.id !== id) return;
  const doc = await loadPdf(blob);
  if (nb?.id !== id) return doc.destroy();
  pdfDoc = doc;
  els.forEach((r, pid) => r.ink && paint(pid));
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
  fit = Math.min((scroller.clientWidth - 32) / maxW, 1.5);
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
  if (p.bg !== 'pdf') drawPaper(ctx, p);
  else if (pdfDoc) { r.task?.cancel(); r.task = renderPdfPage(pdfDoc, p.pp, ctx, r.q); }
  else { ctx.fillStyle = '#9ca3af'; ctx.font = `14px ${FONT}`; ctx.fillText(nb.pdf ? 'Caricamento PDF…' : '', 24, 36); }
  paintInk(id);
}

function drawPaper(ctx, p) {
  const { L, D } = paperMarks(p.bg, p.w, p.h);
  ctx.strokeStyle = ctx.fillStyle = PAPER_COLOR;
  ctx.lineWidth = 0.6;
  ctx.beginPath();
  for (const [a, b, c, d] of L) { ctx.moveTo(a, b); ctx.lineTo(c, d); }
  ctx.stroke();
  ctx.beginPath();
  for (const [x, y] of D) { ctx.moveTo(x + 0.9, y); ctx.arc(x, y, 0.9, 0, 7); }
  ctx.fill();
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
    ctx.globalAlpha = it.t === 'hl' ? HL_ALPHA : 1;
    if (it.p) { ctx.fillStyle = it.c; ctx.fill(strokePath(it)); }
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
  if (!p) pathCache.set(it, (p = new Path2D(svgPath(outline(it)))));
  return p;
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
  if (e.pointerType === 'touch' && !st.finger) return; // col dito si scorre
  const id = el.dataset.id, p = pageById(id), rect = el.getBoundingClientRect(), [x, y] = pt(e, rect);
  if (editing) commitText();
  const t = st.tool;
  if (t === 'text') { // niente preventDefault: serve un tocco "vero" perché iPad apra la tastiera
    const hit = p.items.findLast(it => it.t === 'text' && inBox(bbox(it), x, y));
    editText(id, hit || { i: uid(), t: 'text', x, y, w: Math.max(80, Math.min(320, p.w - x - 12)), h: st.textSize * 1.25, s: st.textSize, c: st.colors.text, v: '' }, !hit);
    return;
  }
  e.preventDefault();
  try { el.setPointerCapture(e.pointerId); } catch {} // eventi sintetici: niente cattura, il gesto va lo stesso
  const base = { id, el, rect, pen: e.pointerType === 'pen' };
  if (t === 'pen' || t === 'hl') {
    act = { ...base, kind: 'draw', it: { i: uid(), t, c: st.colors[t], w: st.widths[t], p: [] } };
    addPoint(act.it, x, y, pressure(e));
  } else if (t === 'shape') {
    act = { ...base, kind: 'shape', x0: x, y0: y, it: { i: uid(), t: 'shape', c: st.colors.shape, w: st.widths.shape, p: shapePoints(st.shape, x, y, x, y) } };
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

pagesEl.addEventListener('pointermove', e => {
  if (!act) return;
  const [x, y] = pt(e, act.rect), p = pageById(act.id);
  if (act.kind === 'draw') for (const ev of e.getCoalescedEvents?.() || [e]) addPoint(act.it, ...pt(ev, act.rect), pressure(ev));
  else if (act.kind === 'shape') act.it.p = shapePoints(st.shape, act.x0, act.y0, x, y);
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

function endAct() {
  if (!act) return;
  const a = act, p = pageById(a.id);
  act = null;
  live.remove();
  if (!p) return;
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
      ctx.globalAlpha = act.it.t === 'hl' ? HL_ALPHA : 1;
      ctx.fillStyle = act.it.c;
      ctx.fill(new Path2D(svgPath(outline(act.it, act.kind === 'shape'))));
      ctx.globalAlpha = 1;
    } else if (act.kind === 'lasso') {
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#2563eb';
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

function setSel(pid, ids) { sel = { pid, ids: new Set(ids) }; showSel(); }

function clearSel() { sel = null; selDiv.remove(); }

function showSel(items) {
  if (!sel) return;
  const b = unionBox(items || selItems()), r = els.get(sel.pid);
  if (!b || !r) return clearSel();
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
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * s), height: Math.round(bmp.height * s) });
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; // shortcut: JPEG senza trasparenza, i PNG trasparenti diventano a fondo bianco
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  const p = pages[currentIdx()];
  const w = Math.min(p.w * 0.6, c.width / 2), h = (w * c.height) / c.width;
  const it = { i: uid(), t: 'img', x: (p.w - w) / 2, y: Math.max(20, (p.h - h) / 2), w, h, src: c.toDataURL('image/jpeg', 0.85) };
  commit(p, [...p.items, it]);
  setTool('lasso');
  setSel(p.id, [it.i]);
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
const dist = ts => Math.hypot(ts[0].clientX - ts[1].clientX, ts[0].clientY - ts[1].clientY);
const midOf = ts => [(ts[0].clientX + ts[1].clientX) / 2, (ts[0].clientY + ts[1].clientY) / 2];

scroller.addEventListener('touchstart', e => {
  // la matita (e il palmo mentre si scrive) non devono far scorrere la pagina
  if ([...e.touches].some(t => t.touchType === 'stylus') || act?.pen) { e.preventDefault(); return; }
  if (st.finger && e.touches.length === 1 && st.tool !== 'text') e.preventDefault();
  if (e.touches.length === 2) {
    e.preventDefault();
    cancelAct();
    pinch = { d: dist(e.touches), z: zoom, m: midOf(e.touches), t: Date.now(), moved: false };
  }
  if (e.touches.length === 3) { pinch = null; tap3 = Date.now(); }
}, { passive: false });

scroller.addEventListener('touchmove', e => {
  if ([...e.touches].some(t => t.touchType === 'stylus') || act?.pen) { e.preventDefault(); return; }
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
  if (!scrollRaf) scrollRaf = requestAnimationFrame(() => { scrollRaf = 0; counter(); });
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

async function addPage(bg) {
  const ref = pages[currentIdx()];
  const p = newPage(bg, ref?.bg === 'pdf' ? null : ref);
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
    const np = newPage(p.bg, p, p.items, p.pp);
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

function scrollToPage(id) { els.get(id)?.el.scrollIntoView({ block: 'start' }); }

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
  if (p.bg !== 'pdf') drawPaper(ctx, p);
  else if (pdfDoc) { await renderPdfPage(pdfDoc, p.pp, ctx, q).promise; ctx.setTransform(q, 0, 0, q, 0, 0); }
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

export async function exportNotebook(n) {
  toast('Preparo il PDF…', 10000);
  const byId = new Map((await db.pagesOf(n.id)).map(p => [p.id, p]));
  const list = n.pages.map(id => byId.get(id)).filter(p => p && !p.deleted);
  let blob = n.pdf ? await db.get('files', n.id) : null;
  if (n.pdf && !blob) blob = await sync.fetchPdf(n.id).catch(() => null);
  if (n.pdf && !blob) return toast('PDF originale non disponibile offline');
  const out = await exportPdf(list, blob);
  toast('PDF pronto', 1500);
  deliverPdf(out, safeName(n.title) + '.pdf');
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

function setTool(t) {
  commitText();
  if (t !== 'lasso') clearSel();
  st.tool = t;
  saveSt();
  syncToolbar();
}

function syncToolbar() {
  document.querySelectorAll('#editor [data-tool]').forEach(b => b.setAttribute('aria-pressed', b.dataset.tool === st.tool));
  const color = st.colors[st.tool];
  colorsEl.querySelectorAll('.sw[data-c]').forEach(b => b.classList.toggle('on', b.dataset.c === color));
  const wk = st.tool in st.widths ? st.tool : null;
  $('#ed-width').hidden = !wk;
  if (wk) { $('#ed-width').value = st.widths[wk]; $('#ed-width').max = wk === 'pen' || wk === 'shape' ? 12 : 40; }
  $('#ed-shape').hidden = st.tool !== 'shape';
  $('#ed-shape').value = st.shape;
  $('#ed-textsize').hidden = st.tool !== 'text';
  $('#ed-textsize').value = st.textSize;
  $('#ed-finger').setAttribute('aria-pressed', st.finger);
  $('#ed-paste').hidden = !clip;
  undoButtons();
}

document.querySelectorAll('#editor [data-tool]').forEach(b => (b.onclick = () => setTool(b.dataset.tool)));
$('#ed-width').oninput = e => { if (st.tool in st.widths) { st.widths[st.tool] = +e.target.value; saveSt(); } };
$('#ed-shape').onchange = e => { st.shape = e.target.value; saveSt(); };
$('#ed-textsize').onchange = e => { st.textSize = +e.target.value; saveSt(); };
$('#ed-undo').onclick = undo;
$('#ed-redo').onclick = redo;
$('#ed-paste').onclick = paste;
$('#ed-zoomin').onclick = () => setZoom(zoom * 1.25);
$('#ed-zoomout').onclick = () => setZoom(zoom / 1.25);
$('#ed-finger').onclick = () => { st.finger = !st.finger; saveSt(); syncToolbar(); toast(st.finger ? 'Disegno col dito attivo: due dita per scorrere' : 'Col dito ora scorri, scrivi con la matita'); };
$('#ed-img').onclick = () => $('#file-img').click();
$('#file-img').onchange = e => { const f = e.target.files[0]; e.target.value = ''; if (f) insertImage(f).catch(err => toast('Immagine non leggibile: ' + err.message)); };
$('#ed-addpage').onclick = e => menu(e.currentTarget, Object.entries(PAPERS).map(([k, label]) => [`Pagina ${label.toLowerCase()}`, () => addPage(k)]));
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
