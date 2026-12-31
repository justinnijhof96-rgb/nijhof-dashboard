// Supabase Edge Function: lees-inkoopfoto
// Leest uit de foto's bij een inkoop (productfoto + bewijsfoto's) de velden die de inkoper
// anders zelf moet typen: inkoopprijs, adres van de verkoper, categorie en stof.
// De verkoop-app vult ze voor in; de inkoper kan alles nog aanpassen. Er wordt niets opgeslagen.
//
// Kosten: één AI-aanroep per inkoop, met het goedkoopste model dat foto's kan lezen, zonder nadenkstap
// (alleen het JSON-antwoord wordt betaald: ± 50 tokens uitvoer in plaats van 300-1000).
//   Anthropic (als ANTHROPIC_API_KEY bestaat): INKOOPFOTO_MODEL, standaard 'claude-haiku-5-5'
//   Anders OpenAI: OPENAI_API_KEY + OPENAI_MODEL (standaard 'gpt-4o')
// Elke aanroep komt in growth.api_gebruik (bron 'lees-inkoopfoto').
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

type Foto = { soort: "product" | "bewijs"; media_type: string; data: string };
const MAX_FOTOS = 3;
const MAX_B64 = 2_800_000; // ± 2 MB per foto; de app stuurt verkleinde kopieën
const STANDAARD_CATEGORIEEN = ["bank", "hoekbank", "fauteuil", "loveseat", "kast", "dressoir", "overig"];
const MAX_CATEGORIEEN = 120; // de app stuurt de Marktplaats-rubrieken uit de keuzelijst mee (nu 79)
const netteCategorieen = (v: unknown): string[] =>
  (Array.isArray(v) ? v : []).map((c: unknown) => String(c).replace(/\s+/g, " ").trim().slice(0, 60)).filter(Boolean).slice(0, MAX_CATEGORIEEN);

function b64(buf: ArrayBuffer): string {
  const b = new Uint8Array(buf);
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function prompt(categorieen: string[], voorbeelden: string[]): string {
  return `Je leest foto's bij een inkoop van een tweedehands meubel door meubelhandel Nijhof Brothers uit Apeldoorn.
Er is meestal één productfoto (het meubel) en er zijn bewijsfoto's: een schermafbeelding van een Marktplaats-advertentie of -chat, een betaalbewijs, Tikkie of overschrijving, een kassabon of een handgeschreven bon.
Haal hieruit:
- inkoopprijs: het bedrag in euro's dat voor dit meubel is betaald of afgesproken, als getal (150 of 149.5). Staat er een vraagprijs én een lager afgesproken of betaald bedrag, neem dan het afgesproken of betaalde bedrag. Niet te zien: null.
- straat, postcode, plaats: het adres van de verkoper of het ophaaladres zoals het op een bewijsfoto staat, in drie delen. straat = straatnaam met huisnummer ("Dorpsstraat 12"), postcode = "1234 AB", plaats = de plaatsnaam. Vul alleen de delen in die je ziet; de rest blijft "". Een naam van een persoon, een gebruikersnaam of een bedrijfsnaam is geen straat en geen plaats. Het eigen adres van Nijhof Brothers in Apeldoorn telt niet.
- categorie: precies één waarde uit deze lijst, letterlijk overgenomen: ${categorieen.join(" | ")}. Kies op basis van de productfoto en de naam.${voorbeelden.length ? `
  Zo deelde de inkoper eerdere inkopen in (naam → categorie); volg die gewoonte voor vergelijkbare meubels: ${voorbeelden.join("; ")}.` : ""}
- stof: het materiaal van het meubel in één of twee woorden, bijvoorbeeld velvet, ribstof, leer, bouclé, eikenhout. Onzeker: "".
- twijfel: meestal een lege lijst. Zet er alleen een veld in dat je hebt ingevuld maar waar je echt aan twijfelt: het bedrag is slecht leesbaar, er staan meerdere bedragen en je weet niet welk is betaald, of het meubel past net zo goed in een andere categorie. Gebruik de namen inkoopprijs, adres (voor straat, postcode en plaats samen), categorie, stof.
Verzin niets en geef geen uitleg. Antwoord uitsluitend met JSON in dit formaat, zonder tekst eromheen:
{"inkoopprijs":null,"straat":"","postcode":"","plaats":"","categorie":"","stof":"","twijfel":[]}`;
}

async function lees(fotos: Foto[], naam: string, categorieen: string[], voorbeelden: string[] = []) {
  const systeem = prompt(categorieen, voorbeelden);
  const intro = naam ? `Naam die de inkoper gaf: "${naam.slice(0, 120)}".` : "De inkoper gaf nog geen naam.";
  let nr = 0;
  const label = (f: Foto) => (f.soort === "product" ? "Productfoto:" : `Bewijsfoto ${++nr}:`);
  const anthropicKey = Deno.env.get("ANTHROPIC_API_KEY");
  let ruw = "", provider = "", model = "", usage: any = null, stop = "";

  if (anthropicKey) {
    provider = "anthropic";
    model = Deno.env.get("INKOOPFOTO_MODEL") || "claude-haiku-5-5";
    const content: any[] = [{ type: "text", text: intro }];
    for (const f of fotos) {
      content.push({ type: "text", text: label(f) });
      content.push({ type: "image", source: { type: "base64", media_type: f.media_type, data: f.data } });
    }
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
    const content: any[] = [{ type: "text", text: intro }];
    for (const f of fotos) {
      content.push({ type: "text", text: label(f) });
      content.push({ type: "image_url", image_url: { url: `data:${f.media_type};base64,${f.data}` } });
    }
    const r = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "Authorization": `Bearer ${openaiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, max_tokens: 1024, response_format: { type: "json_object" },
        messages: [{ role: "system", content: systeem }, { role: "user", content }],
      }),
    });
    if (!r.ok) throw new Error(`AI-fout ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const j = await r.json();
    usage = j.usage; model = j.model || model; stop = j.choices?.[0]?.finish_reason || "";
    ruw = (j.choices?.[0]?.message?.content || "").trim();
  }
  await logApi({ bron: "lees-inkoopfoto", provider: provider as "anthropic" | "openai", model, usage });

  // Het JSON-blok zoeken, ook als er toch tekst omheen staat.
  let p: any = null;
  const eind = ruw.lastIndexOf("}");
  for (let a = ruw.indexOf("{"); a >= 0 && a < eind && !p; a = ruw.indexOf("{", a + 1)) {
    try { const k = JSON.parse(ruw.slice(a, eind + 1)); if (k && typeof k === "object" && "inkoopprijs" in k) p = k; } catch { /* volgende accolade */ }
  }
  if (!p) throw new Error(`AI gaf geen bruikbaar antwoord (stop: ${stop || "?"}, ${usage?.output_tokens ?? usage?.completion_tokens ?? "?"} tokens): ${ruw.slice(0, 160)}`);

  // Alleen nette, begrensde waarden doorlaten.
  let prijs: number | null = null;
  if (p.inkoopprijs !== null && p.inkoopprijs !== undefined && p.inkoopprijs !== "") {
    const n = typeof p.inkoopprijs === "number" ? p.inkoopprijs : parseFloat(String(p.inkoopprijs).replace(/[^0-9.,-]/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
    if (Number.isFinite(n) && n >= 0 && n < 100000) prijs = Math.round(n * 100) / 100;
  }
  const tekst = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  const catRuw = tekst(p.categorie, 60).toLowerCase();
  const categorie = categorieen.find((c) => c.toLowerCase() === catRuw) || "";
  const velden = ["inkoopprijs", "adres", "categorie", "stof"];
  const twijfel = Array.isArray(p.twijfel) ? p.twijfel.map((x: unknown) => String(x).toLowerCase()).filter((x: string) => velden.includes(x)) : [];
  // Adres opbouwen uit de drie delen; elk deel moet eruitzien als wat het is (zo komt een naam er niet doorheen).
  const straat = /\d/.test(tekst(p.straat, 80)) ? tekst(p.straat, 80) : "";               // straat hoort een huisnummer te hebben
  const pc = tekst(p.postcode, 12).toUpperCase().match(/^(\d{4})\s?([A-Z]{2})$/);
  const postcode = pc ? `${pc[1]} ${pc[2]}` : "";
  const plaats = /^['’]?\p{L}[\p{L} .'’-]{1,38}$/u.test(tekst(p.plaats, 40)) ? tekst(p.plaats, 40) : "";  // ook 's-Hertogenbosch
  const adres = [straat, [postcode, plaats].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  // Zonder huisnummer of postcode is het hooguit een plaats: altijd laten controleren.
  if (adres && !/\d/.test(adres) && !twijfel.includes("adres")) twijfel.push("adres");
  const inTok = usage?.input_tokens ?? usage?.prompt_tokens ?? null;
  const uitTok = usage?.output_tokens ?? usage?.completion_tokens ?? null;
  return { inkoopprijs: prijs, adres, categorie, stof: tekst(p.stof, 40), twijfel, bron: { provider, model, tokens_in: inTok, tokens_uit: uitTok } };
}

// Eerdere inkopen van dezelfde organisatie als voorbeeld voor de categorie (naam → categorie), zodat de
// indeling de gewoonte van de inkoper volgt. Kost geen AI: één kleine leesvraag aan de database.
async function eerdereIndeling(supabase: any, orgId: string, categorieen: string[], zonderId = ""): Promise<string[]> {
  try {
    const { data } = await supabase.from("items").select("id,naam,categorie").eq("org_id", orgId).order("aangemaakt_op", { ascending: false }).limit(80);
    const uit: string[] = [];
    const perCat = new Map<string, number>();
    for (const r of data || []) {
      if (!r.naam || r.id === zonderId || !categorieen.includes(r.categorie)) continue;
      const n = perCat.get(r.categorie) || 0;
      if (n >= 4) continue;
      perCat.set(r.categorie, n + 1);
      uit.push(`${String(r.naam).replace(/[\s;→]+/g, " ").trim().slice(0, 50)} → ${r.categorie}`);
      if (uit.length >= 12) break;
    }
    return uit;
  } catch { return []; }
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
    const intern = await isIntern(jwt);

    // --- Interne aanroep (alleen met de service-sleutel, vanuit de database): status en proef op een bestaand item ---
    if (intern) {
      if (body?.actie === "status") {
        return json({ ok: true, anthropic: !!Deno.env.get("ANTHROPIC_API_KEY"), openai: !!Deno.env.get("OPENAI_API_KEY"), model: Deno.env.get("INKOOPFOTO_MODEL") || "claude-haiku-5-5" });
      }
      if (body?.actie === "proef" && body?.item_id) {
        const { data: item } = await supabase.from("items").select("id,org_id,naam,prijs,categorie,stof,locatie,foto_url,bewijs1_url,bewijs2_url").eq("id", String(body.item_id)).maybeSingle();
        if (!item) return json({ error: "Item niet gevonden" }, 404);
        const fotos: Foto[] = [];
        let productVerkleind = false;
        if (item.foto_url && body?.zonder_product !== true) {
          // De app stuurt de productfoto verkleind mee; met product_px doet de proef dat na (als beeldverkleining aanstaat).
          let r: Response | null = null;
          const px = Number(body?.product_px) || 0;
          if (px >= 200 && px <= 1200 && String(item.foto_url).includes("/storage/v1/object/public/")) {
            const klein = await fetch(String(item.foto_url).replace("/storage/v1/object/public/", "/storage/v1/render/image/public/") + `?width=${px}&height=${px}&resize=contain&quality=70`);
            if (klein.ok && (klein.headers.get("content-type") || "").startsWith("image/")) { r = klein; productVerkleind = true; }
          }
          if (!r) r = await fetch(item.foto_url);
          if (r.ok) fotos.push({ soort: "product", media_type: r.headers.get("content-type") || "image/jpeg", data: b64(await r.arrayBuffer()) });
        }
        for (const pad of [item.bewijs1_url, item.bewijs2_url]) {
          if (!pad) continue;
          const { data: blob } = await supabase.storage.from("inkoop-bewijzen").download(pad);
          if (blob) fotos.push({ soort: "bewijs", media_type: blob.type || "image/jpeg", data: b64(await blob.arrayBuffer()) });
        }
        if (!fotos.length) return json({ error: "Geen foto's bij dit item" }, 400);
        const cats = netteCategorieen(body?.categorieen);
        const lijst = cats.length ? cats : STANDAARD_CATEGORIEEN;
        const vb = await eerdereIndeling(supabase, item.org_id, lijst, item.id);
        const uit = await lees(fotos, body?.zonder_naam === true ? "" : (item.naam || ""), lijst, vb);
        return json({ voorbeelden: vb.length, product_verkleind: productVerkleind, item: { naam: item.naam, prijs: item.prijs, categorie: item.categorie, stof: item.stof, locatie: item.locatie }, fotos: fotos.map((f) => f.soort), gelezen: uit });
      }
      return json({ error: "Onbekende interne actie" }, 400);
    }

    // --- Gewone aanroep vanuit de verkoop-app: geldige gebruiker die lid is van een organisatie ---
    const { data: authData, error: authErr } = await supabase.auth.getUser(jwt);
    const gebruiker = authData?.user;
    if (authErr || !gebruiker) return json({ error: "Niet ingelogd" }, 401);
    const { data: lid } = await supabase.from("org_members").select("org_id").eq("user_id", gebruiker.id).limit(1).maybeSingle();
    if (!lid) return json({ error: "Geen toegang" }, 403);

    const fotos: Foto[] = (Array.isArray(body?.fotos) ? body.fotos : [])
      .filter((f: any) => f && typeof f.data === "string" && f.data.length > 100 && f.data.length <= MAX_B64)
      .slice(0, MAX_FOTOS)
      .map((f: any) => ({
        soort: f.soort === "product" ? "product" : "bewijs",
        media_type: /^image\/(jpeg|png|webp|gif)$/.test(String(f.media_type)) ? String(f.media_type) : "image/jpeg",
        data: f.data,
      }));
    if (!fotos.length) return json({ error: "Geen foto's meegestuurd" }, 400);
    const cats = netteCategorieen(body?.categorieen);
    const lijst = cats.length ? cats : STANDAARD_CATEGORIEEN;
    const uit = await lees(fotos, String(body?.naam || ""), lijst, await eerdereIndeling(supabase, lid.org_id, lijst));
    return json(uit);
  } catch (e) {
    console.error("lees-inkoopfoto", (e as Error)?.message || e);
    return json({ error: (e as Error)?.message || "Onbekende fout" }, 502);
  }
});
