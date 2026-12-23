// Formato .grafitenote: uno zip con quaderno.json e i file (PDF di origine, audio, allegati).
// È una copia completa: si riapre e si modifica, a differenza del PDF.
import { unzip } from './importers.js';

const CRC = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n >>> 0; });
const crc32 = b => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };

// files: [[nome, Blob], ...]. Senza compressione: PDF, audio e foto lo sono già.
export async function zip(files) {
  const enc = new TextEncoder(), parts = [], central = [];
  let off = 0;
  for (const [name, blob] of files) {
    const n = enc.encode(name), crc = crc32(new Uint8Array(await blob.arrayBuffer()));
    const h = new DataView(new ArrayBuffer(30)), c = new DataView(new ArrayBuffer(46));
    h.setUint32(0, 0x04034b50, true); c.setUint32(0, 0x02014b50, true);
    for (const [v, at] of [[h, 4], [c, 6]]) { // campi in comune, spostati di due byte
      v.setUint16(at, 20, true); v.setUint16(at + 2, 0x800, true); // versione 2.0, nomi in UTF-8
      v.setUint16(at + 8, 0x21, true); // data fissa: 1 gennaio 1980
      v.setUint32(at + 10, crc, true); v.setUint32(at + 14, blob.size, true); v.setUint32(at + 18, blob.size, true); v.setUint16(at + 22, n.length, true);
    }
    c.setUint16(4, 20, true); c.setUint32(42, off, true);
    parts.push(h, n, blob);
    central.push(c, n);
    off += 30 + n.length + blob.size;
  }
  const size = central.reduce((a, b) => a + b.byteLength, 0), e = new DataView(new ArrayBuffer(22));
  if (off + size > 0xffffffff) throw new Error('quaderno oltre 4 GB');
  e.setUint32(0, 0x06054b50, true); e.setUint16(8, files.length, true); e.setUint16(10, files.length, true);
  e.setUint32(12, size, true); e.setUint32(16, off, true);
  return new Blob([...parts, ...central, e], { type: 'application/zip' });
}

const strip = ({ dirty, rev, updated_at, owner, pdfPending, txt, ...r }) => r; // txt si ricava dai tratti

// Testo che descrive il quaderno: serve all'archivio e per capire se è cambiato.
export const describe = (n, pages) => JSON.stringify({ v: 1, notebook: strip(n), pages: pages.map(strip) });

// getBlob(chiave): '' = PDF di origine, altrimenti id del file. Se un file manca ci si ferma:
// una copia incompleta potrebbe sostituirne una completa.
export async function packNotebook(n, pages, getBlob) {
  const files = [['quaderno.json', new Blob([describe(n, pages)])]];
  for (const [key, name] of [...(n.pdf ? [['', 'PDF di origine']] : []), ...(n.files || []).map(f => [f.id, f.name])]) {
    const b = await getBlob(key);
    if (!b) throw new Error(`"${name}" non è su questo dispositivo`);
    files.push(['file/' + (key || 'pdf'), b]);
  }
  return zip(files);
}

// Il file può arrivare da chiunque: identificativi nuovi e solo campi con il tipo atteso.
export async function unpackNotebook(blob, uid) {
  const z = await unzip(blob), read = z.get('quaderno.json');
  if (!read) throw new Error('non è una copia di GrafiteNote');
  const { v, notebook: n, pages: src } = JSON.parse(new TextDecoder().decode(await read()));
  if (v !== 1) throw new Error('copia creata con una versione più recente: aggiorna GrafiteNote');
  if (!n || !Array.isArray(src) || !src.length) throw new Error('copia danneggiata');
  const id = uid(), blobs = new Map(), ids = new Map(), sync = { deleted: false, dirty: true, rev: 1 };
  const load = async (key, type) => { const f = z.get('file/' + key); if (!f) throw new Error('copia danneggiata: manca un file'); return new Blob([await f()], { type }); };
  if (n.pdf) blobs.set(id, await load('pdf', 'application/pdf'));
  const files = [];
  for (const f of n.files || []) {
    const fid = uid(), kind = ['pdf', 'audio'].includes(f.kind) ? f.kind : 'file';
    const b = await load(f.id, kind === 'pdf' ? 'application/pdf' : String(f.mime || ''));
    ids.set(f.id, fid);
    blobs.set(fid, b);
    files.push({ ...f, id: fid, kind, name: String(f.name || 'file'), size: b.size, ...(f.dur && { dur: Number(f.dur) || 0 }) });
  }
  const pages = src.map(p => ({
    ...p, id: uid(), nb: id, ...sync, w: Number(p.w) || 595, h: Number(p.h) || 842, ...(p.pf && { pf: ids.get(p.pf) }),
    pc: /^#[0-9a-f]{6}$/i.test(p.pc) ? p.pc : '',
    items: (Array.isArray(p.items) ? p.items : []).filter(it => it.t !== 'img' || String(it.src).startsWith('data:image/')),
  }));
  const notebook = {
    id, title: String(n.title || 'Quaderno'), folder: String(n.folder || ''), paper: n.paper, pdf: !!n.pdf, ...(n.pdf && { pdfPending: true }),
    files, pages: pages.map(p => p.id), created: new Date().toISOString(), ...sync,
  };
  return { notebook, pages, blobs };
}
