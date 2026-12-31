// Vervolgronde van haal-facturen: de functie roept zichzelf nog een keer aan als er mail is blijven liggen.
// Het antwoord wordt niet afgewacht; de aanroeper begrenst het aantal vervolgrondes.
export function roepVervolg(url: string, sleutel: string, body: unknown): Promise<void> {
  const kop = new Headers({ "content-type": "application/json" });
  kop.set("authorization", "Bearer " + sleutel);
  return fetch(url, { method: "POST", headers: kop, body: JSON.stringify(body) })
    .then((r) => r.body?.cancel())
    .catch(() => {});
}
