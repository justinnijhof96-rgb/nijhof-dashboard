// Het eigenlijke werk van haal-facturen, los van database, opslag, sleutels en AI: die krijgt het aangereikt (Deps).
// Zo is de hele gang van zaken te testen tegen een nagebootste mailserver.
import type { Imap } from "./imap.ts";
import { examineInfo, fetchRegel, imapDatum, leesMail, type netjesFactuur, pdfBijlagen, sha256hex, zoekUids } from "./mail.ts";

export type Postvak = { adres: string; org_id: string; geheim: string; actief: boolean; afzender_app: boolean; uidvalidity: number | null; laatste_uid: number | null; gestart_op: string | null; fouten_op_rij: number };
export type Uitgelezen = ReturnType<typeof netjesFactuur> & { bron?: unknown };
export type Grenzen = { maxMail: number; maxPdf: number; maxPdfsPerMail: number; mailsPerRonde: number };
export type Deps = {
  open: (ms: number) => Promise<Imap>;                                  // verbonden met de mailserver, nog niet ingelogd
  wachtwoord: (naam: string) => string | undefined;                     // uit de secrets
  bestaat: (org: string, sha: string) => Promise<boolean>;              // is deze pdf al eens beoordeeld?
  bewaarPdf: (pad: string, data: Uint8Array) => Promise<void>;
  bewaarRij: (rij: Record<string, unknown>) => Promise<void>;
  zetPostvak: (adres: string, v: Record<string, unknown>) => Promise<void>;
  leesFactuur: (pdf: Uint8Array) => Promise<Uitgelezen>;
  nu: () => number;
  vandaag: () => string;                                                // JJJJ-MM-DD, Nederlandse tijd
};

// ── Eén mail verwerken: pdf-bijlagen beoordelen en facturen opslaan ─────────────────────────────────────
const MAANDEN_NL = ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"];
function datumVoluit(iso: string): string {   // 2027-01-01 → 1 januari 2027
  const [j, m, dag] = iso.split("-").map(Number);
  return `${dag} ${MAANDEN_NL[m - 1]} ${j}`;
}

export async function verwerkMail(d: Deps, pv: Postvak, raw: Uint8Array, eigen: Set<string>, g: Grenzen) {
  const tel = { facturen: 0, overig: 0, dubbel: 0, eigen: 0 };
  const mail = await leesMail(raw);
  if (mail.van && eigen.has(mail.van)) { tel.eigen = 1; return tel; }   // mail die de app zelf verstuurt (eigen facturen, inkoopbonnen)
  const { goed, teGroot } = pdfBijlagen(mail, g.maxPdf, g.maxPdfsPerMail);
  tel.overig += teGroot;
  for (const b of goed) {
    const sha = await sha256hex(b.data);
    if (await d.bestaat(pv.org_id, sha)) { tel.dubbel++; continue; }
    const uit = await d.leesFactuur(b.data);
    const id = "f-" + sha.slice(0, 20);
    let pad: string | null = null;
    if (uit.soort === "factuur") {
      const dag = uit.datum || (mail.datum ? mail.datum.slice(0, 10) : d.vandaag());
      pad = `${pv.org_id}/facturen/${dag}-${id}.pdf`;
      await d.bewaarPdf(pad, b.data);
    }
    await d.bewaarRij({
      id, org_id: pv.org_id, bron: "mail", postvak: pv.adres, afzender: mail.van, afzender_naam: mail.vanNaam, onderwerp: mail.onderwerp,
      ontvangen_op: mail.datum, message_id: mail.messageId, bijlage: b.naam, pdf_sha256: sha, pdf_pad: pad, soort: uit.soort, reden: uit.reden || null,
      leverancier: uit.leverancier, factuurnummer: uit.factuurnummer, datum: uit.datum, vervaldatum: uit.vervaldatum, bedrag: uit.totaal,
      btw_21: uit.btw_21, btw_9: uit.btw_9, omschrijving: uit.omschrijving, categorie: uit.categorie, uitgelezen: uit,
    });
    if (uit.soort === "factuur") tel.facturen++; else tel.overig++;
  }
  return tel;
}

// ── Eén postvak: nieuwe mail sinds de vorige keer ───────────────────────────────────────────────────────
export async function haalPostvak(d: Deps, pv: Postvak, eigen: Set<string>, tot: number, g: Grenzen) {
  const tijd = () => new Date(d.nu()).toISOString();
  const zet = (v: Record<string, unknown>) => d.zetPostvak(pv.adres, { laatste_run: tijd(), ...v });
  // Startdatum in de toekomst (bijvoorbeeld 1 januari): tot die dag gebeurt er niets, ook geen inlog.
  // Op de startdag zelf begint het ophalen bij de mail van die dag (zie "Eerste keer" hieronder).
  if (pv.laatste_uid === null && pv.gestart_op && d.vandaag() < pv.gestart_op) {
    const status = `Start op ${datumVoluit(pv.gestart_op)}`;
    await zet({ status });
    return { adres: pv.adres, ok: true, status, meer: false };
  }
  const wachtwoord = d.wachtwoord(pv.geheim);
  if (!wachtwoord) { await zet({ status: "Wacht op wachtwoord" }); return { adres: pv.adres, ok: false, status: "Wacht op wachtwoord", meer: false }; }

  const imap = await d.open(Math.max(5000, tot - d.nu() + 10_000));
  try {
    const login = await imap.login(pv.adres, wachtwoord);
    if (!login.ok) {
      const n = pv.fouten_op_rij + 1, pauze = n >= 3;
      const status = pauze ? "Inloggen 3 keer mislukt: gepauzeerd. Controleer het wachtwoord." : "Inloggen mislukt. Controleer het wachtwoord.";
      await zet({ status, fouten_op_rij: n, actief: !pauze });
      return { adres: pv.adres, ok: false, status, meer: false };
    }
    const ex = await imap.cmd("EXAMINE INBOX");   // EXAMINE = alleen lezen
    if (!ex.ok) throw new Error("Postvak IN kon niet worden geopend");
    const info = examineInfo([...ex.regels, ex.status]);

    // Eerste keer (of het postvak is opnieuw opgebouwd): beginnen bij de mail van vandaag, niet bij het hele archief.
    let vanaf = pv.laatste_uid, gestart = pv.gestart_op;
    if (vanaf === null || (pv.uidvalidity !== null && info.uidvalidity !== null && Number(pv.uidvalidity) !== info.uidvalidity)) {
      gestart = gestart || d.vandaag();
      const z = await imap.cmd(`UID SEARCH SINCE ${imapDatum(vanaf === null ? gestart : d.vandaag())}`);
      const uids = zoekUids(z.regels);
      vanaf = uids.length ? uids[0] - 1 : Math.max(0, (info.uidnext ?? 1) - 1);
    }
    vanaf = Number(vanaf);

    const tel = { bekeken: 0, facturen: 0, overig: 0, dubbel: 0, eigen: 0 };
    let hoogste = vanaf, meer = false, fout = "";
    if ((info.exists ?? 1) > 0) {
      const f = await imap.cmd(`UID FETCH ${vanaf + 1}:* (UID RFC822.SIZE BODYSTRUCTURE)`);
      const nieuw = f.regels.map(fetchRegel).filter((r): r is NonNullable<ReturnType<typeof fetchRegel>> => !!r && r.uid > vanaf).sort((a, b) => a.uid - b.uid);
      let gedaan = 0;
      for (const r of nieuw) {
        tel.bekeken++;
        if (!r.kandidaat || r.grootte > g.maxMail) { hoogste = r.uid; continue; }
        if (gedaan >= g.mailsPerRonde || d.nu() > tot) { meer = true; tel.bekeken--; break; }
        try {
          const m = await imap.cmd(`UID FETCH ${r.uid} (BODY.PEEK[])`);   // PEEK: de mail blijft ongelezen
          if (!m.ok || !m.stukken.length) throw new Error("Mail kon niet worden opgehaald");
          const t = await verwerkMail(d, pv, m.stukken[0], eigen, g);
          tel.facturen += t.facturen; tel.overig += t.overig; tel.dubbel += t.dubbel; tel.eigen += t.eigen;
          hoogste = r.uid; gedaan++;
        } catch (e) {
          // Niet verder dan deze mail: de volgende ronde probeert hem opnieuw. Blijft hij mislukken, dan slaan we hem na drie keer over.
          fout = String((e as Error)?.message || e).slice(0, 160);
          if (pv.fouten_op_rij + 1 >= 3) { hoogste = r.uid; fout = `Eén mail overgeslagen na 3 pogingen (${fout})`; }
          tel.bekeken--;
          break;
        }
      }
    }
    const delen = [tel.bekeken ? `${tel.bekeken} nieuwe ${tel.bekeken === 1 ? "mail" : "mails"} bekeken` : "Geen nieuwe mail"];
    if (tel.facturen) delen.push(`${tel.facturen} ${tel.facturen === 1 ? "factuur" : "facturen"} ingeladen`);
    if (tel.overig) delen.push(`${tel.overig} bijlage${tel.overig === 1 ? "" : "n"} overgeslagen`);
    if (meer) delen.push("er staat nog mail te wachten");
    const status = fout ? `Fout: ${fout}` : delen.join(", ");
    const overgeslagenNa3 = fout.startsWith("Eén mail overgeslagen");
    await zet({ status, uidvalidity: info.uidvalidity, laatste_uid: hoogste, gestart_op: gestart, actief: true,
      fouten_op_rij: fout && !overgeslagenNa3 ? pv.fouten_op_rij + 1 : 0, ...(fout ? {} : { laatste_ok: tijd() }) });
    return { adres: pv.adres, ok: !fout, status, meer, ...tel };
  } finally {
    await imap.sluit();
  }
}
