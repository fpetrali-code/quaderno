// Geometria e matematica dei tratti: niente DOM, così gira anche nei test con Node.
import { getStroke } from '../vendor/perfect-freehand.mjs';

export const uid = () => crypto.randomUUID();
export const A4 = [595, 842];
export const HL_ALPHA = 0.35;
export const PAPER_COLOR = '#c5cfdc';
export const LABEL_COLOR = '#9aa6b6';
export const HOLE_COLOR = '#d9d6cf';
export const PAPERS = {
  blank: 'Bianca', lines: 'Righe', grid: 'Quadretti', dots: 'Puntini', cornell: 'Cornell', outline: 'A punti',
  mapping: 'Mappa mentale', charting: 'Tabella', sentence: 'Frasi numerate', boxing: 'Riquadri', flow: 'A flusso',
  todo: 'Lista attività', staff: 'Pentagramma',
};
export const PAPER_TONES = { '': 'Bianca', '#fbf6e9': 'Avorio', '#fff6c7': 'Gialla', '#e8f1fb': 'Azzurra', '#eaf6e4': 'Verde', '#fbe9ee': 'Rosa', '#ededed': 'Grigia' };

// Elementi di una pagina (unità = punti PDF, y verso il basso):
//   tratto {i, t:'pen'|'fountain'|'hl'|'shape', c, w, p:[x,y,pressione, ...], raw?} (raw = importato: punti già definitivi, da non smussare)
//   testo  {i, t:'text', x, y, w, h, s, c, v}
//   foto   {i, t:'img', x, y, w, h, src}
const OPTS = {
  pen: { thinning: 0.6, smoothing: 0.5, streamline: 0.45 },
  fountain: { thinning: 1, smoothing: 0.6, streamline: 0.4 }, // thinning 1: la larghezza la decide tutta nibWidths
  hl: { thinning: 0, smoothing: 0.5, streamline: 0.5 },
  shape: { thinning: 0, smoothing: 0, streamline: 0 },
};

export function points(s) {
  const a = [];
  for (let k = 0; k < s.p.length; k += 3) a.push([s.p[k], s.p[k + 1], s.p[k + 2]]);
  return a;
}

// Pennino della stilografica: tenuto a 45°, sottile quando si muove lungo il taglio e pieno di traverso.
const NIB_ANGLE = -Math.PI / 4; // l'asse y va verso il basso
const NIB_THIN = 0.5; // larghezza lungo il taglio rispetto a quella piena
const NIB_INERTIA = 0.65; // quanto resta della larghezza precedente: evita gradini nelle curve strette

// Punti con la larghezza al posto della pressione (0.5 = spessore scelto): conta quanto si preme e in che direzione.
function nibWidths(pts) {
  let prev = null;
  return pts.map(([x, y, pressure], k) => {
    const a = pts[Math.max(0, k - 2)], b = pts[Math.min(pts.length - 1, k + 2)];
    const across = pts.length > 1 ? Math.abs(Math.sin(Math.atan2(b[1] - a[1], b[0] - a[0]) - NIB_ANGLE)) : 1;
    const width = 0.55 * (0.3 + 1.4 * pressure) * (NIB_THIN + (1 - NIB_THIN) * across);
    prev = prev === null ? width : prev * NIB_INERTIA + width * (1 - NIB_INERTIA);
    return [x, y, Math.min(1, prev)];
  });
}

const NIB_STEP = 3; // distanza massima tra due punti

// Scrivendo in fretta i punti arrivano radi: ne aggiunge lungo la curva (Catmull-Rom), così larghezza e punte variano gradualmente.
function densify(pts) {
  const out = pts.slice(0, 1);
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1], b = pts[k], before = pts[k - 2] || a, after = pts[k + 1] || b;
    const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / NIB_STEP);
    for (let i = 1; i < n; i++) {
      const t = i / n;
      const curve = j => 0.5 * (2 * a[j] + (b[j] - before[j]) * t + (2 * before[j] - 5 * a[j] + 4 * b[j] - after[j]) * t * t + (3 * a[j] - before[j] - 3 * b[j] + after[j]) * t ** 3);
      out.push([curve(0), curve(1), a[2] + (b[2] - a[2]) * t]);
    }
    out.push(b);
  }
  return out;
}

// Attacco e stacco affusolati, più corti nei tratti brevi perché punti e accenti restino visibili.
function fountainOutline(s, last) {
  const pts = densify(points(s));
  let length = 0;
  for (let k = 1; k < pts.length; k++) length += Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][1] - pts[k - 1][1]);
  const taper = max => (length > s.w * 2 ? Math.min(max, length * 0.2) : 0);
  return getStroke(nibWidths(pts), {
    size: s.w, ...OPTS.fountain, simulatePressure: false, last,
    start: { taper: taper(s.w * 1.5) },
    end: { taper: last ? taper(s.w * 3) : 0 }, // mentre si scrive la punta non si assottiglia sotto la matita
  });
}

export function outline(s, last = true) {
  if (s.t === 'fountain') return fountainOutline(s, last);
  return getStroke(points(s), { size: s.w, ...OPTS[s.t], ...(s.raw && { streamline: 0 }), simulatePressure: false, last });
}

const f = n => Math.round(n * 100) / 100;

// Contorno chiuso e morbido, solo comandi M/Q/Z: li capiscono sia Path2D sia pdf-lib.
export function svgPath(poly) {
  const n = poly.length;
  if (n < 3) return '';
  const mid = (a, b) => `${f((a[0] + b[0]) / 2)} ${f((a[1] + b[1]) / 2)}`;
  let d = `M${mid(poly[0], poly[1])}`;
  for (let i = 1; i <= n; i++) {
    const a = poly[i % n], b = poly[(i + 1) % n];
    d += `Q${f(a[0])} ${f(a[1])} ${mid(a, b)}`;
  }
  return d + 'Z';
}

export function addPoint(s, x, y, pr) {
  const p = s.p, n = p.length;
  if (n && Math.hypot(x - p[n - 3], y - p[n - 2]) < 0.6) return;
  p.push(Math.round(x * 10) / 10, Math.round(y * 10) / 10, Math.round(pr * 100) / 100);
}

const rule = (L, x0, x1, y0, y1, sp = 26) => { for (let y = y0; y < y1; y += sp) L.push([x0, y, x1, y]); };
const box = (L, x0, y0, x1, y1) => L.push([x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]);

// Righe che arrivano dal server o da un file: le può aver scritte chiunque condivida un quaderno, anche senza usare l'app.
const isId = x => typeof x === 'string' && /^[\w-]{1,64}$/.test(x), HEX = /^#[0-9a-f]{6}$/i, COLOR = /^#[0-9a-f]{3,8}$/i;
export const cleanItems = items => (Array.isArray(items) ? items : []).filter(it => it && typeof it === 'object' && (it.t === 'img'
  ? String(it.src).startsWith('data:image/')
  : COLOR.test(it.c) && (it.t === 'text' ? typeof it.v === 'string' : Array.isArray(it.p) && it.p.every(Number.isFinite))));
export const cleanPage = p => ({ ...p, bg: String(p.bg), pc: HEX.test(p.pc) ? p.pc : '', items: cleanItems(p.items) });
export const cleanNotebook = n => ({
  ...n, title: String(n.title ?? ''), folder: String(n.folder ?? ''),
  pages: (Array.isArray(n.pages) ? n.pages : []).filter(isId),
  files: (Array.isArray(n.files) ? n.files : []).filter(f => f && isId(f.id)).map(f => ({ ...f, name: String(f.name || 'file') })),
});

// Segni della carta in coordinate pagina: L linee, D punti, C cerchi [x, y, raggio], T etichette [x, y, testo].
export function paperMarks(kind, w, h) {
  const L = [], D = [], C = [], T = [], M = 36, wide = w > h;
  const dots = (sp, y0 = sp, keep = () => true) => {
    for (let x = sp; x < w; x += sp) for (let y = y0; y < h; y += sp) if (keep(x, y)) D.push([x, y]);
  };
  switch (kind) {
    case 'lines': rule(L, M, w - M, 80, h - 30); break;
    case 'grid':
      for (let x = 20; x < w; x += 20) L.push([x, 0, x, h]);
      for (let y = 20; y < h; y += 20) L.push([0, y, w, y]);
      break;
    case 'dots': dots(20); break;
    case 'cornell': {
      const cue = M + Math.round((w - 2 * M) * 0.3), sum = Math.round(h * 0.78);
      L.push([M, 70, w - M, 70], [cue, 70, cue, sum], [M, sum, w - M, sum]);
      rule(L, M, w - M, 106, sum - 6);
      rule(L, M, w - M, sum + 40, h - 30);
      T.push([M, 62, 'Titolo e data'], [M + 2, 88, 'Parole chiave e domande'], [cue + 6, 88, 'Appunti'], [M + 2, sum + 18, 'Riassunto']);
      break;
    }
    case 'outline':
      rule(L, M, w - M, 80, h - 30);
      for (const x of [M + 28, M + 56, M + 84]) L.push([x, 56, x, h - 30]);
      break;
    case 'mapping': {
      const r = 64;
      dots(30, 30, (x, y) => Math.hypot(x - w / 2, y - h / 2) > r + 10);
      C.push([w / 2, h / 2, r]);
      break;
    }
    case 'charting': {
      const cols = wide ? 4 : 3, top = 60, bot = h - 36;
      box(L, M, top, w - M, bot);
      L.push([M, top + 32, w - M, top + 32]);
      for (let i = 1; i < cols; i++) { const x = M + (w - 2 * M) * i / cols; L.push([x, top, x, bot]); }
      rule(L, M, w - M, top + 58, bot - 4);
      break;
    }
    case 'sentence': {
      L.push([M + 26, 56, M + 26, h - 30]);
      let n = 1;
      for (let y = 80; y < h - 30; y += 26) { L.push([M, y, w - M, y]); T.push([M + 2, y - 7, String(n++)]); }
      break;
    }
    case 'boxing': {
      const cols = wide ? 3 : 2, rows = wide ? 2 : 3, g = 14, top = 56;
      const bw = (w - 2 * M - g * (cols - 1)) / cols, bh = (h - top - M - g * (rows - 1)) / rows;
      for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
        const x0 = M + c * (bw + g), y0 = top + r * (bh + g);
        box(L, x0, y0, x0 + bw, y0 + bh);
        L.push([x0, y0 + 28, x0 + bw, y0 + 28]);
      }
      break;
    }
    case 'flow': L.push([M, 70, w - M, 70]); dots(28, 98); break;
    case 'todo':
      for (let y = 80; y < h - 30; y += 30) { box(L, M, y - 13, M + 12, y - 1); L.push([M + 22, y, w - M, y]); }
      break;
    case 'staff':
      for (let y = 90; y + 28 < h - 30; y += 70) for (let i = 0; i < 5; i++) L.push([M, y + i * 7, w - M, y + i * 7]);
      break;
  }
  return { L, D, C, T };
}

// Fori ad anelli sul margine sinistro: 4 fori a 80 mm, più vicini se la pagina è bassa.
export function holeMarks(h) {
  const g = Math.min(227, (h - 80) / 3);
  return [-1.5, -0.5, 0.5, 1.5].map(k => [18, h / 2 + k * g]);
}

export function bbox(it) {
  if (!it.p) return [it.x, it.y, it.x + it.w, it.y + (it.h || 0)];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let k = 0; k < it.p.length; k += 3) {
    const x = it.p[k], y = it.p[k + 1];
    if (x < x0) x0 = x; if (x > x1) x1 = x;
    if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const r = it.w / 2;
  return [x0 - r, y0 - r, x1 + r, y1 + r];
}

export function unionBox(items) {
  if (!items.length) return null;
  return items.map(bbox).reduce((a, b) => [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])]);
}

export const inBox = (b, x, y) => x >= b[0] && x <= b[2] && y >= b[1] && y <= b[3];

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
  const t = l ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l)) : 0;
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}

// La gomma cancella solo l'inchiostro, come in GoodNotes: testo e foto si tolgono col lazo.
export function hitStroke(s, x, y, r) {
  if (!s.p) return false;
  const b = bbox(s);
  if (x < b[0] - r || x > b[2] + r || y < b[1] - r || y > b[3] + r) return false;
  const p = s.p, rr = r + s.w / 2;
  if (p.length === 3) return Math.hypot(p[0] - x, p[1] - y) <= rr;
  for (let k = 3; k < p.length; k += 3) if (segDist(x, y, p[k - 3], p[k - 2], p[k], p[k + 1]) <= rr) return true;
  return false;
}

export function inPoly(x, y, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

// Un tratto è preso se almeno metà dei suoi punti cade nel lazo; testo e foto se ci cade il centro.
export function lassoPick(items, poly) {
  return items.filter(it => {
    if (it.lock) return false; // immagine importata come pagina: fa da sfondo
    if (!it.p) {
      const b = bbox(it);
      return inPoly((b[0] + b[2]) / 2, (b[1] + b[3]) / 2, poly);
    }
    let n = 0;
    for (let k = 0; k < it.p.length; k += 3) if (inPoly(it.p[k], it.p[k + 1], poly)) n++;
    return n * 6 >= it.p.length; // n >= metà dei punti (3 numeri per punto)
  }).map(it => it.i);
}

// Scala attorno a (ox, oy), poi sposta di (dx, dy). Restituisce un elemento nuovo.
export function transform(it, dx, dy, s = 1, ox = 0, oy = 0) {
  const X = x => ox + (x - ox) * s + dx, Y = y => oy + (y - oy) * s + dy;
  if (it.p) {
    const p = it.p.slice();
    for (let k = 0; k < p.length; k += 3) { p[k] = X(p[k]); p[k + 1] = Y(p[k + 1]); }
    return { ...it, p, w: it.w * s };
  }
  const o = { ...it, x: X(it.x), y: Y(it.y), w: it.w * s };
  if (it.h) o.h = it.h * s;
  if (it.s) o.s = it.s * s;
  return o;
}

export function shapePoints(kind, x0, y0, x1, y1) {
  const P = [];
  const seg = (ax, ay, bx, by) => {
    const n = Math.max(2, Math.ceil(Math.hypot(bx - ax, by - ay) / 6));
    for (let i = P.length ? 1 : 0; i <= n; i++) P.push(ax + ((bx - ax) * i) / n, ay + ((by - ay) * i) / n, 0.5);
  };
  if (kind === 'rect') {
    seg(x0, y0, x1, y0); seg(x1, y0, x1, y1); seg(x1, y1, x0, y1); seg(x0, y1, x0, y0);
  } else if (kind === 'ellipse') {
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, rx = Math.abs(x1 - x0) / 2, ry = Math.abs(y1 - y0) / 2;
    for (let i = 0; i <= 64; i++) { const a = (i / 64) * Math.PI * 2; P.push(cx + rx * Math.cos(a), cy + ry * Math.sin(a), 0.5); }
  } else {
    seg(x0, y0, x1, y1);
    if (kind === 'arrow') {
      const a = Math.atan2(y1 - y0, x1 - x0), l = Math.min(18, Math.hypot(x1 - x0, y1 - y0) / 3);
      const h1 = [x1 - l * Math.cos(a - 0.45), y1 - l * Math.sin(a - 0.45)], h2 = [x1 - l * Math.cos(a + 0.45), y1 - l * Math.sin(a + 0.45)];
      seg(x1, y1, ...h1); seg(...h1, x1, y1); seg(x1, y1, ...h2);
    }
  }
  return P.map(v => Math.round(v * 10) / 10);
}

// Tratto a mano -> forma pulita, o null se non somiglia a niente. Rettangoli ed ellissi restano dritti, senza rotazione.
export function recognizeShape(p) {
  const pts = points({ p }), [x0, y0] = pts[0], [x1, y1] = pts[pts.length - 1];
  const xs = pts.map(q => q[0]), ys = pts.map(q => q[1]);
  const l = Math.min(...xs), r = Math.max(...xs), t = Math.min(...ys), b = Math.max(...ys), chord = Math.hypot(x1 - x0, y1 - y0);
  if (Math.hypot(r - l, b - t) < 25) return null; // punti e lettere piccole restano come sono
  const off = Math.max(...pts.map(([x, y]) => Math.abs((x - x0) * (y1 - y0) - (y - y0) * (x1 - x0)) / (chord || 1)));
  if (chord > 0.8 * Math.hypot(r - l, b - t) && off < 0.07 * chord) return shapePoints('line', x0, y0, x1, y1);
  const rx = (r - l) / 2, ry = (b - t) / 2;
  if (chord > 0.35 * Math.hypot(r - l, b - t) || Math.min(rx, ry) < 6) return null;
  // distanza media dal contorno ideale, in rapporto alla mezza larghezza
  const mean = f => pts.reduce((a, [x, y]) => a + f(Math.abs(x - l - rx) / rx, Math.abs(y - t - ry) / ry), 0) / pts.length;
  const ellipse = mean((u, v) => Math.abs(Math.hypot(u, v) - 1)), rect = mean((u, v) => 1 - Math.max(u, v));
  if (Math.min(ellipse, rect) > 0.1) return null;
  return shapePoints(rect < ellipse ? 'rect' : 'ellipse', l, t, r, b);
}

// A capo automatico; measure(testo) restituisce la larghezza nelle stesse unità di maxW.
export function wrapText(v, maxW, measure) {
  const out = [];
  for (const para of v.split('\n')) {
    let line = '';
    for (const word of para.split(' ')) {
      const t = line ? line + ' ' + word : word;
      if (line && measure(t) > maxW) { out.push(line); line = word; } else line = t;
    }
    out.push(line);
  }
  return out;
}
