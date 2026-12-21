// Geometria e matematica dei tratti: niente DOM, così gira anche nei test con Node.
import { getStroke } from '../vendor/perfect-freehand.mjs';

export const uid = () => crypto.randomUUID();
export const A4 = [595, 842];
export const HL_ALPHA = 0.35;
export const PAPER_COLOR = '#c5cfdc';
export const PAPERS = { blank: 'Bianca', lines: 'Righe', grid: 'Quadretti', dots: 'Puntini' };

// Elementi di una pagina (unità = punti PDF, y verso il basso):
//   tratto {i, t:'pen'|'hl'|'shape', c, w, p:[x,y,pressione, ...]}
//   testo  {i, t:'text', x, y, w, h, s, c, v}
//   foto   {i, t:'img', x, y, w, h, src}
const OPTS = {
  pen: { thinning: 0.6, smoothing: 0.5, streamline: 0.45 },
  hl: { thinning: 0, smoothing: 0.5, streamline: 0.5 },
  shape: { thinning: 0, smoothing: 0, streamline: 0 },
};

export function points(s) {
  const a = [];
  for (let k = 0; k < s.p.length; k += 3) a.push([s.p[k], s.p[k + 1], s.p[k + 2]]);
  return a;
}

export function outline(s, last = true) {
  return getStroke(points(s), { size: s.w, ...OPTS[s.t], simulatePressure: false, last });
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

export function paperMarks(kind, w, h) {
  const L = [], D = [], s = 20;
  if (kind === 'lines') for (let y = 80; y < h - 30; y += 26) L.push([36, y, w - 36, y]);
  if (kind === 'grid') {
    for (let x = s; x < w; x += s) L.push([x, 0, x, h]);
    for (let y = s; y < h; y += s) L.push([0, y, w, y]);
  }
  if (kind === 'dots') for (let x = s; x < w; x += s) for (let y = s; y < h; y += s) D.push([x, y]);
  return { L, D };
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
