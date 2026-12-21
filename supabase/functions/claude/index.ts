// Funzione "claude": riceve da 1 a 20 immagini di pagine (o un testo da tradurre) e un'azione, chiede a Claude e restituisce il testo.
// La chiave va nei secret del progetto Supabase come ANTHROPIC_API_KEY: non arriva mai all'app.
import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const PROMPTS: Record<string, string> = {
  riassunto: "Riassumi in italiano gli appunti di queste pagine (scrittura a mano, testo digitato, PDF). Usa punti elenco brevi, tieni nomi, date e numeri. Non inventare ciò che non si legge.",
  trascrizione: "Trascrivi fedelmente la scrittura a mano di queste pagine, nell'ordine di lettura, mantenendo a capo ed elenchi. Dove una parola non si legge scrivi [?]. Niente commenti.",
  traduci: "Traduci in italiano questa trascrizione di una registrazione. Mantieni a capo e nomi propri, niente commenti.",
  domanda: "Rispondi in italiano alla domanda usando solo il contenuto di queste pagine di appunti. Se la risposta non c'è, dillo.",
};
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const IMG = /^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Usa POST" }, 405);

  // solo chi ha un account GrafiteNote: le chiamate costano
  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer /, "");
  const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_ANON_KEY") ?? req.headers.get("apikey") ?? "");
  const { data: auth } = await sb.auth.getUser(token);
  if (!auth?.user) return json({ error: "Accedi a GrafiteNote per usare Claude" }, 401);
  if (!Deno.env.get("ANTHROPIC_API_KEY")) return json({ error: "Chiave di Claude non configurata: aggiungi ANTHROPIC_API_KEY nei secret delle Edge Functions" }, 503);

  let body;
  try { body = await req.json(); } catch { return json({ error: "Richiesta non valida" }, 400); }
  const { azione, immagini, domanda = "", testo = "" } = body ?? {};
  if (!Object.hasOwn(PROMPTS, azione)) return json({ error: "Azione sconosciuta" }, 400);
  if (azione === "traduci") {
    if (typeof testo !== "string" || !testo.trim() || testo.length > 200_000) return json({ error: "Testo da tradurre mancante o troppo lungo" }, 400);
    return ask([{ type: "text", text: `${PROMPTS.traduci}\n\n<trascrizione>\n${testo}\n</trascrizione>` }]);
  }
  if (!Array.isArray(immagini) || !immagini.length || immagini.length > 20) return json({ error: "Da 1 a 20 pagine per richiesta" }, 400);
  const imgs = immagini.map((s: unknown) => IMG.exec(String(s)));
  if (imgs.some((m: RegExpExecArray | null) => !m || m[2].length > 5_000_000)) return json({ error: "Immagine non valida o troppo grande" }, 400);
  if (azione === "domanda" && (typeof domanda !== "string" || !domanda.trim() || domanda.length > 2000)) return json({ error: "Scrivi una domanda (al massimo 2000 caratteri)" }, 400);

  return ask([
    ...imgs.map((m: RegExpExecArray) => ({ type: "image", source: { type: "base64", media_type: m[1], data: m[2] } })),
    { type: "text", text: azione === "domanda" ? `${PROMPTS.domanda}\n\nDomanda: ${domanda.trim()}` : PROMPTS[azione] },
  ]);
});

async function ask(content: unknown[]) {
  const client = new Anthropic();
  try {
    const r = await client.beta.messages.create({
      model: "claude-opus-5-5",
      max_tokens: 16000,
      output_config: { effort: "low" },
      // se il modello declina per un filtro di sicurezza, l'API riprova da sola su un modello di riserva
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      messages: [{ role: "user", content }],
    } as any);
    if (r.stop_reason === "refusal") return json({ error: "Claude non ha risposto a questa richiesta" }, 422);
    const testo = r.content.filter((b: any) => b.type === "text").map((b: any) => b.text).join("\n").trim();
    return json({ testo, troncato: r.stop_reason === "max_tokens" });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) return json({ error: "Chiave di Claude non valida" }, 502);
    if (e instanceof Anthropic.RateLimitError) return json({ error: "Troppe richieste a Claude, riprova tra poco" }, 429);
    if (e instanceof Anthropic.APIError) return json({ error: `Errore di Claude (${e.status})` }, 502);
    return json({ error: "Claude non raggiungibile" }, 502);
  }
}
