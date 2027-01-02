// supabase/functions/verstuur-dossier/index.ts
// Stuurt de boekhouder een mail met een link naar het dossier (ZIP) van een vastgesteld kwartaal.
// Aangeroepen vanuit financieel.html (Kwartaal afsluiten). De ZIP staat al in de afgeschermde map 'boekhouding'.
// Verwachte fouten komen terug als { ok:false, fout:'...' } met status 200, zodat de pagina de tekst kan tonen.
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.58.0";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const MAANDEN = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
const GELDIG_DAGEN = 30;
const antwoord = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });
const esc = (s: unknown) =>
  String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const grootte = (b: number) => (b > 1048576 ? (b / 1048576).toFixed(1).replace(".", ",") + " MB" : Math.max(1, Math.round(b / 1024)) + " kB");

function mail(maandNaam: string, orgNaam: string, link: string, bytes: number, verkopen: number, stukken: number) {
  const tekst = `Beste boekhouder,

Hierbij het dossier van ${maandNaam} van ${orgNaam}.

Download het dossier (ZIP, ${grootte(bytes)}):
${link}

De link werkt ${GELDIG_DAGEN} dagen.

In het dossier:
- 00 Overzicht (PDF): totalen van het kwartaal en de aandachtspunten
- 01 Administratie (Excel): alle regels, met de kolommen voor inkoop, kosten en marge
- 1 Kostenbonnen en facturen
- 2 Inkoopbonnen meubels, met de foto van het inkoopbewijs
- 3 Verkoopfacturen
- 4 Margebladen: per verkocht tweedehands meubel de inkoop, de verkoop en de btw over de marge

Dit kwartaal: ${verkopen} ${verkopen === 1 ? "verkoop" : "verkopen"} en ${stukken} ${stukken === 1 ? "bon of factuur" : "bonnen en facturen"}.

Vragen? Antwoord gerust op deze mail.

Groet,
Justin en Jon Nijhof
Nijhof Brothers Furniture`;
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8"><title>Dossier ${esc(maandNaam)}</title></head>
<body style="font-family:Arial,sans-serif;color:#242424;background:#f4f4f2;padding:20px;margin:0">
<table width="100%" style="max-width:600px;margin:0 auto;background:#fff;border-radius:10px;overflow:hidden;border-collapse:collapse">
  <tr><td style="height:5px;background:#E87722;font-size:0;line-height:0">&nbsp;</td></tr>
  <tr><td style="padding:26px 28px 6px">
    <div style="color:#E87722;font-size:13px;font-weight:bold;letter-spacing:1px">NIJHOF BROTHERS</div>
    <h1 style="margin:10px 0 4px;font-size:21px;color:#242424">Dossier ${esc(maandNaam)}</h1>
    <p style="margin:0 0 18px;font-size:14px;color:#64748B">Administratie van ${esc(orgNaam)}</p>
    <p style="margin:0 0 18px;font-size:14px;line-height:1.5">Beste boekhouder,<br><br>Hierbij het dossier van ${esc(maandNaam)}: ${verkopen} ${verkopen === 1 ? "verkoop" : "verkopen"} en ${stukken} ${stukken === 1 ? "bon of factuur" : "bonnen en facturen"}.</p>
    <p style="margin:0 0 8px"><a href="${esc(link)}" style="display:inline-block;background:#E87722;color:#fff;text-decoration:none;font-weight:bold;font-size:15px;padding:13px 22px;border-radius:8px">Dossier downloaden</a></p>
    <p style="margin:0 0 20px;font-size:12px;color:#64748B">ZIP-bestand, ${esc(grootte(bytes))}. De link werkt ${GELDIG_DAGEN} dagen.</p>
    <table style="width:100%;border-collapse:collapse;font-size:13px;line-height:1.45">
      <tr><td style="padding:7px 0;border-top:1px solid #eee;width:44%;font-weight:bold">00 Overzicht (PDF)</td><td style="padding:7px 0;border-top:1px solid #eee;color:#475569">Totalen van het kwartaal en de aandachtspunten</td></tr>
      <tr><td style="padding:7px 0;border-top:1px solid #eee;font-weight:bold">01 Administratie (Excel)</td><td style="padding:7px 0;border-top:1px solid #eee;color:#475569">Alle regels, met de kolommen voor inkoop, kosten en marge</td></tr>
      <tr><td style="padding:7px 0;border-top:1px solid #eee;font-weight:bold">1 Kostenbonnen en facturen</td><td style="padding:7px 0;border-top:1px solid #eee;color:#475569">De bon of factuur als PDF</td></tr>
      <tr><td style="padding:7px 0;border-top:1px solid #eee;font-weight:bold">2 Inkoopbonnen meubels</td><td style="padding:7px 0;border-top:1px solid #eee;color:#475569">Met de foto van het inkoopbewijs</td></tr>
      <tr><td style="padding:7px 0;border-top:1px solid #eee;font-weight:bold">3 Verkoopfacturen</td><td style="padding:7px 0;border-top:1px solid #eee;color:#475569">De factuur die de klant kreeg</td></tr>
      <tr><td style="padding:7px 0;border-top:1px solid #eee;font-weight:bold">4 Margebladen</td><td style="padding:7px 0;border-top:1px solid #eee;color:#475569">Per verkocht tweedehands meubel: inkoop, verkoop en btw over de marge</td></tr>
    </table>
    <p style="margin:20px 0 24px;font-size:14px;line-height:1.5">Vragen? Antwoord gerust op deze mail.<br><br>Groet,<br><strong>Justin en Jon Nijhof</strong></p>
  </td></tr>
  <tr><td style="background:#f9fafb;padding:14px 28px;border-top:1px solid #e5e7eb;color:#9ca3af;font-size:11px;text-align:center">Nijhof Brothers Furniture · Dovenetel 9, 7322 DM Apeldoorn · KvK 98613782 · btw NL868569215B01</td></tr>
</table></body></html>`;
  return { tekst, html };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return antwoord({ ok: false, fout: "Alleen POST." }, 405);
  try {
    const auth = req.headers.get("Authorization") || "";
    const body = await req.json().catch(() => ({}));
    const maand = String(body?.maand || "");
    if (!/^\d{4}-(01|04|07|10)-01$/.test(maand)) return antwoord({ ok: false, fout: "Het kwartaal is niet goed doorgegeven." });

    const url = Deno.env.get("SUPABASE_URL")!;
    // Als de ingelogde gebruiker: alleen wat die gebruiker zelf mag zien.
    const gebruiker = createClient(url, Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: j, error } = await gebruiker.rpc("fin_maand", { p_maand: maand });
    if (error || !j) return antwoord({ ok: false, fout: "Je hebt geen toegang tot deze administratie." });
    const a = j.afsluiting, org = j.org || {};
    if (!a || !["vastgesteld", "verstuurd"].includes(a.status) || !a.zip_pad) return antwoord({ ok: false, fout: "Er is nog geen dossier voor dit kwartaal om te versturen." });
    const naar = String(org.boekhouder || "").trim();
    if (!naar) return antwoord({ ok: false, fout: "Het e-mailadres van de boekhouder is nog niet ingevuld." });
    if (!String(a.zip_pad).startsWith(String(org.id) + "/")) return antwoord({ ok: false, fout: "Het dossier staat niet in de map van deze administratie." });

    const [jaar, mnd] = maand.split("-").map(Number);
    const kwartaal = Math.floor((mnd - 1) / 3) + 1;
    const maandNaam = "kwartaal " + kwartaal + " " + jaar;
    const bestandsnaam = `Dossier ${jaar}-K${kwartaal} ${String(org.naam || "Nijhof Brothers").replace(/[^\w .-]/g, "")}.zip`;
    // De downloadlink maken kan alleen met de dienstsleutel; de toegang is hierboven al gecontroleerd.
    const dienst = createClient(url, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });
    const { data: s, error: sErr } = await dienst.storage.from("boekhouding").createSignedUrl(a.zip_pad, GELDIG_DAGEN * 86400, { download: bestandsnaam });
    if (sErr || !s?.signedUrl) return antwoord({ ok: false, fout: "De downloadlink kon niet worden gemaakt." });

    const snap = a.snapshot || {};
    const verkopen = (snap.verkopen || []).filter((v: any) => v.soort === "verkoop").length;
    const stukken = (snap.kosten || []).length;
    const m = mail(maandNaam, String(org.naam || "Nijhof Brothers"), s.signedUrl, Number(a.zip_bytes) || 0, verkopen, stukken);
    const onderwerp = `Dossier ${maandNaam} · ${org.naam || "Nijhof Brothers"}`;
    if (body?.proef === true) return antwoord({ ok: true, proef: true, naar, onderwerp, tekst: m.tekst.replace(s.signedUrl, "[link]") });

    const sleutel = Deno.env.get("RESEND_API_KEY");
    if (!sleutel) return antwoord({ ok: false, fout: "De mailkoppeling is niet ingesteld." });
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${sleutel}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        from: "Nijhof Brothers Furniture <invoice@nijhofbrothers.nl>",
        to: [naar],
        cc: ["invoice@nijhofbrothers.nl"],
        reply_to: "info@nijhofbrothers.nl",
        subject: onderwerp,
        html: m.html,
        text: m.tekst,
      }),
    });
    const uit = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error("Resend fout:", uit);
      return antwoord({ ok: false, fout: "De mail kon niet worden verstuurd. Probeer het opnieuw." });
    }
    const { error: vErr } = await gebruiker.rpc("fin_maand_verstuurd", { p_maand: maand, p_naar: naar });
    if (vErr) console.error("fin_maand_verstuurd:", vErr);
    return antwoord({ ok: true, naar, mail_id: uit.id });
  } catch (e) {
    console.error("verstuur-dossier:", e);
    return antwoord({ ok: false, fout: "Er ging iets mis bij het versturen. Probeer het opnieuw." });
  }
});
