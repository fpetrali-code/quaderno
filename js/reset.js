// Pagina del link "password dimenticata". Il link serve solo a cambiare la password dell'account scritto
// nella pagina: non fa entrare nell'app, altrimenti chi lo manda potrebbe portarti nel suo account.
import { CONFIG } from '../config.js';

const $ = s => document.querySelector(s);
const say = t => { $('#msg').textContent = t; };
const link = new URLSearchParams(location.hash.slice(1));
history.replaceState(null, '', location.pathname); // il link non resta nella cronologia

const { auth } = globalThis.supabase.createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});

const { data, error } = link.get('type') === 'recovery'
  ? await auth.setSession({ access_token: link.get('access_token') || '', refresh_token: link.get('refresh_token') || '' }).catch(error => ({ error }))
  : { error: true };

if (error || !data?.user) {
  say(navigator.onLine
    ? 'Questo link è scaduto o è già stato usato. Apri GrafiteNote, tocca "Password dimenticata?" e usa l\'ultima email ricevuta.'
    : 'Sei offline: torna in rete e apri di nuovo il link dall\'email.');
} else {
  say(`Scegli la nuova password per ${data.user.email}.`);
  const form = $('#form');
  form.email.value = data.user.email;
  form.hidden = false;
  form.onsubmit = async e => {
    e.preventDefault();
    if (form.pw.value !== form.pw2.value) return say('Le due password sono diverse: riscrivile.');
    const save = form.querySelector('button');
    save.disabled = true;
    const { error } = await auth.updateUser({ password: form.pw.value }).catch(error => ({ error }));
    save.disabled = false;
    if (error) {
      return say({
        same_password: 'È uguale alla password di prima: scegline un\'altra.',
        weak_password: 'Password troppo debole: usane una più lunga.',
      }[error.code] || 'Password non salvata: ' + error.message);
    }
    form.hidden = true;
    say('Password cambiata. Ora accedi con quella nuova su ogni dispositivo: le note che hai già lì restano al loro posto.');
    auth.signOut({ scope: 'local' }).catch(() => {});
  };
}
