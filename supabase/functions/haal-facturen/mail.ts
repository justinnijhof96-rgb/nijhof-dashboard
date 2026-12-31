// Losse, testbare stukken van haal-facturen: antwoorden van de mailserver lezen, een mail uit elkaar halen,
// pdf-bijlagen kiezen en het antwoord van het uitlezen netjes maken. Geen toegang tot database of sleutels hier.
import PostalMime from "npm:postal-mime@4.3.1";

export type Bijlage = { naam: string; type: string; data: Uint8Array };
export type Mail = { van: string; vanNaam: string; onderwerp: string; datum: string | null; messageId: string; bijlagen: Bijlage[] };

// ── Antwoorden van de mailserver ────────────────────────────────────────────────────────────────────────
// "* 3 EXISTS", "* OK [UIDVALIDITY 17] ...", "* OK [UIDNEXT 421] ..."
export function examineInfo(regels: string[]): { exists: number | null; uidvalidity: number | null; uidnext: number | null } {
  const zoek = (re: RegExp) => { for (const r of regels) { const m = re.exec(r); if (m) return Number(m[1]); } return null; };
  return { exists: zoek(/^\* (\d+) EXISTS/i), uidvalidity: zoek(/\[UIDVALIDITY (\d+)\]/i), uidnext: zoek(/\[UIDNEXT (\d+)\]/i) };
}
// "* SEARCH 4 9 12" (mag over meer regels verdeeld zijn, of leeg zijn)
export function zoekUids(regels: string[]): number[] {
  const uit: number[] = [];
  for (const r of regels) { const m = /^\* SEARCH\b(.*)$/i.exec(r); if (m) for (const x of m[1].trim().split(/\s+/)) if (/^\d+$/.test(x)) uit.push(Number(x)); }
  return uit.sort((a, b) => a - b);
}
// Kan er een pdf in zitten? We kijken naar de opbouw van de mail (BODYSTRUCTURE) zonder hem te downloaden.
// Ruim genomen: liever een mail te veel bekijken dan een factuur missen.
export function kandidaatUitStructuur(structuur: string): boolean {
  return /"application"\s+"(pdf|x-pdf|octet-stream)"/i.test(structuur) || /\.pdf\b/i.test(structuur) || /"message"\s+"rfc822"/i.test(structuur)
    || /\{#\d+\}/.test(structuur);   // bestandsnaam als los blok meegestuurd: niet te beoordelen, dus bekijken
}
// "* 12 FETCH (UID 345 RFC822.SIZE 20480 BODYSTRUCTURE (...))"
export function fetchRegel(r: string): { uid: number; grootte: number; kandidaat: boolean } | null {
  if (!/^\* \d+ FETCH \(/i.test(r)) return null;
  const uid = /\bUID (\d+)/i.exec(r), grootte = /\bRFC822\.SIZE (\d+)/i.exec(r);
  if (!uid) return null;
  const s = r.search(/\bBODYSTRUCTURE\b/i);
  return { uid: Number(uid[1]), grootte: grootte ? Number(grootte[1]) : 0, kandidaat: s < 0 ? true : kandidaatUitStructuur(r.slice(s)) };
}
const MAANDEN = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export function imapDatum(iso: string): string {   // 2027-01-01 → 1-Jan-2027
  const [j, m, d] = iso.split("-").map(Number);
  return `${d}-${MAANDEN[m - 1]}-${j}`;
}

// ── Een mail uit elkaar halen ───────────────────────────────────────────────────────────────────────────
export function isPdf(b: Uint8Array): boolean {   // echte pdf's beginnen (bijna) vooraan met %PDF-
  const n = Math.min(b.length - 4, 1024);
  for (let i = 0; i < n; i++) if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46 && b[i + 4] === 0x2d) return true;
  return false;
}
function naarBytes(c: unknown): Uint8Array {
  if (c instanceof Uint8Array) return c;
  if (c instanceof ArrayBuffer) return new Uint8Array(c);
  if (typeof c === "string") return new TextEncoder().encode(c);
  return new Uint8Array(0);
}
export async function leesMail(raw: Uint8Array, diepte = 0): Promise<Mail> {
  // deno-lint-ignore no-explicit-any
  const e: any = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const bijlagen: Bijlage[] = [];
  for (const a of e.attachments || []) {
    const data = naarBytes(a.content);
    const type = String(a.mimeType || "").toLowerCase();
    // Doorgestuurde mail als bijlage: de pdf's daarin tellen ook mee (één laag diep is genoeg).
    if (type === "message/rfc822" && diepte < 2) {
      try { bijlagen.push(...(await leesMail(data, diepte + 1)).bijlagen); } catch { /* onleesbaar: overslaan */ }
      continue;
    }
    bijlagen.push({ naam: String(a.filename || "").slice(0, 200), type, data });
  }
  return {
    van: String(e.from?.address || "").trim().toLowerCase(),
    vanNaam: String(e.from?.name || "").trim().slice(0, 120),
    onderwerp: String(e.subject || "").replace(/\s+/g, " ").trim().slice(0, 300),
    datum: e.date && !Number.isNaN(Date.parse(e.date)) ? new Date(e.date).toISOString() : null,
    messageId: String(e.messageId || "").trim().slice(0, 300),
    bijlagen,
  };
}
// De pdf-bijlagen van een mail: echte pdf's (aan de inhoud gecontroleerd), niet te groot, hooguit `max` stuks.
export function pdfBijlagen(m: Mail, maxBytes: number, max: number): { goed: Bijlage[]; teGroot: number } {
  const goed: Bijlage[] = []; let teGroot = 0;
  for (const b of m.bijlagen) {
    if (!isPdf(b.data)) continue;
    if (b.data.length > maxBytes) { teGroot++; continue; }
    if (goed.length < max) goed.push(b);
  }
  return { goed, teGroot };
}
export async function sha256hex(b: Uint8Array): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", b as unknown as BufferSource));
  return [...h].map((x) => x.toString(16).padStart(2, "0")).join("");
}
export function b64(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

// ── Uitlezen van een factuur: vraag en nette waarden ────────────────────────────────────────────────────
// Dezelfde soorten kosten als bij de bonnetjes in de verkoop-app, aangevuld met wat alleen op facturen voorkomt.
export const CATEGORIEEN = ["Inkoop meubels", "Brandstof", "Voertuig", "Transport & bezorging", "Eten & drinken", "Materiaal & gereedschap", "Schoonmaak",
  "Verpakking & verzending", "Marketing & advertenties", "Kantoor & software", "Huur & vaste lasten", "Bank & betaalkosten", "Inventaris", "Overig"];

export function vraag(vandaag: string): string {
  return `Je beoordeelt een pdf-bijlage uit de mail van meubelhandel Nijhof Brothers (Nijhof Brothers Furniture) uit Apeldoorn. Vandaag is ${vandaag}.
Neem alleen over wat in het document staat. Reken niets zelf uit en verzin niets.
- soort: "factuur" als dit een factuur, creditnota, kassabon of betaalbewijs van een ANDER bedrijf is voor iets wat Nijhof Brothers heeft gekocht of moet betalen. De naam Nijhof Brothers hoeft er niet op te staan: een kassabon of tankbon telt ook. In elk ander geval "overig": een document dat Nijhof Brothers zelf heeft gemaakt (eigen verkoopfactuur aan een klant, inkoopbon, contract), een offerte, orderbevestiging, pakbon, verzendlabel, herinnering zonder factuur, voorwaarden, brochure of iets anders.
- reden: bij "overig" in hooguit zes woorden wat het wel is ("eigen verkoopfactuur", "offerte", "pakbon"). Bij "factuur": "".
- leverancier: de naam van het bedrijf dat de factuur stuurt, kort. Niet te zien: "".
- factuurnummer: zoals het er staat. Niet te zien: "".
- datum: de factuurdatum als JJJJ-MM-DD. Nederlandse documenten schrijven dag-maand-jaar. Niet te zien: "".
- vervaldatum: de uiterste betaaldatum als JJJJ-MM-DD als die er staat, anders "".
- totaal: het totaal te betalen in euro's inclusief btw, als getal (1250.00). Bij een creditnota negatief. Niet te zien: null.
- btw_21: het btw-BEDRAG tegen 21% zoals het er staat (niet het bedrag waarover de btw is berekend). Staat de btw uitgesplitst maar is er niets tegen 21%, of is de btw verlegd of 0%: 0. Staat er geen btw-uitsplitsing: null.
- btw_9: hetzelfde voor het btw-bedrag tegen 9%.
- omschrijving: waar de factuur voor is, in hooguit zes woorden gewoon Nederlands ("Hoekbanken levering december", "Advertentiekosten Marktplaats").
- categorie: precies één waarde uit deze lijst, letterlijk overgenomen: ${CATEGORIEEN.join(" | ")}.
- twijfel: meestal een lege lijst. Zet er alleen een veld in dat je hebt ingevuld maar waar je echt aan twijfelt. Gebruik de namen soort, leverancier, factuurnummer, datum, totaal, btw.
Antwoord uitsluitend met JSON in dit formaat, zonder tekst eromheen:
{"soort":"","reden":"","leverancier":"","factuurnummer":"","datum":"","vervaldatum":"","totaal":null,"btw_21":null,"btw_9":null,"omschrijving":"","categorie":"","twijfel":[]}`;
}

const tekst = (v: unknown, max: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, max);
function bedrag(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : parseFloat(String(v).replace(/[^0-9.,-]/g, "").replace(/\.(?=\d{3}\b)/g, "").replace(",", "."));
  return Number.isFinite(n) && Math.abs(n) < 1_000_000 ? Math.round(n * 100) / 100 : null;
}
function datumOfLeeg(v: unknown): string | null {
  const s = tekst(v, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const d = new Date(s + "T12:00:00Z");
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s ? s : null;
}
const dagenTussen = (a: string, b: string) => Math.round((Date.parse(b + "T12:00:00Z") - Date.parse(a + "T12:00:00Z")) / 86400000);

// Het JSON-blok uit het antwoord, ook als er toch tekst omheen staat.
// deno-lint-ignore no-explicit-any
export function jsonUit(ruw: string): any | null {
  const eind = ruw.lastIndexOf("}");
  for (let a = ruw.indexOf("{"); a >= 0 && a < eind; a = ruw.indexOf("{", a + 1)) {
    try { const k = JSON.parse(ruw.slice(a, eind + 1)); if (k && typeof k === "object" && "soort" in k) return k; } catch { /* volgende accolade */ }
  }
  return null;
}
// deno-lint-ignore no-explicit-any
export function netjesFactuur(p: any, vandaag: string) {
  const namen = ["soort", "leverancier", "factuurnummer", "datum", "totaal", "btw"];
  const twijfel: string[] = Array.isArray(p.twijfel) ? [...new Set(p.twijfel.map((x: unknown) => String(x).toLowerCase()).filter((x: string) => namen.includes(x)))] as string[] : [];
  const zetTwijfel = (n: string) => { if (!twijfel.includes(n)) twijfel.push(n); };

  let soort: "factuur" | "overig" = String(p.soort).toLowerCase().trim() === "factuur" ? "factuur" : "overig";
  let reden = tekst(p.reden, 80);
  const leverancier = tekst(p.leverancier, 80);
  // Een document van Nijhof Brothers zelf is nooit een binnengekomen factuur, wat het antwoord ook zegt.
  if (soort === "factuur" && /nijhof\s*brothers/i.test(leverancier)) { soort = "overig"; reden = "eigen document"; }
  if (soort === "overig" && !reden) reden = "geen factuur";
  if (soort === "factuur") reden = "";

  const totaal = bedrag(p.totaal);
  let btw21 = bedrag(p.btw_21), btw9 = bedrag(p.btw_9);
  // Btw moet in het totaal passen (ook bij een creditnota, dan allebei negatief). Klopt dat niet, dan liever geen btw dan een verkeerde.
  if (btw21 !== null || btw9 !== null) {
    const h = Math.abs(btw21 ?? 0), l = Math.abs(btw9 ?? 0);
    if (totaal === null || h * (121 / 21) + l * (109 / 9) > Math.abs(totaal) + 0.06) { btw21 = null; btw9 = null; zetTwijfel("btw"); }
  }
  let datum = datumOfLeeg(p.datum);
  if (datum && (dagenTussen(vandaag, datum) > 31 || dagenTussen(datum, vandaag) > 3 * 366)) { datum = null; zetTwijfel("datum"); }
  let vervaldatum = datumOfLeeg(p.vervaldatum);
  if (vervaldatum && datum && dagenTussen(datum, vervaldatum) < 0) vervaldatum = null;
  if (vervaldatum && Math.abs(dagenTussen(vandaag, vervaldatum)) > 3 * 366) vervaldatum = null;
  const cat = tekst(p.categorie, 60);
  if (soort === "factuur" && totaal === null) zetTwijfel("totaal");
  return {
    soort, reden, leverancier, factuurnummer: tekst(p.factuurnummer, 60), datum, vervaldatum, totaal, btw_21: btw21, btw_9: btw9,
    omschrijving: tekst(p.omschrijving, 120), categorie: CATEGORIEEN.find((c) => c.toLowerCase() === cat.toLowerCase()) || "Overig", twijfel,
  };
}
