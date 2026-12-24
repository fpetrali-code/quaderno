// Finestra per scrivere i dati di una tabella o di un grafico.
import { GRID_KINDS, MAX_ROWS, MAX_COLS, num } from './grid.js';
import { $, esc } from './ui.js';

const dlg = $('#dlg-grid'), form = dlg.querySelector('form'), cellsEl = $('#grid-cells');
let r = [], done = null;

const kind = () => form.elements.k.value;
const read = () => { cellsEl.querySelectorAll('input').forEach(i => { r[+i.dataset.r][+i.dataset.c] = i.value; }); };

function hint(i, j) { // suggerimenti in grigio, solo per i grafici
  if (kind() === 'table') return '';
  if (!i) return j ? (kind() === 'pie' ? 'Valore' : `Serie ${j}`) : '';
  return j ? '0' : `Voce ${i}`;
}

function render() {
  cellsEl.style.gridTemplateColumns = `repeat(${r[0].length}, minmax(92px, 1fr))`;
  cellsEl.innerHTML = r.map((row, i) => row.map((v, j) =>
    `<input data-r="${i}" data-c="${j}" value="${esc(v)}" placeholder="${hint(i, j)}" maxlength="500" aria-label="Riga ${i + 1}, colonna ${j + 1}"${kind() !== 'table' && i && j ? ' inputmode="decimal"' : ''}>`).join('')).join('');
  $('#grid-hd').hidden = kind() !== 'table';
  $('#grid-title').hidden = kind() === 'table';
  $('#grid-help').textContent = { table: '', bar: 'Prima riga: nomi delle serie. Prima colonna: le voci.', line: 'Prima riga: nomi delle serie. Prima colonna: le voci, per esempio i mesi.', pie: 'Conta solo la prima colonna di valori.' }[kind()];
  $('#grid-error').textContent = '';
  const n = { '+r': r.length < MAX_ROWS, '-r': r.length > (kind() === 'table' ? 1 : 2), '+c': r[0].length < MAX_COLS, '-c': r[0].length > (kind() === 'table' ? 1 : 2) };
  form.querySelectorAll('[data-g]').forEach(b => { b.disabled = !n[b.dataset.g]; });
}

form.addEventListener('click', e => {
  const g = e.target.dataset.g;
  if (!g) return;
  read();
  if (g === '+r') r.push(r[0].map(() => ''));
  if (g === '-r') r.pop();
  if (g === '+c') r.forEach(row => row.push(''));
  if (g === '-c') r.forEach(row => row.pop());
  render();
});
form.addEventListener('change', e => { if (e.target.name === 'k') { read(); render(); } });
form.addEventListener('keydown', e => { // Invio passa alla riga sotto, senza chiudere la finestra
  if (e.key !== 'Enter' || e.target.tagName !== 'INPUT') return;
  e.preventDefault();
  cellsEl.querySelector(`[data-r="${+e.target.dataset.r + 1}"][data-c="${e.target.dataset.c}"]`)?.focus();
});

$('#grid-ok').onclick = () => {
  read();
  const fail = (text, input) => { $('#grid-error').textContent = text; input?.focus(); };
  if (kind() === 'table') { if (!r.flat().some(v => v.trim())) return fail('Scrivi almeno una cella.'); }
  else {
    const cols = kind() === 'pie' ? 2 : r[0].length;
    const bad = [...cellsEl.querySelectorAll('input')].find(i => +i.dataset.r && +i.dataset.c && +i.dataset.c < cols && i.value.trim() && num(i.value) === null);
    if (bad) return fail(`"${bad.value}" non è un numero.`, bad);
    if (!r.slice(1).some(row => row.slice(1, cols).some(v => (kind() === 'pie' ? num(v) > 0 : num(v) !== null)))) return fail(kind() === 'pie' ? 'Scrivi almeno un valore maggiore di zero.' : 'Scrivi almeno un numero.');
  }
  done({ k: kind(), r, hd: form.elements.hd.checked, title: kind() === 'table' ? '' : form.elements.title.value.trim() });
  dlg.close();
};
$('#grid-cancel').onclick = () => dlg.close();

// it = elemento da modificare, oppure { k } per uno nuovo; fn riceve { k, r, hd, title }.
export function openGrid(it, fn) {
  done = fn;
  r = it.r ? it.r.map(row => [...row]) : Array.from({ length: 4 }, () => Array(it.k === 'table' ? 3 : 2).fill(''));
  form.elements.k.value = it.k;
  form.elements.hd.checked = it.hd ?? true;
  form.elements.title.value = it.title || '';
  $('#grid-ok').textContent = it.r ? 'Salva' : 'Inserisci';
  render();
  dlg.showModal();
}
form.querySelector('.seg').innerHTML = Object.entries(GRID_KINDS).map(([k, name]) => `<label><input type="radio" name="k" value="${k}">${name}</label>`).join('');
