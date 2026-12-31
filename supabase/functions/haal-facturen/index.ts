// Supabase Edge Function: haal-facturen
// Haalt elke paar uur nieuwe mail op uit de postvakken (IMAP, alleen lezen) en laadt binnengekomen
// facturen (pdf-bijlagen) in de administratie: de pdf gaat naar de opslag, de uitgelezen gegevens naar
// de tabel inkoopfacturen. In het postvak wordt niets gewijzigd: niets gelezen-gemarkeerd, verplaatst of gewist.
//
// Wordt alleen intern aangeroepen (service-sleutel, vanuit de database via pg_cron):
//   { actie: "haal" }                 nieuwe mail ophalen uit alle actieve postvakken
//   { actie: "status" }               bereikbaarheid van de mailserver en per postvak of inloggen lukt (zonder iets op te halen)
//   { actie: "proef", pad: "..." }    een pdf uit de opslag laten uitlezen (niets opslaan)
//   { actie: "hervat", adres: "..." } een postvak dat na mislukte logins is gepauzeerd weer aanzetten
//   { actie: "proefronde", adres, sinds } echte mail lezen en laten uitlezen zonder iets op te slaan (controle)
// Wachtwoorden van de postvakken staan uitsluitend in Supabase → Edge Functions → Secrets;
// welke secret bij welk postvak hoort staat in de tabel mail_postvakken (kolom geheim).
//
// Kosten: één AI-aanroep per nieuwe pdf-bijlage (goedkoopste model dat pdf leest, zonder nadenkstap),
// vastgelegd in growth.api_gebruik (bron 'haal-facturen').
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { Imap } from "./imap.ts";
import { type Deps, type Grenzen, haalPostvak, type Postvak } from "./kern.ts";
import { roepVervolg } from "./vervolg.ts";
import { leesFactuur, vandaagNL } from "./lees.ts";
import { examineInfo } from "./mail.ts";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
}

const IMAP_HOST = Deno.env.get("MAIL_IMAP_HOST") || "imap.transip.email";
const IMAP_PORT = Number(Deno.env.get("MAIL_IMAP_PORT") || 993);
const GRENZEN: Grenzen = {
  maxMail: 20 * 1024 * 1024,            // grotere mails slaan we over
  maxPdf: 10 * 1024 * 1024,
  maxPdfsPerMail: 5,
  mailsPerRonde: 6,                     // mails met een mogelijke pdf, per postvak per ronde
};
const WERKTIJD_MS = 40_000;             // de database wacht hooguit 55 s op antwoord
const MAX_VERVOLG = 4;                  // bij achterstand roept de functie zichzelf nog hooguit zo vaak aan
const BUCKET = "bonnetjes";

// ── De echte buitenwereld voor kern.ts: mailserver, secrets, database, opslag en AI ────────────────────
function echteDeps(sb: SupabaseClient): Deps {
  return {
    open: async (ms) => (await Imap.open(IMAP_HOST, IMAP_PORT, ms)).imap,
    wachtwoord: (naam) => Deno.env.get(naam) || undefined,
    bestaat: async (org, sha) => {
      const { data, error } = await sb.from("inkoopfacturen").select("id").eq("org_id", org).eq("pdf_sha256", sha).limit(1).maybeSingle();
      if (error) throw new Error(`Database: ${error.message}`);
      return !!data;
    },
    bewaarPdf: async (pad, data) => {
      const { error } = await sb.storage.from(BUCKET).upload(pad, data, { contentType: "application/pdf", upsert: true });
      if (error) throw new Error(`Opslag: ${error.message}`);
    },
    bewaarRij: async (rij) => {
      const { error } = await sb.from("inkoopfacturen").upsert(rij, { onConflict: "org_id,pdf_sha256", ignoreDuplicates: true });
      if (error) throw new Error(`Database: ${error.message}`);
    },
    zetPostvak: async (adres, v) => { await sb.from("mail_postvakken").update(v).eq("adres", adres); },
    leesFactuur,
    nu: () => Date.now(),
    vandaag: vandaagNL,
  };
}

// ── Status: bereikbaarheid en inloggen, zonder iets op te halen ─────────────────────────────────────────
async function proefVerbinding() {
  const t0 = Date.now();
  try {
    const { imap, groet } = await Imap.open(IMAP_HOST, IMAP_PORT, 15000);
    const cap = await imap.cmd("CAPABILITY");
    await imap.sluit();
    const lijst = (cap.regels.find((r) => /^\* CAPABILITY/i.test(r)) || groet).toUpperCase();
    return { bereikbaar: true, ms: Date.now() - t0, auth_plain: /AUTH=PLAIN/.test(lijst) };
  } catch (e) {
    return { bereikbaar: false, ms: Date.now() - t0, fout: String((e as Error)?.message || e).slice(0, 200) };
  }
}
async function proefInlog(pv: Postvak) {
  const wachtwoord = Deno.env.get(pv.geheim);
  if (!wachtwoord) return { adres: pv.adres, wachtwoord: false };
  try {
    const { imap } = await Imap.open(IMAP_HOST, IMAP_PORT, 20000);
    try {
      const login = await imap.login(pv.adres, wachtwoord);
      if (!login.ok) return { adres: pv.adres, wachtwoord: true, inloggen: false };
      const ex = await imap.cmd("EXAMINE INBOX");
      return { adres: pv.adres, wachtwoord: true, inloggen: true, postvak_in: ex.ok, mails: examineInfo(ex.regels).exists };
    } finally { await imap.sluit(); }
  } catch (e) {
    return { adres: pv.adres, wachtwoord: true, inloggen: false, fout: String((e as Error)?.message || e).slice(0, 160) };
  }
}

// Interne aanroep = de service-sleutel van dit project (zelfde controle als in lees-bon).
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
    // deno-lint-ignore no-explicit-any
    const body = await req.json().catch(() => ({} as any));
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!(await isIntern(jwt))) return json({ error: "Geen toegang" }, 401);
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const { data: alle, error: pvFout } = await sb.from("mail_postvakken").select("adres, org_id, geheim, actief, afzender_app, uidvalidity, laatste_uid, gestart_op, fouten_op_rij").order("adres");
    if (pvFout) throw new Error(`Database: ${pvFout.message}`);
    const postvakken = (alle || []) as Postvak[];

    if (body?.actie === "status") {
      const verbinding = await proefVerbinding();
      const inlog = [];
      if (verbinding.bereikbaar) for (const pv of postvakken) inlog.push({ ...(await proefInlog(pv)), actief: pv.actief });
      return json({ ok: true, host: IMAP_HOST, poort: IMAP_PORT, verbinding, postvakken: inlog, ai: !!Deno.env.get("ANTHROPIC_API_KEY") });
    }
    if (body?.actie === "proef" && typeof body?.pad === "string") {
      const { data: blob } = await sb.storage.from(BUCKET).download(body.pad);
      if (!blob) return json({ error: "Bestand niet gevonden" }, 404);
      return json({ pad: body.pad, gelezen: await leesFactuur(new Uint8Array(await blob.arrayBuffer())) });
    }
    if (body?.actie === "hervat" && typeof body?.adres === "string") {
      const { error } = await sb.from("mail_postvakken").update({ actief: true, fouten_op_rij: 0, status: "Hervat" }).eq("adres", body.adres);
      return error ? json({ error: error.message }, 500) : json({ ok: true });
    }
    // Proefronde: echte mail lezen en laten uitlezen, maar NIETS opslaan en de stand van het postvak niet wijzigen.
    // { actie: "proefronde", adres, sinds: "JJJJ-MM-DD", na_uid?, max? }
    if (body?.actie === "proefronde" && typeof body?.adres === "string" && /^\d{4}-\d{2}-\d{2}$/.test(String(body?.sinds))) {
      const pv = postvakken.find((p) => p.adres === body.adres);
      if (!pv) return json({ error: "Onbekend postvak" }, 404);
      const rijen: Record<string, unknown>[] = [];
      let stand: Record<string, unknown> = {};
      const droog: Deps = {
        ...echteDeps(sb),
        bestaat: (_org, sha) => Promise.resolve(rijen.some((r) => r.pdf_sha256 === sha)),
        bewaarPdf: () => Promise.resolve(),
        bewaarRij: (r) => { rijen.push(r); return Promise.resolve(); },
        zetPostvak: (_adres, v) => { stand = { ...stand, ...v }; return Promise.resolve(); },
      };
      const eigen = new Set(postvakken.filter((p) => p.afzender_app).map((p) => p.adres.toLowerCase()));
      const naUid = Number.isFinite(Number(body?.na_uid)) && body?.na_uid !== null && body?.na_uid !== undefined ? Number(body.na_uid) : null;
      const uit = await haalPostvak(droog, { ...pv, laatste_uid: naUid, uidvalidity: null, gestart_op: String(body.sinds), fouten_op_rij: 0 }, eigen,
        Date.now() + WERKTIJD_MS, { ...GRENZEN, mailsPerRonde: Math.min(12, Math.max(1, Number(body?.max) || 6)) });
      return json({ droog: true, ...uit, tot_uid: stand.laatste_uid ?? null, rijen: rijen.map((r) => ({
        soort: r.soort, reden: r.reden, leverancier: r.leverancier, factuurnummer: r.factuurnummer, datum: r.datum, vervaldatum: r.vervaldatum, bedrag: r.bedrag,
        btw_21: r.btw_21, btw_9: r.btw_9, omschrijving: r.omschrijving, categorie: r.categorie, afzender: r.afzender, bijlage: r.bijlage,
        // deno-lint-ignore no-explicit-any
        twijfel: (r.uitgelezen as any)?.twijfel, tokens: (r.uitgelezen as any)?.bron,
      })) });
    }
    if (body?.actie === "haal") {
      const tot = Date.now() + WERKTIJD_MS;
      const eigen = new Set(postvakken.filter((p) => p.afzender_app).map((p) => p.adres.toLowerCase()));
      const deps = echteDeps(sb);
      const uit = [];
      for (const pv of postvakken) {
        if (!pv.actief) { uit.push({ adres: pv.adres, ok: false, status: "Gepauzeerd", meer: false }); continue; }
        try { uit.push(await haalPostvak(deps, pv, eigen, tot, GRENZEN)); }
        catch (e) {
          const status = `Fout: ${String((e as Error)?.message || e).slice(0, 160)}`;
          await sb.from("mail_postvakken").update({ laatste_run: new Date().toISOString(), status }).eq("adres", pv.adres);
          uit.push({ adres: pv.adres, ok: false, status, meer: false });
        }
      }
      // Achterstand: nog een ronde, met een harde grens zodat het nooit eindeloos doorloopt.
      const diepte = Math.max(0, Number(body?.vervolg) || 0);
      const meer = uit.some((u) => u.meer);
      if (meer && diepte < MAX_VERVOLG) {
        // met dezelfde interne sleutel waarmee deze ronde is aangeroepen
        const vervolg = roepVervolg(`${Deno.env.get("SUPABASE_URL")}/functions/v1/haal-facturen`, jwt, { actie: "haal", vervolg: diepte + 1 });
        // deno-lint-ignore no-explicit-any
        (globalThis as any).EdgeRuntime?.waitUntil?.(vervolg);
      }
      return json({ ok: uit.every((u) => u.ok), ronde: diepte, postvakken: uit });
    }
    return json({ error: "Onbekende actie" }, 400);
  } catch (e) {
    console.error("haal-facturen", (e as Error)?.message || e);
    return json({ error: (e as Error)?.message || "Onbekende fout" }, 502);
  }
});
