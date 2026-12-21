// Piccoli aiuti di interfaccia condivisi tra libreria ed editor.
export const $ = (s, el = document) => el.querySelector(s);
export const esc = s => String(s).replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);

let openMenu = null;
export function closeMenu() { openMenu?.remove(); openMenu = null; }

// entries: [[etichetta, funzione], ...]; l'etichetta può contenere HTML già sicuro.
export function menu(anchor, entries) {
  closeMenu();
  const m = document.createElement('div');
  m.className = 'menu';
  m.setAttribute('role', 'menu');
  entries.forEach(([label, fn]) => {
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

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}
