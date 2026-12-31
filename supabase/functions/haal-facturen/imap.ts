// Kleine IMAP-client voor haal-facturen: precies wat nodig is om een postvak alleen-lezen te bekijken.
// Geen afhankelijkheden, zodat hij los te testen is tegen een nagebootste mailserver.
function metTijd<T>(p: Promise<T>, ms: number, wat: string): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const klok = new Promise<never>((_, nee) => { t = setTimeout(() => nee(new Error(`IMAP: geen antwoord bij ${wat}`)), Math.max(1, ms)); });
  return Promise.race([p, klok]).finally(() => clearTimeout(t)) as Promise<T>;
}
export type Antwoord = { ok: boolean; status: string; regels: string[]; stukken: Uint8Array[] };
const latin1 = new TextDecoder("latin1");
const utf8 = new TextEncoder();

export class Imap {
  private conn!: Deno.Conn;
  private buf = new Uint8Array(0);
  private nr = 0;
  private einde = 0;
  static MAX_STUK = 26 * 1024 * 1024;

  static async open(host: string, port: number, ms: number, verbind?: () => Promise<Deno.Conn>): Promise<{ imap: Imap; groet: string }> {
    const imap = new Imap();
    imap.einde = Date.now() + ms;
    imap.conn = await metTijd(verbind ? verbind() : Deno.connectTls({ hostname: host, port }), Math.min(ms, 15000), "verbinden");
    const groet = await imap.regel();
    return { imap, groet };
  }
  private async lees(doel: Uint8Array): Promise<number> {
    const over = this.einde - Date.now();
    if (over <= 0) throw new Error("IMAP: tijd om");
    const k = await metTijd(this.conn.read(doel), over, "lezen");
    if (k === null) throw new Error("IMAP: verbinding gesloten");
    return k;
  }
  private async regel(): Promise<string> {
    for (;;) {
      for (let i = 0; i + 1 < this.buf.length; i++) {
        if (this.buf[i] === 13 && this.buf[i + 1] === 10) {
          const r = latin1.decode(this.buf.subarray(0, i));
          this.buf = this.buf.subarray(i + 2);
          return r;
        }
      }
      if (this.buf.length > 4 * 1024 * 1024) throw new Error("IMAP: regel te lang");
      const stuk = new Uint8Array(32768);
      const k = await this.lees(stuk);
      const nieuw = new Uint8Array(this.buf.length + k);
      nieuw.set(this.buf); nieuw.set(stuk.subarray(0, k), this.buf.length);
      this.buf = nieuw;
    }
  }
  private async bytes(n: number): Promise<Uint8Array> {
    if (n > Imap.MAX_STUK) throw new Error("IMAP: blok te groot");
    const uit = new Uint8Array(n);
    const uitBuf = Math.min(n, this.buf.length);
    uit.set(this.buf.subarray(0, uitBuf));
    this.buf = this.buf.subarray(uitBuf);
    for (let pos = uitBuf; pos < n;) pos += await this.lees(uit.subarray(pos));
    return uit;
  }
  private async schrijf(b: Uint8Array): Promise<void> {
    for (let pos = 0; pos < b.length;) pos += await metTijd(this.conn.write(b.subarray(pos)), 15000, "schrijven");
  }
  // Eén commando; `vervolg` wordt verstuurd als de server om vervolg vraagt ("+"), zoals bij inloggen.
  async cmd(tekst: string, vervolg?: Uint8Array): Promise<Antwoord> {
    const tag = "A" + (++this.nr);
    await this.schrijf(utf8.encode(`${tag} ${tekst}\r\n`));
    const regels: string[] = [], stukken: Uint8Array[] = [];
    for (;;) {
      let r = await this.regel();
      for (let m; (m = /\{(\d+)\}$/.exec(r));) {   // letterlijk blok: {aantal bytes} aan het eind van de regel
        stukken.push(await this.bytes(Number(m[1])));
        r = r.slice(0, m.index) + `{#${stukken.length - 1}}` + await this.regel();
      }
      if (r.startsWith("+")) {
        if (!vervolg) throw new Error("IMAP: onverwacht vervolgverzoek");
        const regelUit = new Uint8Array(vervolg.length + 2);
        regelUit.set(vervolg); regelUit.set([13, 10], vervolg.length);
        await this.schrijf(regelUit);
        vervolg = undefined;
        continue;
      }
      if (r.startsWith(tag + " ")) {
        const status = r.slice(tag.length + 1);
        return { ok: /^OK\b/i.test(status), status, regels, stukken };
      }
      regels.push(r);
    }
  }
  // Inloggen met AUTHENTICATE PLAIN (werkt ook met vreemde tekens in het wachtwoord). Het wachtwoord komt nooit in een melding.
  async login(gebruiker: string, wachtwoord: string): Promise<Antwoord> {
    const b = utf8.encode(`\0${gebruiker}\0${wachtwoord}`);
    let s = ""; for (const x of b) s += String.fromCharCode(x);
    return await this.cmd("AUTHENTICATE PLAIN", utf8.encode(btoa(s)));
  }
  async sluit(): Promise<void> {
    try { this.einde = Math.min(this.einde, Date.now() + 3000); await this.cmd("LOGOUT"); } catch { /* maakt niet uit */ }
    try { this.conn.close(); } catch { /* al dicht */ }
  }
}
