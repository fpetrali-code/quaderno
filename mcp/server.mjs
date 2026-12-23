// Connettore GrafiteNote per Claude (MCP, stdio): elenca, legge, cerca e crea quaderni con il tuo account.
// stdout porta solo i messaggi MCP: qualsiasi log delle librerie va su stderr.
console.log = console.info = console.warn = console.error;

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Resvg } from '@resvg/resvg-js';
import { z } from 'zod';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sb, me } from './client.mjs';
import { pageSvg, typedText, hasDrawing, textPages, pickPages } from './pages.mjs';
import { uid, PAPERS } from '../js/ink.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
let pdfjs;
async function pdfText(path, pageIdx) {
  if (!pdfjs) {
    pdfjs = await import(pathToFileURL(ROOT + 'vendor/pdf.min.mjs').href);
    pdfjs.GlobalWorkerOptions.workerSrc = pathToFileURL(ROOT + 'vendor/pdf.worker.min.mjs').href;
  }
  const { data, error } = await sb.storage.from('pdf').download(path);
  if (error) throw error;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await data.arrayBuffer()), verbosity: 0, standardFontDataUrl: ROOT + 'vendor/standard_fonts/' }).promise;
  const tc = await (await doc.getPage(pageIdx + 1)).getTextContent();
  return tc.items.map(i => i.str + (i.hasEOL ? '\n' : ' ')).join('').trim();
}

const NB_COLS = 'id,user_id,title,folder,paper,pdf,pages,created,deleted,updated_at,files';
const ok = text => ({ content: [{ type: 'text', text }] });
const fail = e => ({ content: [{ type: 'text', text: 'Errore: ' + (e?.message || e) }], isError: true });
const tool = fn => async args => { try { await me(); return await fn(args); } catch (e) { return fail(e); } };
const day = s => new Date(s).toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });

async function notebook(id) {
  const { data, error } = await sb.from('notebooks').select(NB_COLS).eq('id', id).maybeSingle();
  if (error) throw error;
  if (!data || data.deleted) throw new Error('Quaderno non trovato: usa elenca_quaderni per avere gli id.');
  return data;
}

const server = new McpServer({ name: 'quaderno', version: '1.0.0' });

server.registerTool('elenca_quaderni', {
  title: 'Elenca quaderni',
  description: 'Elenca i quaderni di GrafiteNote (i propri e quelli condivisi), con id, cartella, numero di pagine e ultima modifica. Filtri facoltativi per cartella e per data di modifica.',
  inputSchema: {
    cartella: z.string().optional().describe('Solo i quaderni di questa cartella'),
    modificati_dal: z.string().optional().describe('Data o data e ora ISO, es. 2026-12-21: solo i quaderni con pagine modificate da allora'),
  },
  annotations: { readOnlyHint: true },
}, tool(async ({ cartella, modificati_dal }) => {
  let q = sb.from('notebooks').select(NB_COLS).eq('deleted', false).order('updated_at', { ascending: false });
  if (cartella) q = q.eq('folder', cartella);
  const { data, error } = await q;
  if (error) throw error;
  let list = data;
  if (modificati_dal) {
    const since = new Date(modificati_dal);
    if (isNaN(since)) throw new Error('Data non valida: usa il formato 2026-12-21');
    const { data: pg, error: e2 } = await sb.from('pages').select('nb').gte('updated_at', since.toISOString());
    if (e2) throw e2;
    const touched = new Set(pg.map(p => p.nb));
    list = list.filter(n => touched.has(n.id) || new Date(n.updated_at) >= since);
  }
  const u = await me();
  if (!list.length) return ok('Nessun quaderno trovato.');
  return ok(list.map(n => `- ${n.title} (id ${n.id})${n.folder ? ` · cartella ${n.folder}` : ''} · ${n.pages.length} pagine` +
    `${n.pdf ? ' · da PDF' : ''}${n.user_id !== u.id ? ' · condiviso con te' : ''} · modificato ${day(n.updated_at)}`).join('\n'));
}));

server.registerTool('leggi_quaderno', {
  title: 'Leggi quaderno',
  description: 'Legge le pagine di un quaderno. Per ogni pagina restituisce il testo digitato, il testo del PDF importato (se c\'è) e un\'immagine della pagina con la scrittura a mano e i disegni: leggi la scrittura dall\'immagine. Al massimo 10 pagine per chiamata.',
  inputSchema: {
    id: z.string().describe('Id del quaderno, da elenca_quaderni'),
    pagine: z.string().optional().describe('Pagine da leggere, es. "3", "2-5", "1,4". Vuoto: le prime 10'),
  },
  annotations: { readOnlyHint: true },
}, tool(async ({ id, pagine }) => {
  const n = await notebook(id), idx = pickPages(pagine, n.pages.length);
  const ids = idx.map(i => n.pages[i]);
  const { data, error } = await sb.from('pages').select('*').in('id', ids);
  if (error) throw error;
  const byId = new Map(data.map(p => [p.id, p]));
  const content = [{ type: 'text', text: `Quaderno "${n.title}", ${n.pages.length} pagine. Mostro: ${idx.map(i => i + 1).join(', ')}.` }];
  for (const i of idx) {
    const p = byId.get(n.pages[i]);
    if (!p) continue;
    const parts = [`Pagina ${i + 1} · modello ${p.bg === 'pdf' ? 'PDF' : PAPERS[p.bg] || p.bg}`];
    const typed = typedText(p);
    if (typed.length) parts.push('Testo digitato:\n' + typed.join('\n---\n'));
    if (p.bg === 'pdf') {
      const path = p.pf ? `${n.user_id}/${n.id}/${p.pf}` : `${n.user_id}/${n.id}.pdf`;
      parts.push('Testo del PDF:\n' + (await pdfText(path, p.pp).catch(e => `(non leggibile: ${e.message})`) || '(nessun testo, forse è una scansione)'));
    }
    if (!hasDrawing(p)) parts.push('Nessuna scrittura a mano o immagine.');
    content.push({ type: 'text', text: parts.join('\n\n') });
    if (hasDrawing(p)) {
      const png = new Resvg(pageSvg(p), { fitTo: { mode: 'width', value: Math.round(p.w * 1.6) }, font: { loadSystemFonts: true } }).render().asPng();
      content.push({ type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' });
    }
  }
  return { content };
}));

server.registerTool('cerca', {
  title: 'Cerca nei quaderni',
  description: 'Cerca una parola nei titoli, nelle cartelle e nel testo dei quaderni, digitato o scritto a mano. La scrittura a mano viene letta dall\'app iPad, quindi può mancare o avere errori: in dubbio leggi le pagine con leggi_quaderno.',
  inputSchema: { testo: z.string().min(2).describe('Parola o frase da cercare') },
  annotations: { readOnlyHint: true },
}, tool(async ({ testo }) => {
  const t = testo.toLowerCase();
  const [{ data: nbs, error }, { data: pgs, error: e2 }] = await Promise.all([
    sb.from('notebooks').select('id,title,folder,pages').eq('deleted', false),
    sb.from('pages').select('id,nb,items,txt').eq('deleted', false),
  ]);
  if (error || e2) throw error || e2;
  const hits = [];
  for (const n of nbs) {
    if ((n.title + ' ' + n.folder).toLowerCase().includes(t)) hits.push(`- "${n.title}" (id ${n.id}): nel titolo o nella cartella`);
  }
  const nbById = new Map(nbs.map(n => [n.id, n]));
  for (const p of pgs) {
    const n = nbById.get(p.nb);
    if (!n) continue;
    for (const v of [...typedText(p), p.txt || '']) {
      const k = v.toLowerCase().indexOf(t);
      if (k >= 0) hits.push(`- "${n.title}" pagina ${n.pages.indexOf(p.id) + 1} (id ${n.id}): …${v.slice(Math.max(0, k - 60), k + t.length + 60).replace(/\s+/g, ' ')}…`);
    }
  }
  return ok(hits.length ? hits.slice(0, 50).join('\n') : `Nessun risultato per "${testo}".`);
}));

const papers = Object.keys(PAPERS);
server.registerTool('crea_quaderno', {
  title: 'Crea quaderno',
  description: 'Crea un nuovo quaderno con un testo (riassunto, appunti, elenco): il testo va su una o più pagine come casella di testo modificabile. Compare nell\'app alla prossima sincronizzazione.',
  inputSchema: {
    titolo: z.string().min(1).max(120),
    testo: z.string().max(60000).describe('Testo semplice; gli a capo vengono mantenuti'),
    cartella: z.string().max(80).optional(),
    modello: z.enum(papers).optional().describe('Modello delle pagine aggiunte dopo, nell\'app. Predefinito: righe'),
  },
}, tool(async ({ titolo, testo, cartella = '', modello = 'lines' }) => {
  const id = uid(), pages = textPages(testo, id);
  const { error } = await sb.from('notebooks').insert({ id, title: titolo, folder: cartella, paper: modello, pdf: false, pages: pages.map(p => p.id), created: new Date().toISOString(), deleted: false, files: [] });
  if (error) throw error;
  const { error: e2 } = await sb.from('pages').insert(pages);
  if (e2) throw e2;
  return ok(`Creato "${titolo}" (id ${id}) con ${pages.length} pagine${cartella ? ` nella cartella ${cartella}` : ''}.`);
}));

server.registerTool('aggiungi_testo', {
  title: 'Aggiungi testo a un quaderno',
  description: 'Aggiunge in fondo a un quaderno esistente una o più pagine con un testo. Non modifica le pagine già presenti.',
  inputSchema: { id: z.string(), testo: z.string().min(1).max(60000) },
}, tool(async ({ id, testo }) => {
  const n = await notebook(id), pages = textPages(testo, id);
  const { error } = await sb.from('pages').insert(pages);
  if (error) throw error;
  const { error: e2 } = await sb.from('notebooks').update({ pages: [...n.pages, ...pages.map(p => p.id)] }).eq('id', id);
  if (e2) throw e2;
  return ok(`Aggiunte ${pages.length} pagine in fondo a "${n.title}".`);
}));

await server.connect(new StdioServerTransport());
