// Dati del progetto Supabase (Project Settings > API). La chiave "anon"/"publishable" è pubblica
// per progetto: la protezione dei dati la fanno le regole RLS in supabase/schema.sql.
// Lasciali vuoti per usare l'app solo in locale, senza sync.
export const CONFIG = {
  supabaseUrl: 'https://astcyhfgkmvpgmiikxsw.supabase.co',
  supabaseKey: 'sb_publishable_9tU68V9RU1Zn9i023oj4sg_y06Q8XjM',
  // Archivio esterno: ID delle app registrate su Google Cloud e Microsoft Entra (vedi README). Sono pubblici, non segreti.
  // Finché sono vuoti il pulsante "Archivio" non compare.
  googleClientId: '', // tipo "Applicazione web", per il sito
  googleIosClientId: '', // tipo "iOS", per l'app iPad
  microsoftClientId: '51d74ce6-437c-431e-878b-ddd8d9c46bee',
};
