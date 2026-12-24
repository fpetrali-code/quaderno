// Parti pure del connettore (senza rete): pagina -> SVG, testo -> pagine, intervalli di pagine.
import { paperMarks, holeMarks, strokeSvg, strokeAlpha, fillSvg, wrapText, uid, cleanPage, A4, PAPER_COLOR, LABEL_COLOR, HOLE_COLOR } from '../js/ink.js';
import { gridMarks } from '../js/grid.js';

const esc = s => String(s).replace(/[&<>"]/g, c => `&#${c.charCodeAt(0)};`);
// shortcut: larghezza media di Helvetica al posto della misura vera, va bene per l'a capo approssimato
const measure = s => t => t.length * s * 0.52;

// La pagina come la vedi nell'app (carta, tratti, testi, foto). Le pagine PDF hanno fondo bianco: il loro testo va a parte.
export function pageSvg(raw) {
  const p = cleanPage(raw); // può averla scritta un altro: niente immagini dal disco o dalla rete
  const { w, h } = p, out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">`,
    `<rect width="${w}" height="${h}" fill="${p.bg !== 'pdf' && p.pc ? p.pc : '#fff'}"/>`];
  if (p.bg !== 'pdf') {
    const { L, D, C, T } = paperMarks(p.bg, w, h);
    const d = L.map(([a, b, c, e]) => `M${a} ${b}L${c} ${e}`).join('') +
      C.map(([x, y, r]) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`).join('');
    if (d) out.push(`<path d="${d}" stroke="${PAPER_COLOR}" stroke-width="0.6" fill="none"/>`);
    out.push(...D.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="0.9" fill="${PAPER_COLOR}"/>`));
    out.push(...T.map(([x, y, t]) => `<text x="${x}" y="${y}" font-family="Arial" font-size="9" fill="${LABEL_COLOR}">${esc(t)}</text>`));
    if (p.holes) out.push(...holeMarks(h).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="6" fill="${HOLE_COLOR}" stroke="${PAPER_COLOR}" stroke-width="0.6"/>`));
  }
  for (const it of p.items || []) {
    if (it.t === 'grid') {
      for (const m of gridMarks(it, (t, s) => measure(s)(t))) {
        out.push(m.d ? `<path d="${m.d}" fill="${m.c}" fill-opacity="${m.a ?? 1}"/>`
          : `<text x="${m.x}" y="${m.y}" font-family="Arial" font-size="${m.s}" fill="${m.c}">${esc(m.v)}</text>`);
      }
    } else if (it.p) {
      if (it.f) out.push(`<path d="${fillSvg(it)}" fill="${it.f}"/>`);
      const d = strokeSvg(it), a = strokeAlpha(it);
      if (d) out.push(`<path d="${d}" fill="${it.c}"${a < 1 ? ` fill-opacity="${a}"` : ''}/>`);
    } else if (it.t === 'text') {
      wrapText(it.v, it.w, measure(it.s)).forEach((l, i) =>
        out.push(`<text x="${it.x}" y="${it.y + (i * 1.25 + 0.85) * it.s}" font-family="Arial" font-size="${it.s}" fill="${it.c}">${esc(l)}</text>`));
    } else if (it.t === 'img') {
      out.push(`<image href="${esc(it.src)}" x="${it.x}" y="${it.y}" width="${it.w}" height="${it.h}" preserveAspectRatio="none"/>`);
    }
  }
  return out.join('') + '</svg>';
}

export const typedText = p => (p.items || []).filter(it => (it.t === 'text' || it.t === 'grid') && it.v.trim()).map(it => it.v.trim());
export const hasDrawing = p => (p.items || []).some(it => (it.p && it.t !== 'grid') || it.t === 'img');

// Testo lungo -> pagine A4 con una casella di testo ciascuna.
export function textPages(text, nbId) {
  const [w, h] = A4, s = 13, x = 48, y = 56, width = w - 2 * x, per = Math.floor((h - y - 50) / (s * 1.25));
  const lines = wrapText(String(text).replace(/\r/g, ''), width, measure(s));
  const pages = [];
  for (let i = 0; i < Math.max(lines.length, 1); i += per) {
    const v = lines.slice(i, i + per).join('\n');
    pages.push({ id: uid(), nb: nbId, bg: 'blank', pc: '', holes: false, pp: null, w, h, deleted: false,
      items: [{ i: uid(), t: 'text', x, y, w: width, h: s * 1.25, s, c: '#1f2937', v }] });
  }
  return pages;
}

// "3", "2-5", "1,4,7-9" -> indici da 0; vuoto = tutte (fino a max)
export function pickPages(spec, count, max = 10) {
  if (!spec) return [...Array(Math.min(count, max)).keys()];
  const out = new Set();
  for (const part of String(spec).split(',')) {
    const [a, b = a] = part.split('-').map(n => parseInt(n, 10));
    if (!Number.isFinite(a) || !Number.isFinite(b)) throw new Error(`Intervallo di pagine non valido: "${part.trim()}"`);
    for (let n = Math.max(1, a); n <= Math.min(count, b); n++) out.add(n - 1);
  }
  return [...out].slice(0, max);
}
