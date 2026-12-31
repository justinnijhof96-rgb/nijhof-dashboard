// Eén pdf laten uitlezen voor haal-facturen: de AI-aanroep, vastgelegd in growth.api_gebruik (bron 'haal-facturen').
// Goedkoopste model dat pdf leest, zonder nadenkstap. De vraag en het netjes maken van het antwoord staan in mail.ts.
import { logApi } from "../_shared/api-gebruik.ts";
import { b64, jsonUit, netjesFactuur, vraag } from "./mail.ts";

export function vandaagNL(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Amsterdam" }).format(new Date());
}

// ── Eén pdf laten uitlezen ──────────────────────────────────────────────────────────────────────────────
export async function leesFactuur(pdf: Uint8Array) {
  const aiSleutel = Deno.env.get("ANTHROPIC_API_KEY");
  if (!aiSleutel) throw new Error("Geen AI-sleutel ingesteld in Supabase secrets");
  const vandaag = vandaagNL();
  let model = Deno.env.get("FACTUUR_MODEL") || Deno.env.get("BON_MODEL") || "claude-haiku-5-5";
  const content = [{ type: "document", source: { type: "base64", media_type: "application/pdf", data: b64(pdf) } }, { type: "text", text: "Beoordeel deze bijlage." }];
  const kop = { "x-api-key": aiSleutel, "anthropic-version": "2023-06-01", "content-type": "application/json" };
  const roep = (extra: Record<string, unknown>) => fetch("https://api.anthropic.com/v1/messages", {
    method: "POST", headers: kop,
    body: JSON.stringify({ model, max_tokens: 1024, system: vraag(vandaag), messages: [{ role: "user", content }], ...extra }),
  });
  // Nadenken uit: voor uitlezen niet nodig en het is het grootste deel van de uitvoerkosten. Weigert het model dat, dan één keer zonder.
  let r = await roep({ thinking: { type: "disabled" } });
  if (r.status === 400) r = await roep({});
  if (!r.ok) throw new Error(`AI-fout ${r.status}: ${(await r.text()).slice(0, 300)}`);
  const j = await r.json();
  model = j.model || model;
  await logApi({ bron: "haal-facturen", provider: "anthropic", model, usage: j.usage });
  // deno-lint-ignore no-explicit-any
  const ruw = (j.content || []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("").trim();
  const p = jsonUit(ruw);
  if (!p) throw new Error(`AI gaf geen bruikbaar antwoord (stop: ${j.stop_reason || "?"}): ${ruw.slice(0, 160)}`);
  return { ...netjesFactuur(p, vandaag), bron: { model, tokens_in: j.usage?.input_tokens ?? null, tokens_uit: j.usage?.output_tokens ?? null } };
}
