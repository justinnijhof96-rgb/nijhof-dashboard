// Supabase Edge Function: tikkie-afstemming
// Haalt alle Tikkie-betaalverzoeken en hun betalingen op (alleen lezen) en legt ze vast in tikkie_verzoeken en
// tikkie_betalingen. De database koppelt ze daarna aan termijn, verkoop en factuur (view fin_tikkies).
// Verzamelbetalingen (bundels) worden opgehaald zodra de Tikkie-token daar toestemming voor heeft.
//
// Alleen intern aan te roepen (service-sleutel, vanuit de database via pg_cron):
//   { actie: "sync" }     alles bijwerken
//   { actie: "status" }   kijken wat de koppeling teruggeeft (vorm en aantallen, geen namen of bedragen)
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "jsr:@supabase/supabase-js@2";
import { tikkieGekoppeld, tikkieHaal } from "./tikkie.ts";

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}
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
const int = (v: unknown) => Math.round(Number(v) || 0);
const VERS_DAGEN = 45;   // betalingen van verzoeken tot zo oud opnieuw ophalen (terugbetalingen)

async function alleBladzijden(pad: string, veld: string, bundel = false): Promise<{ status: number; fouten: string[]; rijen: any[] }> {
  const rijen: any[] = [];
  for (let p = 0; p < 60; p++) {
    const r = await tikkieHaal(`${pad}${pad.includes("?") ? "&" : "?"}pageNumber=${p}&pageSize=50`, bundel);
    if (r.status !== 200) return { status: r.status, fouten: r.fouten, rijen };
    const stuk = Array.isArray(r.j?.[veld]) ? r.j[veld] : [];
    rijen.push(...stuk);
    if (stuk.length < 50 || rijen.length >= int(r.j?.totalElementCount)) break;
  }
  return { status: 200, fouten: [], rijen };
}
async function opslaan(sb: SupabaseClient, tabel: string, rijen: Record<string, unknown>[], sleutel: string) {
  for (let i = 0; i < rijen.length; i += 200) {
    const { error } = await sb.from(tabel).upsert(rijen.slice(i, i + 200), { onConflict: sleutel });
    if (error) throw new Error(`Database (${tabel}): ${error.message}`);
  }
}

async function sync(sb: SupabaseClient, org: string) {
  const nu = new Date().toISOString();
  // 1. Alle betaalverzoeken
  const v = await alleBladzijden("/paymentrequests", "paymentRequests");
  if (v.status !== 200) throw new Error(`Tikkie gaf ${v.status} op betaalverzoeken: ${v.fouten.join("; ")}`);
  const verzoeken = v.rijen.filter((p) => p?.paymentRequestToken);
  await opslaan(sb, "tikkie_verzoeken", verzoeken.map((p) => ({
    token: String(p.paymentRequestToken), org_id: org, bedrag_cent: p.amountInCents == null ? null : int(p.amountInCents),
    omschrijving: p.description ?? null, referentie: p.referenceId ?? null, status: p.status ?? null, aangemaakt_op: p.createdDateTime ?? null,
    verloopt_op: p.expiryDate ? String(p.expiryDate).slice(0, 10) : null, aantal_betalingen: int(p.numberOfPayments), betaald_cent: int(p.totalAmountPaidInCents), bijgewerkt_op: nu,
  })), "token");

  // 2. Betalingen: ophalen waar wat wij hebben niet klopt met Tikkie, plus recente verzoeken (voor terugbetalingen)
  const { data: opgeslagen, error: f1 } = await sb.from("tikkie_betalingen").select("verzoek_token, bedrag_cent").eq("org_id", org);
  if (f1) throw new Error(`Database: ${f1.message}`);
  const heb = new Map<string, { n: number; som: number }>();
  for (const b of opgeslagen || []) { const h = heb.get(b.verzoek_token) || { n: 0, som: 0 }; h.n++; h.som += int(b.bedrag_cent); heb.set(b.verzoek_token, h); }
  const grens = Date.now() - VERS_DAGEN * 86400000;
  const ophalen = verzoeken.filter((p) => {
    const n = int(p.numberOfPayments); if (n === 0) return false;
    const h = heb.get(String(p.paymentRequestToken));
    return !h || h.n !== n || h.som !== int(p.totalAmountPaidInCents) || Date.parse(p.createdDateTime || "") > grens;
  });
  const betalingen: Record<string, unknown>[] = [];
  const mislukt: string[] = [];
  for (const p of ophalen) {
    const b = await alleBladzijden(`/paymentrequests/${encodeURIComponent(String(p.paymentRequestToken))}/payments`, "payments");
    if (b.status !== 200) { mislukt.push(`${b.status}`); continue; }
    for (const x of b.rijen) {
      if (!x?.paymentToken || !x?.createdDateTime) continue;
      const terug = (Array.isArray(x.refunds) ? x.refunds : []).filter((r: any) => !/FAIL|CANCEL/i.test(String(r?.status || ""))).reduce((a: number, r: any) => a + int(r?.amountInCents), 0);
      betalingen.push({ betaling_token: String(x.paymentToken), verzoek_token: String(p.paymentRequestToken), org_id: org, tikkie_id: x.tikkieId ?? null,
        naam: x.counterPartyName ?? null, bedrag_cent: int(x.amountInCents), omschrijving: x.description ?? null, betaald_op: x.createdDateTime, terug_cent: terug, bijgewerkt_op: nu });
    }
  }
  await opslaan(sb, "tikkie_betalingen", betalingen, "betaling_token");

  // 3. Verzamelbetalingen (bundels): alleen met toestemming op de token
  let bundelStand = "";
  const bu = await alleBladzijden("/transactionbundles", "bundles", true);
  if (bu.status === 403) bundelStand = "geen toestemming";
  else if (bu.status !== 200) bundelStand = `fout ${bu.status}`;
  else {
    await opslaan(sb, "tikkie_bundels", bu.rijen.filter((b) => b?.bundleId).map((b) => ({ bundel_id: String(b.bundleId), org_id: org, referentie: b.reference ?? null, van: b.startDateTime ?? null, tot: b.endDateTime ?? null, bijgewerkt_op: nu })), "bundel_id");
    const { error: f2 } = await sb.rpc("tikkie_koppel_bundels", { p_org: org });
    bundelStand = f2 ? `fout bij koppelen: ${f2.message}`.slice(0, 120) : `ok: ${bu.rijen.length}`;
  }

  const status = `${verzoeken.length} Tikkies, ${betalingen.length} betalingen bijgewerkt${mislukt.length ? `, ${mislukt.length} niet op te halen` : ""}`;
  await sb.from("tikkie_instellingen").update({ laatste_sync: nu, status, bundels: bundelStand, ...(mislukt.length ? {} : { laatste_ok: nu }) }).eq("org_id", org);
  return { ok: mislukt.length === 0, verzoeken: verzoeken.length, betalingen_bijgewerkt: betalingen.length, opgehaald_voor: ophalen.length, mislukt: mislukt.length, bundels: bundelStand };
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Alleen POST" }, 405);
  try {
    const body = await req.json().catch(() => ({} as any));
    const jwt = (req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (!(await isIntern(jwt))) return json({ error: "Geen toegang" }, 401);
    if (!tikkieGekoppeld()) return json({ error: "Tikkie is niet gekoppeld" }, 500);
    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

    if (body?.actie === "status") {
      const vorm = (o: unknown) => o && typeof o === "object" ? Object.fromEntries(Object.entries(o as Record<string, unknown>).map(([k, w]) => [k, Array.isArray(w) ? `lijst(${w.length})` : w === null ? "null" : typeof w])) : typeof o;
      const vr = await tikkieHaal("/paymentrequests?pageNumber=0&pageSize=5");
      const bu = await tikkieHaal("/transactionbundles?pageNumber=0&pageSize=5", true);
      const b0 = bu.j?.bundles?.[0];
      return json({ betaalverzoeken: { status: vr.status, fouten: vr.fouten, totaal: vr.j?.totalElementCount ?? null, velden: vorm(vr.j?.paymentRequests?.[0]) },
        bundels: { status: bu.status, fouten: bu.fouten, totaal: bu.j?.totalElementCount ?? null, velden: vorm(b0), bestandssoorten: (b0?.files || []).map((f: any) => f?.type), van_tot: b0 ? [b0.startDateTime, b0.endDateTime] : null } });
    }
    if (body?.actie === "sync") {
      const { data: inst, error } = await sb.from("tikkie_instellingen").select("org_id, actief").eq("actief", true);
      if (error) throw new Error(`Database: ${error.message}`);
      if (!inst?.length) return json({ ok: true, melding: "Geen organisatie ingesteld" });
      try { return json(await sync(sb, inst[0].org_id)); }
      catch (e) {
        const status = `Fout: ${String((e as Error)?.message || e).slice(0, 180)}`;
        await sb.from("tikkie_instellingen").update({ laatste_sync: new Date().toISOString(), status }).eq("org_id", inst[0].org_id);
        return json({ ok: false, status }, 502);
      }
    }
    return json({ error: "Onbekende actie" }, 400);
  } catch (e) {
    console.error("tikkie-afstemming", (e as Error)?.message || e);
    return json({ error: (e as Error)?.message || "Onbekende fout" }, 502);
  }
});
