// Import di file esterni: archivi zip (export GoodNotes, ma anche .docx e .pptx lo sono),
// immagini come pagine, Word e PowerPoint convertiti in PDF da annotare.
import { uid, A4 } from './ink.js';
import { winAnsi, loadPdf } from './pdfdoc.js';

// ---------- zip ----------

// Restituisce Map nome -> funzione che legge il contenuto (Uint8Array). Legge a pezzi dal file:
// un backup di GoodNotes può pesare più della memoria dell'iPad.
// shortcut: niente zip64, quindi archivi oltre 4 GB o con più di 65535 file non si aprono.
export async function unzip(blob) {
  const part = async (a, b) => new Uint8Array(await blob.slice(a, b).arrayBuffer());
  const base = Math.max(0, blob.size - 65557), tail = await part(base), td = new DataView(tail.buffer);
  let e = tail.length - 22;
  while (e >= 0 && td.getUint32(e, true) !== 0x06054b50) e--;
  if (e < 0) throw new Error('archivio zip non valido');
  const count = td.getUint16(e + 10, true), size = td.getUint32(e + 12, true), start = td.getUint32(e + 16, true);
  if (start === 0xffffffff || count === 0xffff) throw new Error('archivio oltre 4 GB: esporta meno quaderni alla volta');
  const cd = await part(start, start + size), dv = new DataView(cd.buffer);
  const out = new Map(), dec = new TextDecoder();
  for (let n = count, o = 0; n > 0; n--) {
    if (o + 46 > cd.length || dv.getUint32(o, true) !== 0x02014b50) throw new Error('archivio zip non valido');
    const method = dv.getUint16(o + 10, true), len = dv.getUint32(o + 20, true), lh = dv.getUint32(o + 42, true);
    const nlen = dv.getUint16(o + 28, true), skip = dv.getUint16(o + 30, true) + dv.getUint16(o + 32, true);
    const name = dec.decode(cd.subarray(o + 46, o + 46 + nlen));
    if (!name.endsWith('/')) {
      out.set(name, async () => {
        const h = new DataView((await part(lh, lh + 30)).buffer), at = lh + 30 + h.getUint16(26, true) + h.getUint16(28, true);
        const data = await part(at, at + len);
        if (method === 0) return data;
        if (method === 8) return inflate(data);
        throw new Error('compressione zip non supportata');
      });
    }
    o += 46 + nlen + skip;
  }
  return out;
}

const inflate = async d => new Uint8Array(await new Response(
  new Blob([d]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer());

// ---------- immagini ----------

// Ridimensiona e converte in JPEG (dataURL) per tenerla dentro la pagina.
export async function imageData(blob, max = 1600) {
  const bmp = await createImageBitmap(blob);
  const s = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const c = Object.assign(document.createElement('canvas'), { width: Math.round(bmp.width * s), height: Math.round(bmp.height * s) });
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff'; // shortcut: JPEG senza trasparenza, i PNG trasparenti diventano a fondo bianco
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  return { src: c.toDataURL('image/jpeg', 0.85), w: c.width, h: c.height };
}

// Una pagina per immagine, larga come un A4 (orizzontale se l'immagine lo è); l'immagine è bloccata
// (lock) così il lazo non la sposta per sbaglio mentre selezioni la scrittura sopra.
export async function imagePages(files) {
  const out = [];
  for (const f of files) {
    const im = await imageData(f, 2000);
    const w = im.w > im.h ? A4[1] : A4[0], h = Math.round((w * im.h) / im.w);
    out.push({ w, h, items: [{ i: uid(), t: 'img', x: 0, y: 0, w, h, src: im.src, lock: true }] });
  }
  return out;
}

// ---------- immagini e riempimenti di GoodNotes ----------

const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) });

// Immagine o PDF (gli adesivi lo sono) -> qualcosa che drawImage accetta. null se il browser non lo sa leggere.
export async function picture(bytes, max = 1400) {
  if (new TextDecoder().decode(bytes.subarray(0, 4)) !== '%PDF') return createImageBitmap(new Blob([bytes])).catch(() => null);
  const doc = await loadPdf(new Blob([bytes])), pg = await doc.getPage(1), v = pg.getViewport({ scale: 1 });
  const vp = pg.getViewport({ scale: max / Math.max(v.width, v.height) }), c = canvas(vp.width, vp.height);
  await pg.render({ canvasContext: c.getContext('2d'), viewport: vp, background: 'rgba(0,0,0,0)' }).promise;
  doc.destroy();
  return c;
}

// Disegna in un elemento foto largo w x h punti. JPEG se è tutto opaco, PNG se c'è trasparenza: le pagine si sincronizzano, devono pesare poco.
export function bake(x, y, w, h, i, draw, max = 1400) {
  const s = Math.min(3, max / Math.max(w, h)), c = canvas(w * s, h * s), ctx = c.getContext('2d');
  ctx.scale(c.width / w, c.height / h);
  draw(ctx);
  const px = ctx.getImageData(0, 0, c.width, c.height).data;
  let clear = false;
  for (let k = 3; k < px.length && !clear; k += 4) clear = px[k] < 250;
  return { i, t: 'img', x, y, w, h, src: clear ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.85) };
}

// ---------- Word e PowerPoint -> PDF ----------
// shortcut: conversione approssimata (testo, grassetto/corsivo, titoli, elenchi, tabelle come testo,
// immagini PNG/JPEG/GIF/WebP). Font, colonne, forme, temi e animazioni si perdono:
// per un risultato fedele va salvato in PDF da Word/PowerPoint e importato quello.

export async function officeToPdf(file) {
  const z = await unzip(file);
  if (z.has('word/document.xml')) return docxToPdf(z);
  if (z.has('ppt/presentation.xml')) return pptxToPdf(z);
  throw new Error('non è un documento Word (.docx) o PowerPoint (.pptx)');
}

const parseXml = async (z, name) => {
  const f = name && z.get(name);
  return f ? new DOMParser().parseFromString(new TextDecoder().decode(await f()), 'application/xml') : null;
};
const all = (el, tag) => (el ? [...el.getElementsByTagName(tag)] : []);
const first = (el, tag) => (el ? el.getElementsByTagName(tag)[0] || null : null);
const kids = (el, tag) => (el ? [...el.children].filter(c => c.tagName === tag) : []);
const attr = (el, name) => el?.getAttribute(name) ?? null;

function resolvePath(dir, target) {
  if (target.startsWith('/')) return target.slice(1);
  const out = [];
  for (const part of (dir + target).split('/')) part === '..' ? out.pop() : part !== '.' && out.push(part);
  return out.join('/');
}

// Relazioni di una parte del documento: rId -> percorso nel pacchetto.
async function rels(z, path) {
  const dir = path.slice(0, path.lastIndexOf('/') + 1);
  const d = await parseXml(z, `${dir}_rels/${path.slice(dir.length)}.rels`);
  return new Map(all(d, 'Relationship').map(r => [attr(r, 'Id'), resolvePath(dir, attr(r, 'Target'))]));
}

async function newPdf() {
  const lib = await import('../vendor/pdf-lib.esm.min.js');
  const doc = await lib.PDFDocument.create();
  const F = {
    r: await doc.embedFont(lib.StandardFonts.Helvetica),
    b: await doc.embedFont(lib.StandardFonts.HelveticaBold),
    i: await doc.embedFont(lib.StandardFonts.HelveticaOblique),
    bi: await doc.embedFont(lib.StandardFonts.HelveticaBoldOblique),
  };
  const color = hex => lib.rgb(parseInt(hex.slice(0, 2), 16) / 255, parseInt(hex.slice(2, 4), 16) / 255, parseInt(hex.slice(4, 6), 16) / 255);
  const imgs = new Map();
  // PNG e JPEG vanno diretti; altri formati passano da un canvas, quelli che il browser non legge (EMF, WMF) si saltano.
  async function image(z, path) {
    if (!imgs.has(path)) {
      let im = null;
      try {
        const b = await z.get(path)();
        if (b[0] === 0x89 && b[1] === 0x50) im = await doc.embedPng(b);
        else if (b[0] === 0xff && b[1] === 0xd8) im = await doc.embedJpg(b);
        else {
          const bmp = await createImageBitmap(new Blob([b]));
          const c = Object.assign(document.createElement('canvas'), { width: bmp.width, height: bmp.height });
          c.getContext('2d').drawImage(bmp, 0, 0);
          im = await doc.embedPng(await (await new Promise(res => c.toBlob(res, 'image/png'))).arrayBuffer());
        }
      } catch { im = null; }
      imgs.set(path, im);
    }
    return imgs.get(path);
  }
  return { doc, F, color, image, save: async () => new Blob([await doc.save()], { type: 'application/pdf' }) };
}

const fontOf = (F, r) => F[(r.b ? 'b' : '') + (r.i ? 'i' : '') || 'r'];

// Spezza i run di testo in righe larghe al massimo w. Riga: { parts:[{t, f, size, color, w}], w, size }.
export function breakLines(runs, w, F) {
  const lines = [];
  let cur = { parts: [], w: 0, size: 0 };
  const end = () => {
    while (cur.parts.length && !cur.parts.at(-1).t.trim()) cur.w -= cur.parts.pop().w;
    lines.push(cur);
    cur = { parts: [], w: 0, size: 0 };
  };
  const add = (t, f, r) => {
    const tw = f.widthOfTextAtSize(t, r.size);
    cur.parts.push({ t, f, size: r.size, color: r.color, w: tw });
    cur.w += tw;
    cur.size = Math.max(cur.size, r.size);
  };
  for (const r of runs) {
    if (r.br) { cur.size ||= r.size; end(); continue; }
    const f = fontOf(F, r);
    for (const tok of winAnsi(r.t.replace(/\s/g, ' ')).split(/( +)/)) {
      if (!tok) continue;
      if (tok[0] === ' ') { if (cur.parts.length) add(' ', f, r); continue; }
      let word = tok;
      while (word) {
        const tw = f.widthOfTextAtSize(word, r.size);
        if (cur.w + tw <= w) { add(word, f, r); break; }
        if (cur.parts.length) { end(); continue; }
        // parola più lunga della riga: va spezzata
        let n = word.length - 1;
        while (n > 1 && f.widthOfTextAtSize(word.slice(0, n), r.size) > w) n--;
        add(word.slice(0, n), f, r);
        end();
        word = word.slice(n);
      }
    }
  }
  if (cur.parts.length || !lines.length) { cur.size ||= runs.find(r => r.size)?.size || 11; end(); }
  return lines;
}

function drawLine(page, line, x, baseline, color, fallback) {
  for (const p of line.parts) {
    if (p.t.trim()) page.drawText(p.t, { x, y: baseline, size: p.size, font: p.f, color: color(p.color || fallback) });
    x += p.w;
  }
}

async function docxToPdf(z) {
  const { doc, F, color, image, save } = await newPdf();
  const d = await parseXml(z, 'word/document.xml'), rel = await rels(z, 'word/document.xml');
  const W = A4[0], H = A4[1], M = 56, CW = W - 2 * M;
  let page, y;
  const newPage = () => { page = doc.addPage([W, H]); y = M; };
  newPage();

  async function block(seg, align, after) {
    if (seg.pb) return newPage();
    if (seg.img) {
      const im = await image(z, seg.img);
      if (!im) return;
      let w = seg.w || im.width, h = seg.h || im.height;
      const s = Math.min(1, CW / w, (H - 2 * M) / h);
      w *= s; h *= s;
      if (y + h > H - M) newPage();
      page.drawImage(im, { x: align === 'center' ? M + (CW - w) / 2 : M, y: H - y - h, width: w, height: h });
      y += h + 6;
      return;
    }
    for (const line of breakLines(seg.runs, CW, F)) {
      const lh = line.size * 1.3;
      if (y + lh > H - M) newPage();
      const x = align === 'center' ? M + (CW - line.w) / 2 : align === 'right' || align === 'end' ? M + CW - line.w : M;
      drawLine(page, line, x, H - y - line.size, color, '1f2937');
      y += lh;
    }
    y += after;
  }

  async function paragraph(p, plainText) {
    const pPr = p && first(p, 'w:pPr');
    const style = attr(first(pPr, 'w:pStyle'), 'w:val') || '';
    const hm = /(?:heading|titolo)\s*(\d)/i.exec(style), title = /^(title|titolo)$/i.test(style);
    const base = title ? 24 : hm ? [20, 16, 14, 12.5][+hm[1] - 1] || 12 : 11;
    const align = attr(first(pPr, 'w:jc'), 'w:val');
    const bullet = first(pPr, 'w:numPr') || /list|elenco/i.test(style);
    const segs = [{ runs: bullet && plainText == null ? [{ t: '•  ', size: base }] : [] }];
    const runs = () => segs.at(-1).runs || (segs.push({ runs: [] }), segs.at(-1).runs);
    if (plainText != null) runs().push({ t: plainText, size: base });
    for (const r of p ? all(p, 'w:r') : []) {
      const rPr = first(r, 'w:rPr');
      const on = tag => { const e = first(rPr, tag); return !!e && !/^(0|false)$/.test(attr(e, 'w:val') || ''); };
      const sz = +attr(first(rPr, 'w:sz'), 'w:val');
      const c = attr(first(rPr, 'w:color'), 'w:val');
      const st = { b: !!(hm || title) || on('w:b'), i: on('w:i'), size: hm || title || !sz ? base : sz / 2, color: /^[0-9a-f]{6}$/i.test(c || '') ? c : null };
      for (const el of r.children) {
        if (el.tagName === 'w:t') runs().push({ ...st, t: el.textContent });
        else if (el.tagName === 'w:tab') runs().push({ ...st, t: '    ' });
        else if (el.tagName === 'w:br') attr(el, 'w:type') === 'page' ? segs.push({ pb: true }) : runs().push({ ...st, br: true });
        else if (el.tagName === 'w:drawing' || el.tagName === 'w:pict') {
          const path = rel.get(attr(first(el, 'a:blip'), 'r:embed') || attr(first(el, 'v:imagedata'), 'r:id'));
          const ext = first(el, 'wp:extent');
          if (path) segs.push({ img: path, w: +attr(ext, 'cx') / 12700 || 0, h: +attr(ext, 'cy') / 12700 || 0 });
        }
      }
    }
    for (const [i, seg] of segs.entries()) {
      if (seg.runs && !seg.runs.length && segs.length > 1) continue; // run vuoti accanto a un'immagine
      await block(seg, align, i === segs.length - 1 ? base * 0.45 : 0);
    }
  }

  for (const el of first(d, 'w:body')?.children || []) {
    if (el.tagName === 'w:p') await paragraph(el);
    else if (el.tagName === 'w:tbl') {
      for (const tr of kids(el, 'w:tr')) await paragraph(null, kids(tr, 'w:tc').map(tc => all(tc, 'w:t').map(t => t.textContent).join('')).join('   |   '));
    }
  }
  return save();
}

const luminance = hex => (0.299 * parseInt(hex.slice(0, 2), 16) + 0.587 * parseInt(hex.slice(2, 4), 16) + 0.114 * parseInt(hex.slice(4, 6), 16)) / 255;

async function pptxToPdf(z) {
  const { doc, F, color, image, save } = await newPdf();
  const pres = await parseXml(z, 'ppt/presentation.xml'), prel = await rels(z, 'ppt/presentation.xml');
  const sz = first(pres, 'p:sldSz'), cx = +attr(sz, 'cx') || 12192000, cy = +attr(sz, 'cy') || 6858000;
  const W = A4[1], k = W / cx, H = Math.round(cy * k); // k: EMU -> punti della pagina
  const fk = k * 12700; // punti tipografici della slide -> punti della pagina
  const box = xf => xf && first(xf, 'a:off') && [+attr(first(xf, 'a:off'), 'x') * k, +attr(first(xf, 'a:off'), 'y') * k, +attr(first(xf, 'a:ext'), 'cx') * k, +attr(first(xf, 'a:ext'), 'cy') * k];
  const phKey = sp => { const ph = first(sp, 'p:ph'); return ph && [attr(ph, 'type') || 'body', attr(ph, 'idx')]; };

  for (const id of all(pres, 'p:sldId')) {
    const path = prel.get(attr(id, 'r:id'));
    const s = await parseXml(z, path);
    if (!s) continue;
    const srel = await rels(z, path);
    const layout = await parseXml(z, [...srel.values()].find(p => p.includes('slideLayouts/')));
    const page = doc.addPage([W, H]);
    const bg = attr(first(first(s, 'p:bg'), 'a:srgbClr'), 'val');
    if (bg) page.drawRectangle({ x: 0, y: 0, width: W, height: H, color: color(bg) });
    const dark = bg && luminance(bg) < 0.5;
    // shortcut: gruppi di forme senza la loro trasformazione, quindi i figli di un gruppo ridimensionato finiscono spostati.
    for (const pic of all(s, 'p:pic')) {
      const b = box(first(first(pic, 'p:spPr'), 'a:xfrm')), im = b && await image(z, srel.get(attr(first(pic, 'a:blip'), 'r:embed')));
      if (im && b[2] > 0 && b[3] > 0) page.drawImage(im, { x: b[0], y: H - b[1] - b[3], width: b[2], height: b[3] });
    }
    const shapes = [...all(s, 'p:sp').map(sp => [sp, first(first(sp, 'p:spPr'), 'a:xfrm'), first(sp, 'p:txBody')]),
      ...all(s, 'p:graphicFrame').map(g => [g, first(g, 'p:xfrm'), first(g, 'a:tbl')])];
    for (const [sp, xf, body] of shapes) {
      if (!body) continue;
      const key = phKey(sp), type = key?.[0];
      let b = box(xf);
      if (!b && key) {
        const twin = all(layout, 'p:sp').find(l => { const lk = phKey(l); return lk && (lk[0] === type || (key[1] && lk[1] === key[1])); });
        b = box(first(first(twin, 'p:spPr'), 'a:xfrm'));
      }
      const isTitle = type === 'title' || type === 'ctrTitle';
      b ||= isTitle ? [W * 0.05, H * 0.04, W * 0.9, H * 0.16] : [W * 0.05, H * 0.22, W * 0.9, H * 0.72];
      const scale = (+attr(first(body, 'a:normAutofit'), 'fontScale') || 100000) / 100000;
      const def = (type === 'ctrTitle' ? 40 : isTitle ? 32 : 18) * scale;
      const bullets = key && !isTitle && ['body', 'obj'].includes(type);
      const pad = 91440 * k, lines = [];
      const paras = body.tagName === 'a:tbl'
        ? all(body, 'a:tr').map(tr => ({ text: kids(tr, 'a:tc').map(tc => all(tc, 'a:t').map(t => t.textContent).join('')).join('   |   ') }))
        : kids(body, 'a:p').map(p => ({ p }));
      for (const { p, text } of paras) {
        const runs = [], align = attr(first(p, 'a:pPr'), 'algn');
        if (text != null) runs.push({ t: text, size: def * 0.6 * fk });
        for (const r of p ? p.children : []) {
          if (r.tagName === 'a:br') { runs.push({ br: true, size: def * fk }); continue; }
          if (r.tagName !== 'a:r' && r.tagName !== 'a:fld') continue;
          const rPr = first(r, 'a:rPr'), c = attr(first(rPr, 'a:srgbClr'), 'val');
          runs.push({ t: first(r, 'a:t')?.textContent || '', size: ((+attr(rPr, 'sz') || 0) / 100 * scale || def) * fk, b: attr(rPr, 'b') === '1' || isTitle, i: attr(rPr, 'i') === '1', color: c });
        }
        const hasText = runs.some(r => r.t?.trim());
        if (bullets && hasText && !first(p, 'a:buNone')) runs.unshift({ t: '•  ', size: runs.find(r => r.size)?.size || def * fk });
        for (const line of breakLines(runs.length ? runs : [{ t: '', size: def * fk }], b[2] - 2 * pad, F)) lines.push({ line, align });
      }
      let y = b[1] + pad;
      const total = lines.reduce((h, l) => h + l.line.size * 1.2, 0), anchor = attr(first(body, 'a:bodyPr'), 'anchor');
      if (anchor === 'ctr') y = b[1] + Math.max(pad, (b[3] - total) / 2);
      else if (anchor === 'b') y = b[1] + Math.max(pad, b[3] - total - pad);
      for (const { line, align } of lines) {
        if (y + line.size > H) break;
        // testo chiaro su pagina bianca (tema scuro non letto) diventerebbe invisibile: lo scurisco
        for (const part of line.parts) if (part.color && !dark && luminance(part.color) > 0.85) part.color = null;
        const x = align === 'ctr' ? b[0] + (b[2] - line.w) / 2 : align === 'r' ? b[0] + b[2] - pad - line.w : b[0] + pad;
        drawLine(page, line, x, H - y - line.size, color, dark ? 'ffffff' : '1f2937');
        y += line.size * 1.2;
      }
    }
  }
  if (!doc.getPageCount()) throw new Error('nessuna slide trovata');
  return save();
}

// Un file da importare come PDF: PDF così com'è, Word e PowerPoint convertiti.
export async function toPdf(file) {
  const name = file.name.toLowerCase();
  if (file.type === 'application/pdf' || name.endsWith('.pdf')) return new Blob([await file.arrayBuffer()], { type: 'application/pdf' });
  if (name.endsWith('.docx') || name.endsWith('.pptx')) return officeToPdf(file);
  if (/\.(doc|ppt|pps)$/.test(name)) throw new Error('formato Office vecchio: salvalo come .docx/.pptx o come PDF');
  throw new Error('formato non supportato (vanno bene PDF, immagini, .docx, .pptx, .goodnotes, .zip)');
}
