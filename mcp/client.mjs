// Client Supabase del connettore: stesso progetto dell'app, sessione salvata in ~/.quaderno/sessione.json.
import { createClient } from '@supabase/supabase-js';
import { readFileSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CONFIG } from '../config.js';

const DIR = join(homedir(), '.quaderno'), FILE = join(DIR, 'sessione.json');
const load = () => { try { return JSON.parse(readFileSync(FILE, 'utf8')); } catch { return {}; } };

// Solo il token di sessione (mai la password), leggibile dal tuo utente Windows.
const storage = {
  getItem: k => load()[k] ?? null,
  setItem: (k, v) => { mkdirSync(DIR, { recursive: true }); writeFileSync(FILE, JSON.stringify({ ...load(), [k]: v })); },
  removeItem: k => { const s = load(); delete s[k]; Object.keys(s).length ? writeFileSync(FILE, JSON.stringify(s)) : rmSync(FILE, { force: true }); },
};

export const sb = createClient(CONFIG.supabaseUrl, CONFIG.supabaseKey, {
  auth: { storage, persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
});

export async function me() {
  const { data } = await sb.auth.getUser();
  if (!data?.user) throw new Error('Connettore non collegato: esegui "node login.mjs" nella cartella mcp di GrafiteNote.');
  return data.user;
}
