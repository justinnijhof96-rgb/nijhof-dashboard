// Supabase Edge Function: lees-bon
// Leest uit de foto van een kassabon, tankbon, pinbon of factuur wat de verkoop-app anders laat typen:
// leverancier, datum, totaalbedrag, btw per tarief, betaalwijze, een korte omschrijving en de soort kosten.
// De verkoop-app (tab Bonnetje) vult ze voor in; alles blijft aan te passen. Er wordt hier niets opgeslagen.
//
// Kosten: één AI-aanroep per bon, met het goedkoopste model dat foto's kan lezen, zonder nadenkstap.
//   Anthropic (als ANTHROPIC_API_KEY bestaat): BON_MODEL, standaard 'claude-haiku-5-5'
//   Anders OpenAI: OPENAI_API_KEY + OPENAI_MODEL (standaard 'gpt-4o')
// Elke aanroep komt in growth.api_gebruik (bron 'lees-bon').
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { logApi } from "../_shared/api-gebruik.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

type Foto = { media_type: string; data: string };
const MAX_B64 = 2_800_000; // ± 2 MB; de app stuurt een verkleinde kopie
const STANDAARD_CATEGORIEEN = ["Brandstof", "Voertuig", "Eten & drinken", "Materiaal & gereedschap", "Schoonmaak", "Verpakking & verzending", "Kantoor & software", "Inventaris", "Overig"];
const netteCategorieen = (v: unknown): string[] =>
  (Array.isArray(v) ? v : []).map((c: unknown) => String(c).replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean).slice(0, 40);

function b64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}
function vandaagNL(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Amsterdam" }).format(new Date());
}

function prompt(categorieen: string[], vandaag: string): string {
  return `Je leest een foto van een kassabon, tankbon, pinbon of factuur: een zakelijke uitgave van meubelhandel Nijhof Brothers uit Apeldoorn. Vandaag is ${vandaag}.
Neem alleen over wat op de bon staat. Reken niets zelf uit en verzin niets.
- leverancier: de naam van de winkel of het bedrijf waar is gekocht, kort ("Shell", "Action", "Praxis"). Niet te zien: "".
- datum: de datum van de aankoop als JJJJ-MM-DD. Bonnen schrijven de datum meestal als dag-maand-jaar. Niet te zien: "".
- totaal: het totaal dat is betaald, in euro's inclusief btw, als getal (64.22). Niet te zien: null.
- btw_21: het btw-BEDRAG tegen 21% zoals het op de bon staat (niet het bedrag waarover de btw is berekend), als getal. Staat de btw wel uitgesplitst maar is er niets tegen 21%: 0. Staat de btw niet uitgesplitst op de bon: null.
- btw_9: hetzelfde voor het btw-bedrag tegen 9%.
- betaald_met: "pin" bij pin, bankpas, creditcard, contactloos of een andere kaartbetaling; "contant" bij contant of cash; staat het er niet: "".
- omschrijving: wat er is gekocht, in hooguit vijf woorden gewoon Nederlands ("Diesel", "Lunch", "Schoonmaakmiddelen", "Olie voor de bakwagen").
- categorie: precies één waarde uit deze lijst, letterlijk overgenomen: ${categorieen.join(" | ")}.
- twijfel: meestal een lege lijst. Zet er alleen een veld in dat je hebt ingevuld maar waar je echt aan twijfelt, bijvoorbeeld omdat het slecht leesbaar is. Gebruik de namen leverancier, datum, totaal, btw, betaald_met, omschrijving, categorie.
Antwoord uitsluitend met JSON in dit formaat, zonder tekst eromheen:
{"leverancier":"","datum":"","totaal":null,"btw_21":null,"btw_9":null,"betaald_met":"","omschrijving":"","categorie":"","twijfel":[]}`;
}

// ── Nette, begrensde waarden uit het ruwe antwoord (los te testen) ──────────────────────────────────────
const tekst = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
function bedrag(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(String(v).replace(/[^0-9.,-]/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
  return Number.isFinite(n) && n >= 0 && n < 100000 ? Math.round(n * 100) / 100 : null;
}
export function netjes(p: any, categorieen: string[], vandaag: string) {
  const namen = ["leverancier", "datum", "totaal", "btw", "betaald_met", "omschrijving", "categorie"];
  const twijfel: string[] = Array.isArray(p.twijfel) ? [...new Set(p.twijfel.map((x: unknown) => String(x).toLowerCase()).filter((x: string) => namen.includes(x)))] as string[] : [];
  const zetTwijfel = (n: string) => { if (!twijfel.includes(n)) twijfel.push(n); };

  const totaal = bedrag(p.totaal);
  let btw21 = bedrag(p.btw_21), btw9 = bedrag(p.btw_9);
  // Btw moet in het totaal passen: bedrag ex btw + btw van beide tarieven mag niet boven het totaal uitkomen.
  // Klopt dat niet (bijvoorbeeld de grondslag gelezen in plaats van het btw-bedrag), dan liever geen btw dan een verkeerde.
  if (btw21 !== null || btw9 !== null) {
    const h = btw21 ?? 0, l = btw9 ?? 0;
    const nodig = h * (121 / 21) + l * (109 / 9);
    if (totaal === null || nodig > totaal + 0.06) { btw21 = null; btw9 = null; zetTwijfel("btw"); }
  }

  // Datum: echte kalenderdatum, niet in de toekomst en niet ouder dan drie jaar.
  let datum = "";
  const m = tekst(p.datum, 12).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (m) {
    const t = Date.UTC(+m[1], +m[2] - 1, +m[3]), d = new Date(t);
    const echt = d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3];
    const nu = Date.parse(vandaag + "T00:00:00Z");
    if (echt && t <= nu + 86400000 && t >= nu - 3 * 366 * 86400000) datum = m[0];
  }
  if (!datum && tekst(p.datum, 12)) zetTwijfel("datum");

  const bm = tekst(p.betaald_met, 12).toLowerCase();
  const catRuw = tekst(p.categorie, 60).toLowerCase();
  return {
    leverancier: tekst(p.leverancier, 60),
    datum,
    totaal,
    btw_21: btw21,
    btw_9: btw9,
    betaald_met: bm === "pin" || bm === "contant" ? bm : "",
    omschrijving: tekst(p.omschrijving, 80),
    categorie: categorieen.find((c) => c.toLowerCase() === catRuw) || "",
    twijfel,
  };
}

async function lees(foto: Foto, categorieen: string[]) {
  const vandaag = vandaagNL();
  const systeem = prompt(categorieen, vandaag);
  const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
  let ruw = "", provider = "", model = "", usage: any = null, stop = "";

  if (anthropicKey) {
    provider = "anthropic";
    model = Deno.env.get("BON_MODEL") || "claude-haiku-5-5";
    const content = [{ type: "text", text: "De bon:" }, { type: "image", source: { type: "base64", media_type: foto.media_type, data: foto.data } }];
    const roep = (extra: Record<string, unknown>) => fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 1024, system: systeem, messages: [{ role: "user", content }], ...extra }),
    });
    // Nadenken uit: voor uitlezen niet nodig en het is het grootste deel van de uitvoerkosten.
    // Weigert een (ander) model die instelling, dan één keer zonder.
    let r = await roep({ thinking: { type: "disabled" } });
    if (r.status === 400) r = await roep({});
    if (!r.ok) throw new Error(`AI-fout ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const j = await r.json();
    usage = j.usage; model = j.model || model; stop = j.stop_reason || "";
    ruw = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("").trim();
  } else {
    const openaiKey = Deno.env.get("OPENAI_API_KEY");
    if (!openaiKey) throw new Error("Geen AI-sleutel ingesteld in Supabase secrets");
    provider = "openai";
    model = Deno.env.get("OPENAI_MODEL") || "gpt-4o";
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${openaiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, max_tokens: 1024, response_format: { type: "json_object" },
        messages: [{ role: "system", content: systeem }, { role: "user", content: [{ type: "text", text: "De bon:" }, { type: "image_url", image_url: { url: `data:${foto.media_type};base64,${foto.data}` } }] }],
      }),
    });
    if (!r.ok) throw new Error(`AI-fout ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const j = await r.json();
    usage = j.usage; model = j.model || model; stop = j.choices?.[0]?.finish_reason || "";
    ruw = (j.choices?.[0]?.message?.content || "").trim();
  }
  await logApi({ bron: "lees-bon", provider: provider as "anthropic" | "openai", model, usage });

  // Het JSON-blok zoeken, ook als er toch tekst omheen staat.
  let p: any = null;
  const eind = ruw.lastIndexOf("}");
  for (let a = ruw.indexOf("{"); a >= 0 && a < eind && !p; a = ruw.indexOf("{", a + 1)) {
    try { const k = JSON.parse(ruw.slice(a, eind + 1)); if (k && typeof k === "object" && "totaal" in k) p = k; } catch { /* volgende accolade */ }
  }
  if (!p) throw new Error(`AI gaf geen bruikbaar antwoord (stop: ${stop || "?"}, ${usage?.output_tokens ?? usage?.completion_tokens ?? "?"} tokens): ${ruw.slice(0, 160)}`);

  const inTok = usage?.input_tokens ?? usage?.prompt_tokens ?? null;
  const uitTok = usage?.output_tokens ?? usage?.completion_tokens ?? null;
  return { ...netjes(p, categorieen, vandaag), bron: { provider, model, tokens_in: inTok, tokens_uit: uitTok } };
}

// Interne aanroep = de service-sleutel van dit project. De rol lezen we uit het token; de handtekening laat
// de database-API controleren: alleen een echte service-sleutel mag de leden van alle organisaties tellen.
function rolVan(jwt: string): string | null {
  try { return JSON.parse(atob(jwt.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).role ?? null; } catch { return null; }
}
async function isIntern(jwt: string): Promise<boolean> {
  if (!jwt) return false;
  if (jwt === Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")) return true;
  if (rolVan(jwt) !== "service_role") return false;
  const c = createClient(Deno.env.get("SUPABASE_URL")!, jwt, { auth: { persistSession: false } });
  const { count, error } = await c.from("org_members").select("org_id", { count: "exact", head: true });
  return !error && (count ?? 0) > 1;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Alleen POST" }, 405);
  try {
    const body = await req.json().catch(() => ({} as any));
    const supabase = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();

    // --- Interne aanroep (alleen met de service-sleutel, vanuit de database): status en proef op een opgeslagen bonfoto ---
    if (await isIntern(jwt)) {
      if (body?.actie === "status") {
        return json({ ok: true, anthropic: !!Deno.env.get("ANTHROPIC_API_KEY"), openai: !!Deno.env.get("OPENAI_API_KEY"), model: Deno.env.get("BON_MODEL") || "claude-haiku-5-5" });
      }
      if (body?.actie === "proef" && typeof body?.pad === "string") {
        const { data: blob } = await supabase.storage.from("bonnetjes").download(body.pad);
        if (!blob) return json({ error: "Foto niet gevonden" }, 404);
        const uit = await lees({ media_type: blob.type || "image/jpeg", data: b64(await blob.arrayBuffer()) }, STANDAARD_CATEGORIEEN);
        return json({ pad: body.pad, gelezen: uit });
      }
      // Hulpje bij een proef: wat staat er eigenlijk op de foto? (één zin, alleen intern)
      const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
      if (body?.actie === "beschrijf" && typeof body?.pad === "string" && anthropicKey) {
        const { data: blob } = await supabase.storage.from("bonnetjes").download(body.pad);
        if (!blob) return json({ error: "Foto niet gevonden" }, 404);
        const r = await fetch("https://api.anthropic.com/v1/messages", {
          method: "POST",
          headers: { "x-api-key": anthropicKey, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: Deno.env.get("BON_MODEL") || "claude-haiku-5-5", max_tokens: 200, thinking: { type: "disabled" },
            messages: [{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: blob.type || "image/jpeg", data: b64(await blob.arrayBuffer()) } }, { type: "text", text: "Beschrijf in één zin wat er op deze foto te zien is, en of er leesbare tekst of bedragen op staan." }] }] }),
        });
        const j = await r.json();
        await logApi({ bron: "lees-bon", provider: "anthropic", model: j.model || "claude-haiku-5-5", usage: j.usage });
        return json({ pad: body.pad, beschrijving: (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join(" ").slice(0, 400) });
      }
      return json({ error: "Onbekende interne actie" }, 400);
    }

    // --- Gewone aanroep vanuit de verkoop-app: geldige gebruiker die lid is van een organisatie ---
    const { data: authData, error: authErr } = await supabase.auth.getUser(jwt);
    const gebruiker = authData?.user;
    if (authErr || !gebruiker) return json({ error: "Niet ingelogd" }, 401);
    const { data: lid } = await supabase.from("org_members").select("org_id").eq("user_id", gebruiker.id).limit(1).maybeSingle();
    if (!lid) return json({ error: "Geen toegang" }, 403);

    const f = body?.foto;
    if (!f || typeof f.data !== "string" || f.data.length < 100 || f.data.length > MAX_B64) return json({ error: "Geen (bruikbare) foto meegestuurd" }, 400);
    const foto: Foto = { media_type: /^image\/(jpeg|png|webp|gif)$/.test(String(f.media_type)) ? String(f.media_type) : "image/jpeg", data: f.data };
    const cats = netteCategorieen(body?.categorieen);
    return json(await lees(foto, cats.length ? cats : STANDAARD_CATEGORIEEN));
  } catch (e) {
    console.error("lees-bon", (e as Error)?.message || e);
    return json({ error: (e as Error)?.message || "Onbekende fout" }, 502);
  }
});
