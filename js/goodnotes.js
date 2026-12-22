// Lettura dei file .goodnotes (formato non pubblico, ricostruito dalla comunità).
// Struttura e numeri dei campi: docs/FORMAT.md di github.com/Taylor-Nilsen/goodnotes-codec (MIT).
// Qui niente DOM e niente archivio: solo byte -> pagine e tratti, così gira nei test con Node.

const utf8 = new TextDecoder();

// ---------- protobuf, LZ4, template ----------

function varint(b, p) {
  let r = 0, m = 1;
  for (;;) {
    if (p >= b.length) throw new Error('dati troncati');
    const c = b[p++];
    r += (c & 127) * m;
    if (c < 128) return [r, p];
    m *= 128;
  }
}

// Messaggio -> Map campo -> [valori]; i sottomessaggi restano byte finché non servono.
export function msg(b) {
  const out = new Map(), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  for (let p = 0; p < b.length;) {
    let tag, v;
    [tag, p] = varint(b, p);
    const n = Math.floor(tag / 8), t = tag % 8;
    if (t === 0) [v, p] = varint(b, p);
    else if (t === 1) { v = dv.getFloat64(p, true); p += 8; }
    else if (t === 5) { v = dv.getFloat32(p, true); p += 4; }
    else if (t === 2) { let l; [l, p] = varint(b, p); if (p + l > b.length) throw new Error('dati troncati'); v = b.subarray(p, p + l); p += l; }
    else throw new Error('campo sconosciuto');
    if (!out.has(n)) out.set(n, []);
    out.get(n).push(v);
  }
  return out;
}

export function* records(b) {
  for (let p = 0; p < b.length;) {
    let l;
    [l, p] = varint(b, p);
    if (p + l > b.length) throw new Error('dati troncati');
    yield b.subarray(p, p + l);
    p += l;
  }
}

const isBytes = v => v instanceof Uint8Array;
const val = (m, n) => m?.get(n)?.[0];
const num = (m, n, d = 0) => { const v = val(m, n); return typeof v === 'number' && Number.isFinite(v) ? v : d; };
const str = (m, n) => { const v = val(m, n); return isBytes(v) ? utf8.decode(v) : ''; };
// Sottomessaggio lungo un percorso di campi: sub(m, 4, 1). undefined se manca.
export function sub(m, ...path) {
  for (const n of path) {
    const v = val(m, n);
    if (!isBytes(v)) return undefined;
    m = msg(v);
  }
  return m;
}

export function lz4(b) {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength), parts = [];
  for (let p = 0; ;) {
    const magic = utf8.decode(b.subarray(p, p + 4));
    if (magic === 'bv4$') break;
    const raw = dv.getUint32(p + 4, true);
    if (magic === 'bv4-') { parts.push(b.subarray(p + 8, p + 8 + raw)); p += 8 + raw; continue; }
    if (magic !== 'bv41') throw new Error('blocco compresso sconosciuto');
    const size = dv.getUint32(p + 8, true), out = new Uint8Array(raw);
    let i = p + 12, o = 0;
    const end = i + size, more = n => { let c; do n += c = b[i++]; while (c === 255); return n; };
    while (i < end) {
      const tk = b[i++];
      let n = tk >> 4;
      if (n === 15) n = more(n);
      out.set(b.subarray(i, i + n), o);
      i += n; o += n;
      if (i >= end) break;
      const off = b[i] | (b[i + 1] << 8);
      i += 2;
      n = (tk & 15) + 4;
      if (n === 19) n = more(n);
      if (!off || off > o || o + n > raw) throw new Error('blocco compresso danneggiato');
      while (n--) { out[o] = out[o - off]; o++; } // byte per byte: sorgente e destinazione si sovrappongono
    }
    parts.push(out);
    p = end;
  }
  const all = new Uint8Array(parts.reduce((n, x) => n + x.length, 0));
  let o = 0;
  for (const x of parts) { all.set(x, o); o += x.length; }
  return all;
}

// "tpl\0", lunghezza, schema, valori. Schema: v u16, u float32, f float64, A(x) elenco, S(..) struttura.
export function template(b) {
  if (utf8.decode(b.subarray(0, 4)) !== 'tpl\0') throw new Error('geometria sconosciuta');
  const z = b.indexOf(0, 8), schema = utf8.decode(b.subarray(8, z)), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let s = 0, p = z + 1;
  const parse = () => {
    const l = [];
    while (s < schema.length && schema[s] !== ')') {
      const c = schema[s++];
      if (c === 'A' || c === 'S') { s++; l.push([c, parse()]); s++; } else l.push(c);
    }
    return l;
  };
  const read = t => {
    if (t === 'v') return dv.getUint16((p += 2) - 2, true);
    if (t === 'u') return dv.getFloat32((p += 4) - 4, true);
    if (t === 'f') return dv.getFloat64((p += 8) - 8, true);
    if (t[0] === 'S') return t[1].map(read);
    if (t[0] !== 'A') throw new Error('geometria sconosciuta');
    const n = dv.getUint32((p += 4) - 4, true), a = [];
    for (let k = 0; k < n; k++) a.push(read(t[1][0]));
    return a;
  };
  return { schema, v: parse().map(read) };
}

// ---------- elementi della pagina ----------
// Coordinate in unità GoodNotes (pagina standard 834 x 1079), y verso il basso. Un elemento è:
//   {k:'ink', hl, c, pts:[[x, y, raggio], ...]}   {k:'text', x, y, w, s, c, v}
//   {k:'img', att, cx, cy, w, h, a}               {k:'fill', c, a, pts:[[x, y], ...]}

const hex = m => '#' + [1, 2, 3].map(i => Math.round(Math.max(0, Math.min(1, num(m, i))) * 255).toString(16).padStart(2, '0')).join('');
const pt = m => [num(m, 1), num(m, 2)];

// Aggiunge a pts la curva quadratica dall'ultimo punto a (x, y, r), con pochi punti dove è quasi dritta.
function curve(pts, cx, cy, x, y, r) {
  const [x0, y0, r0] = pts.at(-1), dev = Math.hypot(x0 - 2 * cx + x, y0 - 2 * cy + y) / 4;
  const n = Math.min(12, Math.max(1, Math.ceil(Math.sqrt(dev / 0.2))));
  for (let k = 1; k <= n; k++) {
    const t = k / n, u = 1 - t;
    pts.push([u * u * x0 + 2 * u * t * cx + t * t * x, u * u * y0 + 2 * u * t * cy + t * t * y, r0 + (r - r0) * t]);
  }
}

// Geometria di un tratto -> sottotracciati [[x, y, raggio], ...].
function paths({ schema, v }) {
  const out = [];
  let mi = 0, qi = 0;
  if (schema.startsWith('vuA(v)A(S(')) { // sfera ed evidenziatore (larghezza fissa) o matita
    const [, width, kinds, moves, quads] = v, pencil = schema.startsWith('vuA(v)A(S(uuuuu))');
    for (const k of kinds) {
      if (k === 0) { const m = moves[mi++]; out.push([[m[0], m[1], width / 2]]); }
      else { const q = quads[qi++]; curve(out.at(-1), ...(pencil ? [q[1], q[2], q[6], q[7]] : q), width / 2); }
    }
    return out;
  }
  if (!/^vu?A\(v\)A\(u\)A\(u\)/.test(schema)) throw new Error('tratto sconosciuto');
  const [kinds, moves, quads] = v.slice(schema.startsWith('vu') ? 2 : 1); // stilografica e pennello: x, y, raggio
  const chisel = []; // punta a scalpello (tipi 4 e 5): in più c'è l'angolo della punta
  for (const k of kinds) {
    if (k === 0 || k === 4) {
      out.push([moves.slice(mi, mi + 3)]);
      if (k === 4) chisel.push([out.length - 1, moves[mi + 3]]);
      mi += k === 4 ? 4 : 3;
    } else if (k === 1 || k === 5) {
      const [cx, cy, , x, y, r] = quads.slice(qi, qi + 6);
      curve(out.at(-1), cx, cy, x, y, r);
      qi += k === 5 ? 9 : 6;
    } else throw new Error('tratto sconosciuto');
  }
  // La punta è un'ellisse larga un decimo dell'altezza: lo spessore dipende dalla direzione del tratto.
  // shortcut: angolo della punta preso all'inizio del tratto; da leggere punto per punto se la calligrafia esce diversa.
  for (const [i, ang] of chisel) {
    const p = out[i];
    out[i] = p.map(([x, y, r], j) => {
      const a = p[Math.max(0, j - 1)], b = p[Math.min(p.length - 1, j + 1)];
      const d = Math.atan2(b[1] - a[1], b[0] - a[0]) - ang;
      return [x, y, a === b ? r : Math.hypot(r * 0.1 * Math.sin(d), r * Math.cos(d))];
    });
  }
  return out;
}

const spin = (cx, cy, a, pts) => pts.map(([x, y]) => [cx + x * Math.cos(a) - y * Math.sin(a), cy + x * Math.sin(a) + y * Math.cos(a)]);
const rectPts = (cx, cy, w, h, a = 0) => spin(cx, cy, a, [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2], [-w / 2, -h / 2]]);
const ovalPts = (cx, cy, rx, ry, a = 0) => spin(cx, cy, a, Array.from({ length: 65 }, (_, i) => [rx * Math.cos(i * Math.PI / 32), ry * Math.sin(i * Math.PI / 32)]));

// Forma riconosciuta (strumento forme): spezzata, rettangolo o ellisse.
function shapePts(s) {
  const r = sub(s, 3), e = sub(s, 4), p = sub(s, 1);
  if (r) return rectPts(...pt(sub(r, 1)), ...pt(sub(r, 2)), num(r, 3));
  if (e) return ovalPts(...pt(sub(e, 1)), ...pt(sub(e, 2)), num(e, 3));
  const pts = (p?.get(1) || []).map(b => pt(msg(b)));
  if (pts.length > 2 && num(sub(s, 5), 2)) pts.push(pts[0]);
  return pts;
}

// I vertici diventano punti fitti: la penna dell'app arrotonderebbe gli angoli di una spezzata rada.
const ink = (c, w, pts, hl = false) => {
  const out = [];
  for (const [x, y] of pts) {
    const l = out.at(-1), n = l ? Math.max(1, Math.ceil(Math.hypot(x - l[0], y - l[1]) / 8)) : 1;
    for (let k = 1; k <= n; k++) out.push(l ? [l[0] + ((x - l[0]) * k) / n, l[1] + ((y - l[1]) * k) / n, w / 2] : [x, y, w / 2]);
  }
  return { k: 'ink', hl, c, pts: out };
};

const cp1252 = new TextDecoder('windows-1252');

// Testo, corpo e colore dalle caselle di testo RTF (le vecchie). Uno stile solo: quello iniziale.
export function rtf(src) {
  const colors = (src.match(/\{\\colortbl([^}]*)\}/)?.[1] || '').split(';').map(c => {
    const g = n => Number(c.match(new RegExp(`\\\\${n}(\\d+)`))?.[1] || 0);
    return '#' + [g('red'), g('green'), g('blue')].map(n => n.toString(16).padStart(2, '0')).join('');
  });
  let v = '', s = 0, c = '', depth = 0, skip = Infinity, drop = 0;
  for (const [t, word, arg, h] of src.matchAll(/\\([a-z]+)(-?\d+)? ?|\\'([0-9a-f]{2})|\\[^a-z]|[{}]|[^\\{}]+/gi)) {
    if (t === '{') { depth++; continue; }
    if (t === '}') { if (--depth < skip) skip = Infinity; continue; }
    if (depth >= skip) continue;
    if (t === '\\*' || /^(fonttbl|colortbl|stylesheet|info|listtext)$/.test(word)) { skip = depth; continue; }
    if (word === 'par' || word === 'line' || t === '\\\n' || t === '\\\r') v += '\n';
    else if (word === 'tab') v += '\t';
    else if (word === 'fs') s ||= arg / 2;
    else if (word === 'cf') c ||= colors[arg] || '';
    else if (word === 'u') { v += String.fromCharCode(arg & 0xffff); drop = 1; } // dopo \uN c'è un carattere di riserva
    else if (h) { if (!drop) v += cp1252.decode(Uint8Array.of(parseInt(h, 16))); drop = 0; }
    else if (/^\\[\\{}]$/.test(t)) v += t[1];
    else if (t === '\\~') v += ' ';
    else if (t[0] !== '\\') { v += t.replace(/[\r\n]/g, '').slice(drop); drop = 0; }
  }
  return { v: v.trimEnd(), s: s || 24, c: c || '#000000' };
}

// Testo delle caselle nuove e dei post-it: pezzi {1 testo, 2 {3 colore, 40 corpo}}.
function richText(holder, x, y, w) {
  const blob = val(sub(holder, 1), 2);
  if (!isBytes(blob)) return [];
  const runs = (msg(lz4(blob)).get(1) || []).map(msg), v = runs.map(r => str(r, 1)).join('').trimEnd();
  if (!v.trim()) return [];
  const a = sub(runs.find(r => str(r, 1).trim()), 2), size = [num(a, 40), num(sub(holder, 5, 1), 40)].find(n => n > 0) || 24;
  return [{ k: 'text', x, y, w, s: size, c: hex(sub(a, 3)), v }];
}

const fill = (m, pts) => (num(m, 4) > 0 ? [{ k: 'fill', c: hex(m), a: num(m, 4), pts }] : []);

// Un record -> elementi. null = tipo che non sappiamo importare.
function element(kind, b) {
  if (kind === 7) {
    const c = hex(sub(b, 4)), hl = num(b, 5) === 1 || num(sub(b, 4), 4) < 0.7, sh = sub(b, 9);
    if (sh?.size) { const p = shapePts(sh); return p.length ? [ink(c, num(sh, 15) || 2, p, hl)] : []; }
    return paths(template(lz4(val(b, 2)))).map(pts => ({ k: 'ink', hl, c, pts }));
  }
  if (kind === 9) return fill(sub(b, 7), shapePts(sub(b, 4))); // riempimento di una forma
  if (kind === 1 || kind === 11) { // immagine, adesivo, formula
    const r = sub(b, 3), att = str(b, 4);
    return r && att ? [{ k: 'img', att, cx: num(sub(r, 1), 1), cy: num(sub(r, 1), 2), w: num(sub(r, 2), 1), h: num(sub(r, 2), 2), a: num(r, 3) }] : null;
  }
  if (kind === 8) { // casella di testo vecchia
    const r = sub(b, 3) || sub(b, 2), t = rtf(str(b, 6)), [x, y] = pt(sub(r, 1));
    return t.v.trim() ? [{ k: 'text', x, y, w: num(sub(r, 2), 1), ...t }] : [];
  }
  if (kind === 20 || kind === 21) { // post-it; forma o casella di testo
    const [x, y] = pt(sub(b, 20, 1)), text = sub(b, kind === 20 ? 31 : 32);
    let [w, h] = pt(sub(b, 21, 2));
    if (!w) [w, h] = pt(sub(text, 2)).map(n => n + 20); // casella che si adatta al testo
    const poly = sub(b, 22, 3, 1)?.get(1)?.map(v => pt(sub(msg(v), 1))).map(([px, py]) => [x + px * w, y + py * h]);
    const edge = poly?.length ? [...poly, poly[0]] : sub(b, 22, 2) ? ovalPts(x + w / 2, y + h / 2, w / 2, h / 2) : rectPts(x + w / 2, y + h / 2, w, h);
    const line = kind === 21 ? sub(b, 31) : undefined, lc = sub(line, 3, 1);
    return [
      ...fill(kind === 20 ? sub(b, 30) : sub(b, 30, 1, 1), edge),
      ...(lc && num(line, 1) > 0 && num(lc, 4) > 0 ? [ink(hex(lc), num(line, 1), edge)] : []),
      ...richText(text, x + 10, y + 5, Math.max(20, w - 20)),
    ];
  }
  if (kind === 22) { // linea, curva o connettore a gomito
    const g = sub(b, 20), e = sub(b, 21), A = pt(sub(g || e, 1, 1)), B = pt(sub(g || e, 3, 1)), mid = g && (sub(g, 2, 1) || sub(g, 2));
    const w = num(sub(b, 32), 1) || 2, c = hex(sub(b, 32, 3, 1));
    let p = [[...A, 0]];
    if (e) p.push([B[0], A[1], 0], [...B, 0]);
    else if (mid) curve(p, 2 * num(mid, 1) - (A[0] + B[0]) / 2, 2 * num(mid, 2) - (A[1] + B[1]) / 2, ...B, 0);
    else p.push([...B, 0]);
    const head = (tip, from) => [0.45, -0.45].map(d => {
      const a = Math.atan2(tip[1] - from[1], tip[0] - from[0]) + d, l = 10 + 2 * w;
      return ink(c, w, [tip, [tip[0] - l * Math.cos(a), tip[1] - l * Math.sin(a)]]);
    });
    return [ink(c, w, p), ...(num(b, 30) ? head(p[0], p[1]) : []), ...(num(b, 31) ? head(p.at(-1), p.at(-2)) : [])];
  }
  return null;
}

// ---------- documento ----------

const nextId = id => { // la scrittura della pagina X sta in notes/<X + 1>
  const h = (BigInt('0x' + id.replace(/-/g, '')) + 1n).toString(16).toUpperCase().padStart(32, '0');
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
};
const UUID = /^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$/i;

function pageElements(bytes) {
  const dead = new Set(), found = [];
  let skipped = 0;
  for (const r of records(bytes)) {
    const m = msg(r), id = val(m, 1);
    if (m.has(8) && m.has(9) && isBytes(id) && id.length === 36) { if (num(m, 3) === 1) dead.add(str(m, 1)); continue; }
    const kind = m.keys().next().value, body = sub(m, kind);
    if (body) found.push([kind, body]);
  }
  const els = [];
  for (const [kind, body] of found) {
    if (dead.has(str(body, 1))) continue; // cancellato, ma ancora nel file
    let e = null;
    try { e = element(kind, body); } catch { /* elemento illeggibile: conta come saltato */ }
    if (e) els.push(...e); else skipped++;
  }
  return { els, skipped };
}

// z: Map nome -> lettore (unzip). Restituisce le pagine in ordine, con sfondo {att, n} e misure in unità GoodNotes.
export async function readGoodnotes(z) {
  if (!z.has('index.notes.pb')) throw new Error('non è un quaderno GoodNotes');
  const read = async n => (z.has(n) ? z.get(n)() : new Uint8Array());
  const layers = new Map(), pages = new Map(), gone = new Set();
  for (const r of records(await read('index.events.pb'))) {
    const ev = msg(r), n = [...ev.keys()].find(k => k !== 1), b = [2, 3, 4, 54, 55, 56].includes(n) ? sub(ev, n) : null;
    if (!b) continue;
    const id = str(b, 2), pg = pages.get(id), value = str(sub(b, 3), 1);
    if (n === 2 && b.has(8)) layers.set(id, { att: str(b, 4), n: Math.max(1, num(b, 5, 1)), w: num(sub(b, 8), 1), h: num(sub(b, 8), 2) });
    else if (n === 54) pages.set(id, { layer: value, key: str(sub(b, 4), 1) });
    else if (n === 56 && num(sub(b, 3), 1) === 1) gone.add(id);
    else if (n === 3 && pg && layers.has(value)) pg.layer = value; // cambio di carta
    else if ((n === 4 || n === 55) && pg && value && !UUID.test(value)) pg.key = value; // pagina spostata (dedotto: mai visto in un file di prova)
  }
  const order = [...pages].filter(([id]) => UUID.test(id)).map(([id, p]) => ({ note: nextId(id), id, ...p }))
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const known = new Set(order.map(p => p.note));
  for (const r of records(await read('index.notes.pb'))) {
    const note = str(msg(r), 1);
    if (note && !known.has(note)) order.push({ note }); // pagina senza evento: in fondo
  }
  const out = [];
  let skipped = 0;
  for (const p of order) {
    if (gone.has(p.id)) continue;
    const { els, skipped: s } = pageElements(await read('notes/' + p.note)), l = layers.get(p.layer);
    skipped += s;
    out.push({ w: l?.w || 834.24, h: l?.h || 1078.825, bg: l?.att ? { att: l.att, n: l.n } : null, els });
  }
  if (!out.length) throw new Error('nessuna pagina leggibile');
  return { pages: out, skipped };
}

const r1 = n => Math.round(n * 10) / 10;

// Elemento -> elemento di GrafiteNote, scalato alla pagina. Solo tratti e testo: immagini e riempimenti servono al canvas.
export function toItem(e, sx, sy, i) {
  if (e.k === 'text') return { i, t: 'text', x: r1(e.x * sx), y: r1(e.y * sy), w: r1(e.w * sx * 1.15), s: r1(e.s * sx), c: e.c, v: e.v }; // 15% in più: i caratteri dell'app sono un po' più larghi
  const k = Math.sqrt(sx * sy), rs = e.pts.map(p => p[2]), avg = rs.reduce((a, b) => a + b, 0) / rs.length;
  // La penna disegna un raggio w * (0,2 + 0,6 * pressione): si sceglie w e si ricava la pressione di ogni punto.
  const w = Math.max(2 * avg, rs.reduce((a, b) => Math.max(a, b), 0) / 0.8) || 1, p = [];
  e.pts.forEach(([x, y, r], j) => {
    x *= sx; y *= sy;
    const n = p.length;
    if (n && j < e.pts.length - 1 && Math.hypot(x - p[n - 3], y - p[n - 2]) < 0.6) return;
    p.push(r1(x), r1(y), Math.round(Math.max(0, Math.min(1, (r / w - 0.2) / 0.6)) * 100) / 100);
  });
  return { i, t: e.hl ? 'hl' : 'pen', c: e.c, w: Math.max(0.3, Math.round(w * k * 100) / 100), p, raw: 1 };
}
