// Aanroepen van de Tikkie-koppeling (ABN AMRO Tikkie API v2) voor tikkie-afstemming. Alleen lezen (GET).
// Sleutels staan in Supabase → Edge Functions → Secrets: TIKKIE_API_KEY en TIKKIE_APP_TOKEN (zelfde als maak-tikkie).
// Voor de verzamelbetalingen (bundels) mag een aparte token met die toestemming in TIKKIE_BUNDEL_TOKEN staan.
export type TikkieAntwoord = { status: number; j: any; fouten: string[] };
export function tikkieGekoppeld(): boolean {
  return !!Deno.env.get("TIKKIE_API_KEY") && !!Deno.env.get("TIKKIE_APP_TOKEN");
}
export async function tikkieHaal(pad: string, bundel = false): Promise<TikkieAntwoord> {
  const sandbox = (Deno.env.get("TIKKIE_SANDBOX") || "").toLowerCase() === "true";
  const basis = sandbox ? "https://api-sandbox.abnamro.com/v2/tikkie" : "https://api.abnamro.com/v2/tikkie";
  const kop = new Headers();
  kop.set("API-Key", Deno.env.get("TIKKIE_API_KEY") || "");
  kop.set("X-App-Token", (bundel && Deno.env.get("TIKKIE_BUNDEL_TOKEN")) || Deno.env.get("TIKKIE_APP_TOKEN") || "");
  const r = await fetch(basis + pad, { headers: kop });
  const t = await r.text();
  let j: any = null;
  try { j = JSON.parse(t); } catch { /* geen json */ }
  const fouten = Array.isArray(j?.errors) ? j.errors.map((e: any) => `${e?.code}: ${e?.message}`).slice(0, 3) : (r.ok ? [] : [t.slice(0, 200)]);
  return { status: r.status, j, fouten };
}
