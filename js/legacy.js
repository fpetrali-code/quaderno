// Ponte temporaneo: scarica dal vecchio cloud (Supabase) i PDF, gli audio e gli allegati che su questo dispositivo
// non sono mai stati aperti, usando l'accesso già salvato. Solo lettura.
// shortcut: da eliminare, con l'indirizzo nella CSP di index.html, quando ogni dispositivo ha caricato tutto su OneDrive.
const URL_ = 'https://astcyhfgkmvpgmiikxsw.supabase.co', KEY = 'sb_publishable_9tU68V9RU1Zn9i023oj4sg_y06Q8XjM', SESSION = 'sb-astcyhfgkmvpgmiikxsw-auth-token';

let refreshing = null;
async function session() {
  const s = JSON.parse(localStorage.getItem(SESSION) || 'null');
  if (!s?.refresh_token || s.expires_at * 1000 > Date.now() + 60000) return s;
  return (refreshing ??= (async () => {
    const r = await fetch(`${URL_}/auth/v1/token?grant_type=refresh_token`, {
      method: 'POST', headers: { apikey: KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: s.refresh_token }),
    });
    if (!r.ok) return null;
    const next = { ...s, ...await r.json() };
    localStorage.setItem(SESSION, JSON.stringify(next));
    return next;
  })().finally(() => { refreshing = null; }));
}

// key: '' = PDF di origine, altrimenti id del file. null se non c'è o se l'accesso non vale più.
export async function fetchOld(n, key) {
  const s = await session();
  if (!s?.access_token) return null;
  const base = `${n.owner || s.user.id}/${n.id}`;
  const r = await fetch(`${URL_}/storage/v1/object/authenticated/pdf/${key ? `${base}/${key}` : `${base}.pdf`}`, { headers: { apikey: KEY, Authorization: 'Bearer ' + s.access_token } });
  return r.ok ? r.blob() : null;
}
