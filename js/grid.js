// Tabelle e grafici: da un elemento "grid" ai segni da disegnare. Niente DOM: lo usano editor, export PDF, connettore e test.
//   {i, t:'grid', k:'table'|'bar'|'line'|'pie', p: cornice, w, c, s: corpo del testo, r: righe di celle (testo), hd, title, v: tutto il testo, per la ricerca}
// La cornice sta in p come per i tratti: spostarla e scalarla è già risolto, e le versioni vecchie dell'app
// la mostrano come rettangolo invece di scartare l'elemento.
import { wrapText } from './ink.js';

export const GRID_KINDS = { table: 'Tabella', bar: 'Barre', line: 'Linee', pie: 'Torta' };
export const MAX_ROWS = 40, MAX_COLS = 9; // 8 serie più le etichette: oltre, i colori non si distinguono
// Ordine fisso: due colori vicini restano distinguibili anche per chi è daltonico.
const SERIES = ['#257de0', '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647'];
const INK = '#1c1c1e', MUTED = '#6b6b70', RULE = '#dcdce0', PAPER = '#ffffff';

// Numeri scritti all'italiana ("1.250,5", "12 %", "€ 30"); null se non è un numero.
export function num(v) {
  let t = String(v ?? '').replace(/[\s€$%']/g, '');
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else if (/^-?[1-9]\d{0,2}(\.\d{3})+$/.test(t)) t = t.replace(/\./g, '');
  const n = t ? +t : NaN;
  return Number.isFinite(n) && Math.abs(n) < 1e15 ? (Math.abs(n) < 1e-9 ? 0 : n) : null;
}
const fmt = n => n.toLocaleString('it-IT', { maximumFractionDigits: 2, ...(Math.abs(n) >= 1e6 && { notation: 'compact' }) });

export function frame({ p }) {
  let [x0, y0] = p, x1 = x0, y1 = y0;
  for (let k = 0; k < p.length; k += 3) { x0 = Math.min(x0, p[k]); x1 = Math.max(x1, p[k]); y0 = Math.min(y0, p[k + 1]); y1 = Math.max(y1, p[k + 1]); }
  return [x0, y0, x1, y1];
}

const f = n => Math.round(n * 100) / 100;
const poly = pts => 'M' + pts.map(([x, y]) => `${f(x)} ${f(y)}`).join('L') + 'Z';
const rect = (x, y, w, h) => poly([[x, y], [x + w, y], [x + w, y + h], [x, y + h]]);
const arc = (cx, cy, r, a, b) => Array.from({ length: Math.max(2, Math.ceil(Math.abs(b - a) * 14)) + 1 }, (_, i, l = Math.max(2, Math.ceil(Math.abs(b - a) * 14))) => [cx + r * Math.cos(a + ((b - a) * i) / l), cy + r * Math.sin(a + ((b - a) * i) / l)]);
const disc = (x, y, r) => poly(arc(x, y, r, 0, Math.PI * 2));
function segment(a, b, w) {
  const l = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (-(b[1] - a[1]) / l) * (w / 2), ny = ((b[0] - a[0]) / l) * (w / 2);
  return poly([[a[0] + nx, a[1] + ny], [b[0] + nx, b[1] + ny], [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]);
}
// Barra con l'estremità arrotondata e la base dritta; h negativa = verso il basso.
function bar(x, base, w, h, r) {
  const top = base - h, s = Math.sign(h), q = Math.min(r, w / 2, Math.abs(h));
  return `M${f(x)} ${f(base)}L${f(x)} ${f(top + s * q)}Q${f(x)} ${f(top)} ${f(x + q)} ${f(top)}L${f(x + w - q)} ${f(top)}Q${f(x + w)} ${f(top)} ${f(x + w)} ${f(top + s * q)}L${f(x + w)} ${f(base)}Z`;
}

function cut(v, max, W, s) {
  if (W(v, s) <= max) return v;
  let n = v.length;
  while (n > 0 && W(v.slice(0, n) + '…', s) > max) n--;
  return n ? v.slice(0, n) + '…' : '';
}

// ---------- tabella ----------

function cellLines(v, max, W, s) {
  const out = [];
  for (let l of wrapText(v, max, t => W(t, s))) {
    while (l.length > 1 && W(l, s) > max) { // parola più larga della colonna
      let n = l.length - 1;
      while (n > 1 && W(l.slice(0, n), s) > max) n--;
      out.push(l.slice(0, n));
      l = l.slice(n);
    }
    out.push(l);
  }
  return out;
}

function tableLayout(r, width, s, W) {
  const cw = width / r[0].length, pad = s * 0.55;
  const cells = r.map(row => row.map(v => cellLines(v, Math.max(s, cw - 2 * pad), W, s)));
  return { cw, pad, cells, heights: cells.map(row => Math.max(...row.map(l => l.length)) * s * 1.3 + 2 * pad) };
}
export const tableHeight = (r, width, s, W) => tableLayout(r, width, s, W).heights.reduce((a, b) => a + b, 0);

function table(it, W) {
  const [x0, y0, x1, y1] = frame(it), { s, w } = it, { cw, pad, cells, heights } = tableLayout(it.r, x1 - x0, s, W);
  const k = (y1 - y0) / heights.reduce((a, b) => a + b, 0); // nel PDF il carattere è un po' diverso: le righe si adattano alla cornice
  const out = [{ d: rect(x0, y0, x1 - x0, y1 - y0), c: PAPER }];
  if (it.hd) out.push({ d: rect(x0, y0, x1 - x0, heights[0] * k), c: it.c, a: 0.18 });
  const line = (x, y, lw, lh) => out.push({ d: rect(x - w / 2, y - w / 2, lw + w, lh + w), c: it.c });
  let y = y0;
  cells.forEach((row, i) => {
    line(x0, y, x1 - x0, 0);
    row.forEach((lines, j) => lines.forEach((v, n) => {
      if (!v) return;
      const right = !(it.hd && !i) && num(it.r[i][j]) !== null; // i numeri si allineano a destra
      out.push({ v, x: right ? x0 + (j + 1) * cw - pad - W(v, s) : x0 + j * cw + pad, y: y + pad + (n * 1.3 + 1) * s, s, c: INK });
    }));
    y += heights[i] * k;
  });
  line(x0, y1, x1 - x0, 0);
  for (let j = 0; j <= it.r[0].length; j++) line(x0 + j * cw, y0, 0, y1 - y0);
  return out;
}

// ---------- grafici ----------

export function ticks(lo, hi) {
  if (hi <= lo) hi = lo + 1;
  const raw = (hi - lo) / 4, m = 10 ** Math.floor(Math.log10(raw)), step = ([1, 2, 2.5, 5].find(k => k * m >= raw * 0.999) || 10) * m;
  const a = Math.floor(lo / step + 1e-9), z = Math.ceil(hi / step - 1e-9);
  return Array.from({ length: Math.min(12, z - a + 1) }, (_, i) => +((a + i) * step).toPrecision(12));
}

function chart(it, W) {
  const { s } = it, m = s * 0.9, out = [];
  let [x0, y0, x1, y1] = frame(it);
  out.push({ d: rect(x0, y0, x1 - x0, y1 - y0), c: PAPER });
  x0 += m; y0 += m; x1 -= m; y1 -= m;
  const text = (v, x, y, { c = INK, size = s, align = 0 } = {}) => v && out.push({ v, x: x - align * W(v, size), y, s: size, c });
  if (it.title) { text(cut(it.title, x1 - x0, W, s * 1.25), x0, y0 + s * 1.1, { size: s * 1.25 }); y0 += s * 2.1; }
  const rows = it.r.slice(1).filter(row => row.some(v => v.trim()));
  if (it.k === 'pie') return pie(it, rows, [x0, y0, x1, y1], W, out, text);

  const n = it.r[0].length - 1, names = it.r[0].slice(1).map((v, j) => v.trim() || `Serie ${j + 1}`), color = j => (n > 1 ? SERIES[j] : it.c);
  if (n > 1) { // legenda
    let x = x0, y = y0;
    names.forEach((name, j) => {
      const label = cut(name, (x1 - x0) / 2, W, s), w = s * 1.1 + W(label, s);
      if (x > x0 && x + w > x1) { x = x0; y += s * 1.6; }
      out.push({ d: rect(x, y + s * 0.15, s * 0.75, s * 0.75), c: color(j) });
      text(label, x + s * 1.1, y + s * 0.88);
      x += w + s * 1.2;
    });
    y0 = y + s * 1.9;
  }
  const vals = rows.map(row => row.slice(1).map(num)), all = vals.flat().filter(v => v !== null);
  const lo = Math.min(...all), hi = Math.max(...all), T = all.length ? (it.k === 'bar' ? ticks(Math.min(0, lo), Math.max(0, hi)) : ticks(lo, hi)) : [0, 1];
  const left = x0 + Math.max(...T.map(t => W(fmt(t), s))) + s * 0.7, bottom = y1 - s * 1.7, top = y0 + s * 1.2;
  const Y = v => bottom - ((v - T[0]) / (T[T.length - 1] - T[0])) * (bottom - top), hair = s * 0.06;
  for (const t of T) {
    out.push({ d: rect(left, Y(t) - hair / 2, x1 - left, hair), c: t === 0 ? MUTED : RULE });
    text(fmt(t), left - s * 0.6, Y(t) + s * 0.35, { c: MUTED, align: 1 });
  }
  const band = (x1 - left) / Math.max(1, rows.length), every = Math.max(1, Math.ceil((s * 3) / band)), X = i => left + band * (i + 0.5);
  rows.forEach((row, i) => i % every || text(cut(row[0].trim(), band * every - s * 0.4, W, s), X(i), y1 - s * 0.2, { c: MUTED, align: 0.5 }));

  if (it.k === 'bar') {
    const gap = n > 1 ? s * 0.15 : 0, bw = Math.min(s * 2.2, (band * 0.76 - gap * (n - 1)) / n);
    vals.forEach((row, i) => row.forEach((v, j) => {
      if (v === null) return;
      const x = X(i) - (bw * n + gap * (n - 1)) / 2 + j * (bw + gap), h = Y(0) - Y(v), label = fmt(v);
      if (h) out.push({ d: bar(x, Y(0), bw, h, s * 0.35), c: color(j) });
      if (n === 1 && W(label, s) < band) text(label, X(i), h < 0 ? Y(v) + s * 1.1 : Y(v) - s * 0.35, { align: 0.5 });
    }));
  } else {
    for (let j = 0; j < n; j++) {
      const at = vals.map((row, i) => (row[j] === null ? null : [X(i), Y(row[j])])), dots = rows.length <= 25;
      at.forEach((p, i) => { if (p && at[i + 1]) out.push({ d: segment(p, at[i + 1], s * 0.18), c: color(j) }); });
      at.forEach(p => {
        if (!p) return;
        if (dots) out.push({ d: disc(...p, s * 0.52), c: PAPER });
        out.push({ d: disc(...p, dots ? s * 0.36 : s * 0.09), c: color(j) });
      });
      const last = at.findLastIndex(Boolean);
      if (n === 1 && last >= 0) text(fmt(vals[last][0]), Math.min(at[last][0], x1 - W(fmt(vals[last][0]), s) / 2), at[last][1] - s * 0.75, { align: 0.5 });
    }
  }
  return out;
}

function pie(it, rows, [x0, y0, x1, y1], W, out, text) {
  const { s } = it;
  let parts = rows.map(row => [row[0].trim() || 'Senza nome', num(row[1])]).filter(p => p[1] > 0);
  if (parts.length > 8) parts = [...parts.slice(0, 7), ['Altri', parts.slice(7).reduce((a, p) => a + p[1], 0)]];
  const total = parts.reduce((a, p) => a + p[1], 0), r = Math.max(1, Math.min((y1 - y0) / 2, (x1 - x0) * 0.27)), cx = x0 + r, cy = (y0 + y1) / 2;
  let a = -Math.PI / 2;
  const cuts = [];
  parts.forEach(([, v], i) => {
    const b = a + (v / total) * Math.PI * 2;
    out.push({ d: poly([[cx, cy], ...arc(cx, cy, r, a, b)]), c: SERIES[i] });
    cuts.push([cx + r * 1.02 * Math.cos(a), cy + r * 1.02 * Math.sin(a)]);
    a = b;
  });
  if (parts.length > 1) for (const e of cuts) out.push({ d: segment([cx, cy], e, s * 0.16), c: PAPER }); // filo bianco tra gli spicchi
  const lx = cx + r + s * 1.8, step = Math.min(s * 1.9, (y1 - y0) / Math.max(1, parts.length));
  parts.forEach(([name, v], i) => {
    const y = cy + (i - (parts.length - 1) / 2) * step, pc = `${fmt(v)} (${Math.round((v / total) * 100)}%)`, room = x1 - lx - s * 1.8;
    out.push({ d: rect(lx, y - s * 0.4, s * 0.75, s * 0.75), c: SERIES[i] });
    text(cut(name, room - W(pc, s), W, s), lx + s * 1.1, y + s * 0.33);
    text(pc, x1, y + s * 0.33, { align: 1, c: MUTED });
  });
  return out;
}

// Segni in ordine: {d, c, a?} forma piena, {v, x, y, s, c} testo con la linea di base in y. W(testo, corpo) = larghezza.
export const gridMarks = (it, W) => (it.k === 'table' ? table : chart)(it, W);
export const gridText = ({ title, r }) => [title, ...r.map(row => row.join(' '))].map(t => t.trim()).filter(Boolean).join('\n');
export const validGrid = it => it.k in GRID_KINDS && Array.isArray(it.r) && it.r.length > 0 && it.r.length <= MAX_ROWS
  && it.r.every(row => Array.isArray(row) && row.length > 0 && row.length <= MAX_COLS && row.length === it.r[0].length && row.every(v => typeof v === 'string'))
  && typeof it.title === 'string' && typeof it.v === 'string' && it.s > 0.1 && it.s < 1000 && it.w >= 0 && it.p.length >= 6;
