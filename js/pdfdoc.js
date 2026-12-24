// PDF: lettura e disegno con pdf.js, export con pdf-lib. Caricati solo quando servono.
import { paperMarks, holeMarks, PAPER_COLOR, LABEL_COLOR, HOLE_COLOR, strokeSvg, strokeAlpha, fillSvg, wrapText } from './ink.js';
import { gridMarks } from './grid.js';

let lib;
async function pdfjs() {
  if (!lib) {
    lib = await import('../vendor/pdf.min.mjs');
    lib.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  return lib;
}

// shortcut: niente cMap, quindi i PDF con font asiatici non incorporati possono mostrare caratteri sbagliati.
export async function loadPdf(blob) {
  const { getDocument } = await pdfjs();
  return getDocument({
    data: new Uint8Array(await blob.arrayBuffer()),
    standardFontDataUrl: new URL('../vendor/standard_fonts/', import.meta.url).href,
  }).promise;
}

export async function pdfPageSizes(blob) {
  const doc = await loadPdf(blob);
  const out = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const v = (await doc.getPage(i)).getViewport({ scale: 1 });
    out.push({ w: Math.round(v.width * 10) / 10, h: Math.round(v.height * 10) / 10 });
  }
  doc.destroy();
  return out;
}

export function renderPdfPage(doc, idx, ctx, scale) {
  let task = null, cancelled = false;
  const promise = doc.getPage(idx + 1).then(pg => {
    if (cancelled) return;
    ctx.setTransform(1, 0, 0, 1, 0, 0); // pdf.js applica da sé la scala del viewport
    task = pg.render({ canvasContext: ctx, viewport: pg.getViewport({ scale }) });
    return task.promise;
  });
  promise.catch(() => {});
  return { promise, cancel() { cancelled = true; task?.cancel(); } };
}

const rgbOf = (rgb, hex) => rgb(parseInt(hex.slice(1, 3), 16) / 255, parseInt(hex.slice(3, 5), 16) / 255, parseInt(hex.slice(5, 7), 16) / 255);
// Helvetica standard copre solo WinAnsi: il resto diventa "?" invece di far fallire l'export.
export const winAnsi = s => s.replace(/[^\x20-\x7e\xa0-\xff€‘’“”–—…•]/g, '?');
const dataUrlBytes = src => Uint8Array.from(atob(src.split(',')[1]), ch => ch.charCodeAt(0));

// shortcut: sulle pagine PDF ruotate (/Rotate) l'inchiostro esportato finisce nel posto sbagliato; da gestire se capita.
// getBlob(chiave) -> Blob del PDF di origine: '' = PDF importato col quaderno, altrimenti id del PDF aggiunto (p.pf).
export async function exportPdf(pages, getBlob) {
  const { PDFDocument, StandardFonts, rgb } = await import('../vendor/pdf-lib.esm.min.js');
  const out = await PDFDocument.create();
  const srcs = new Map();
  const srcFor = async key => {
    if (!srcs.has(key)) {
      const b = await getBlob(key);
      srcs.set(key, b ? await PDFDocument.load(await b.arrayBuffer(), { ignoreEncryption: true }) : null);
    }
    return srcs.get(key);
  };
  const font = await out.embedFont(StandardFonts.Helvetica);
  const imgs = new Map();
  for (const p of pages) {
    let page, ox = 0, top = p.h;
    const src = p.bg === 'pdf' ? await srcFor(p.pf || '') : null;
    if (src) {
      [page] = await out.copyPages(src, [p.pp]);
      out.addPage(page);
      const cb = page.getCropBox();
      ox = cb.x;
      top = cb.y + cb.height;
    } else {
      page = out.addPage([p.w, p.h]);
      if (p.pc) page.drawRectangle({ x: 0, y: 0, width: p.w, height: p.h, color: rgbOf(rgb, p.pc) });
      const { L, D, C, T } = paperMarks(p.bg, p.w, p.h), color = rgbOf(rgb, PAPER_COLOR);
      for (const [a, b, c, d] of L) page.drawLine({ start: { x: a, y: p.h - b }, end: { x: c, y: p.h - d }, thickness: 0.6, color });
      for (const [x, y] of D) page.drawCircle({ x, y: p.h - y, size: 0.9, color });
      for (const [x, y, r] of C) page.drawCircle({ x, y: p.h - y, size: r, borderColor: color, borderWidth: 0.6 });
      for (const [x, y, t] of T) page.drawText(t, { x, y: p.h - y, size: 9, font, color: rgbOf(rgb, LABEL_COLOR) });
      if (p.holes) for (const [x, y] of holeMarks(p.h)) page.drawCircle({ x, y: p.h - y, size: 6, color: rgbOf(rgb, HOLE_COLOR), borderColor: color, borderWidth: 0.6 });
    }
    for (const it of p.items) {
      if (it.t === 'grid') {
        for (const m of gridMarks(it, (t, s) => font.widthOfTextAtSize(winAnsi(t), s))) {
          if (m.d) page.drawSvgPath(m.d, { x: ox, y: top, color: rgbOf(rgb, m.c), opacity: m.a ?? 1, borderWidth: 0 });
          else page.drawText(winAnsi(m.v), { x: ox + m.x, y: top - m.y, size: m.s, font, color: rgbOf(rgb, m.c) });
        }
      } else if (it.p) {
        if (it.f) page.drawSvgPath(fillSvg(it), { x: ox, y: top, color: rgbOf(rgb, it.f), borderWidth: 0 });
        const d = strokeSvg(it);
        // drawSvgPath capovolge l'asse y: con y = bordo alto le coordinate della pagina restano valide
        if (d) page.drawSvgPath(d, { x: ox, y: top, color: rgbOf(rgb, it.c), opacity: strokeAlpha(it), borderWidth: 0 });
      } else if (it.t === 'text') {
        const lines = wrapText(winAnsi(it.v), it.w, t => font.widthOfTextAtSize(t, it.s));
        lines.forEach((l, i) => page.drawText(l, { x: ox + it.x, y: top - it.y - (i * 1.25 + 0.85) * it.s, size: it.s, font, color: rgbOf(rgb, it.c) }));
      } else if (it.t === 'img') {
        let im = imgs.get(it.src);
        if (!im) {
          const bytes = dataUrlBytes(it.src);
          im = it.src.startsWith('data:image/png') ? await out.embedPng(bytes) : await out.embedJpg(bytes);
          imgs.set(it.src, im);
        }
        page.drawImage(im, { x: ox + it.x, y: top - it.y - it.h, width: it.w, height: it.h });
      }
    }
  }
  return new Blob([await out.save()], { type: 'application/pdf' });
}
