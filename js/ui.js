import { A4, PAPERS, PAPER_TONES, PAPER_COLOR, HOLE_COLOR, paperMarks, holeMarks } from './ink.js';
// Piccoli aiuti di interfaccia condivisi tra libreria ed editor.
export const $ = (s, el = document) => el.querySelector(s);
export const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; }

// entries: [[etichetta, funzione], ...]; l'etichetta può contenere HTML già sicuro.
// Una voce senza funzione è un titolo; cls = aspetto del menu.
export function menu(anchor, entries, cls = '') {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu ' + cls;
  m.setAttribute('role', 'menu');
  entries.forEach(([label, fn]) => {
    if (!fn) return m.append(Object.assign(document.createElement('h3'), { textContent: label }));
    const b = document.createElement('button');
    b.setAttribute('role', 'menuitem');
    b.innerHTML = label;
    b.onclick = () => { closeMenu(); fn(); };
    m.append(b);
  });
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const left = Math.min(r.left, innerWidth - m.offsetWidth - 8);
  const top = r.bottom + m.offsetHeight + 8 > innerHeight ? r.top - m.offsetHeight - 4 : r.bottom + 4;
  Object.assign(m.style, { left: Math.max(8, left) + 'px', top: Math.max(8, top) + 'px' });
  openMenu = m;
  m.querySelector('button')?.focus();
}
document.addEventListener('pointerdown', e => { if (openMenu && !openMenu.contains(e.target)) closeMenu(); }, true);
document.addEventListener('keydown', e => { if (e.key === 'Escape') closeMenu(); });

let toastTimer;
export function toast(msg, ms = 2500) {
  const t = $('#toast');
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), ms);
}

export const safeName = s => (s || 'quaderno').replace(/[\\/:*?"<>|]+/g, '-').trim();

// Su iPad apre il foglio di condivisione (AirDrop, File, Mail...). La condivisione vuole un tocco
// "fresco", e preparare il file richiede tempo: per questo passa da un pulsante nel dialogo.
export function deliverFile(blob, name) {
  if (location.protocol === 'capacitor:') return nativeShare(blob, name);
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (navigator.maxTouchPoints > 0 && navigator.canShare?.({ files: [file] })) {
    const dlg = $('#dlg-share');
    $('#share-name').textContent = name;
    $('#share-go').onclick = async () => {
      dlg.close();
      try { await navigator.share({ files: [file] }); } catch (e) { if (e.name !== 'AbortError') download(blob, name); }
    };
    $('#share-dl').onclick = () => { dlg.close(); download(blob, name); };
    dlg.showModal();
  } else download(blob, name);
}

// Nell'app iOS il browser non scarica né condivide file: li passa al foglio di condivisione nativo.
export const isNative = location.protocol === 'capacitor:';
export const base64Of = blob => new Promise((ok, ko) => { const r = new FileReader(); r.onload = () => ok(r.result.split(',')[1]); r.onerror = ko; r.readAsDataURL(blob); });

async function nativeShare(blob, name) {
  const data = await base64Of(blob);
  try { await window.Capacitor.nativePromise('Quaderno', 'share', { name, data }); }
  catch (e) { toast('Condivisione non riuscita: ' + (e.message || e)); }
}

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

// Anteprima di un modello di carta, dagli stessi segni usati in pagina e nel PDF.
export function paperSvg(kind, pc, holes, [w, h] = A4) {
  const { L, D, C } = paperMarks(kind, w, h);
  const d = L.map(([a, b, c, e]) => `M${a} ${b}L${c} ${e}`).join('') +
    C.map(([x, y, r]) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`).join('');
  return `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true"><rect width="${w}" height="${h}" fill="${esc(pc || '#fff')}"/>` +
    `<path d="${d}" stroke="${PAPER_COLOR}" stroke-width="5" fill="none"/><g fill="${PAPER_COLOR}">${D.map(([x, y]) => `<circle cx="${x}" cy="${y}" r="4"/>`).join('')}</g>` +
    (holes ? holeMarks(h).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="9" fill="${HOLE_COLOR}" stroke="${PAPER_COLOR}" stroke-width="3"/>`).join('') : '') + '</svg>';
}

// Scelta di modello, colore e fori dentro un <form>: i campi paper, pc, holes si leggono con FormData.
export function paperPicker(el, sel = {}) {
  const v = { paper: 'lines', pc: '', holes: false, size: A4, ...sel };
  el.innerHTML = `<div class="paper-grid">${Object.entries(PAPERS).map(([k, label]) =>
    `<label class="paper-opt"><input type="radio" name="paper" value="${k}"${k === v.paper ? ' checked' : ''}><span class="paper-prev" data-k="${k}"></span>${label}</label>`).join('')}</div>
    <div class="paper-row"><span>Colore</span>${Object.entries(PAPER_TONES).map(([c, label]) =>
    `<label class="tone" title="${label}"><input type="radio" name="pc" value="${c}" aria-label="Carta ${label.toLowerCase()}"${c === v.pc ? ' checked' : ''}><span style="background:${c || '#fff'}"></span></label>`).join('')}
    <label class="holes"><input type="checkbox" name="holes"${v.holes ? ' checked' : ''}> Fori ad anelli</label></div>`;
  const draw = () => el.querySelectorAll('.paper-prev').forEach(s => (s.innerHTML = paperSvg(s.dataset.k, v.pc, v.holes, v.size)));
  el.onchange = e => {
    if (e.target.name === 'pc') v.pc = e.target.value;
    else if (e.target.name === 'holes') v.holes = e.target.checked;
    else return;
    draw();
  };
  draw();
}
