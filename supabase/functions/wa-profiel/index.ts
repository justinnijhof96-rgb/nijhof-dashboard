// wa-profiel: klantgegevens uit WhatsApp automatisch in de klantenlijst (public.klanten).
// Elke 5 minuten via cron: per gesprek met nieuwe klantberichten de gegevens uitlezen en opslaan via wa_profiel_opslaan.
// Leest alleen; stuurt nooit iets naar klanten. Alleen aan te roepen met de service-sleutel.
//   { actie: "lees", max? }                    gewone ronde
//   { actie: "proef", berichten: [{richting, tekst}] }  uitlezen zonder iets op te slaan
import { createClient } from "jsr:@supabase/supabase-js@2";
import { logApi } from "../_shared/api-gebruik.ts";
import { type Bericht, controleer, type Gegevens, gesprekTekst, heeftIets, jsonUit, kanGegevensBevatten, LEEG, VRAAG } from "./kern.ts";

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });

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

async function lees(berichten: Bericht[]): Promise<Gegevens> {
  if (!kanGegevensBevatten(berichten)) return { ...LEEG };
  const sleutel = Deno.env.get("ANTHROPIC_API_KEY");
  if (!sleutel) throw new Error("Geen AI-sleutel ingesteld");
  const model = Deno.env.get("WA_PROFIEL_MODEL") || "claude-haiku-5-5";
  const roep = (extra: Record<string, unknown>) => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: { "x-api-key": sleutel, "anthropic-version": "2023-06-01", "content-type": "application/json" },
    body: JSON.stringify({ model, max_tokens: 400, system: VRAAG, messages: [{ role: "user", content: `<gesprek>\n${gesprekTekst(berichten)}\n</gesprek>` }], ...extra }),
  });
  let r = await roep({ thinking: { type: "disabled" } });
  if (r.status === 400) r = await roep({});
  if (!r.ok) throw new Error(`AI-fout ${r.status}: ${(await r.text()).slice(0, 200)}`);
  const j = await r.json();
  await logApi({ bron: "wa-profiel", provider: "anthropic", model: j.model || model, usage: j.usage });
  // deno-lint-ignore no-explicit-any
  const ruw = jsonUit((j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join(""));
  if (!ruw) throw new Error(`AI gaf geen bruikbaar antwoord (stop: ${j.stop_reason || "?"})`);
  return controleer(ruw, berichten);
}

Deno.serve(async (req: Request) => {
  if (req.method !== "POST") return json({ error: "Alleen POST" }, 405);
  try {
    if (!(await isIntern((req.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "").trim()))) return json({ error: "Geen toegang" }, 401);
    // deno-lint-ignore no-explicit-any
    const body = await req.json().catch(() => ({} as any));
    if (body?.actie === "proef" && Array.isArray(body.berichten)) return json({ gevonden: await lees(body.berichten.slice(0, 60)) });

    const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const { data: gesprekken, error } = await sb.rpc("wa_profielen_te_lezen", { p_limit: Math.min(Number(body?.max) || 10, 20) });
    if (error) throw new Error(error.message);
    const uit: Record<string, number> = { bekeken: 0, nieuw: 0, aangevuld: 0, ongewijzigd: 0, fouten: 0 };
    for (const g of gesprekken || []) {
      uit.bekeken++;
      try {
        const { data: b, error: bf } = await sb.from("wa_berichten").select("richting, tekst, type, aangemaakt_op")
          .eq("gesprek_id", g.gesprek_id).neq("type", "tool").lte("aangemaakt_op", g.tot).order("aangemaakt_op", { ascending: false }).limit(40);
        if (bf) throw new Error(bf.message);
        const gevonden = await lees(((b || []) as Bericht[]).reverse());
        const { data: res, error: of } = await sb.rpc("wa_profiel_opslaan", { p_gesprek: g.gesprek_id, p_tot: g.tot, p: heeftIets(gevonden) ? gevonden : {} });
        if (of) throw new Error(of.message);
        uit[String(res?.uitkomst || "ongewijzigd")] = (uit[String(res?.uitkomst || "ongewijzigd")] || 0) + 1;
      } catch (e) {
        uit.fouten++;
        const fout = String((e as Error)?.message || e).slice(0, 300);
        console.error("wa-profiel", g.gesprek_id, fout);
        await sb.rpc("wa_profiel_fout", { p_gesprek: g.gesprek_id, p_fout: fout });
      }
    }
    return json({ ok: true, ...uit });
  } catch (e) {
    console.error("wa-profiel:", e);
    return json({ error: String((e as Error)?.message || e).slice(0, 300) }, 500);
  }
});
