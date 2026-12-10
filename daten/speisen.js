// Speisekarte des Tjorven Bistro – die EINZIGE Stelle für Namen, Preise, Kategorien und Fotos der Speisen.
// Gelesen von: Monitor 2 (/monitor/speisen/), der Startseite (Abschnitt „Unsere Speisen“) und Monitor 4
// (Angebote „Lasagne“ und „Zimtschnecke“ übernehmen Preis und Foto von hier, siehe api/_lib/monitore/katalog.js).
// Namen und Preise wie auf der Original-Karte (downloads/speisekarte-getraenkekarte.pdf): Preise mit genau
// einer Nachkommastelle, zwei Preise mit „ | “.
//
// PFLEGE: Preis oder Name hier ändern → nach dem Deployment stimmen Monitor 2, Startseite und Monitor 4.
//   nurMitLasagne  erscheint nur an Lasagne-Tagen (Regel: monitor/lasagne.js) – auf Monitor 2 UND Website
//   kurz           kurzer Name für Monitor 4 („Lasagne“)
//   bild           Foto (nur vorhandene Fotos); alt = Bildbeschreibung, fokus = Mitte des Gerichts im Foto
//                  (CSS object-position), nah = leichte Vergrößerung auf Monitor 2, hochkant = eigener
//                  Hochkant-Ausschnitt desselben Fotos (nur Lasagne: Monitor 4, drei Kacheln nebeneinander)
//                  LASAGNE-FOTO: dieselben Dateien stehen auch in abholmonitor/index.html (Monitor 1, eigene
//                  Folienliste ohne Module) – bei einem neuen Foto beide Stellen ändern.
//                  schmal = eigener, fast quadratischer Ausschnitt für schmale Rahmen (Monitor 2 nach 16 Uhr, drei
//                  Produkte nebeneinander, 571 × 581 px) – fertig zugeschnitten, damit nichts vom Bildausschnitt
//                  (object-position) abhängt, den die CHiQ-Fernseher anders umsetzen als Chrome
//   toppings       Toppings unter dem Eintrag (Monitor 2): inklusive = kostenlose Wahl, eine davon („A oder B“),
//                  mitAufpreis = je eine eigene Zeile mit Punktlinie und „aufpreis“ in der Preisspalte
//
// NACH 16 UHR (unten, NACH16): Ab dem Ende der warmen Küche (daten/oeffnungszeiten.js) zeigt Monitor 2 statt der
// Karte nur diese Produkte – Name, Preis und Foto stehen hier, ob ein Produkt heute angeboten wird, schaltet die
// Verwaltung (/monitor/admin/, „Monitor 2 – nach 16 Uhr“) einzeln an und aus.

const ORDNER = '/images/abholmonitor/';

const BILD = {
  bowl: { datei: ORDNER + '13-saisonale-bowl-quer.jpeg', alt: 'Tjorvens saisonale Bowl', fokus: '42% 60%', nah: 1.04 },
  // Foto von Anton (12/2026): Salatschale links oben, Teller mit Lasagne rechts – Querformat 4:3 ganz, dazu
  // ein Hochkant-Ausschnitt (Lasagne in der Mitte, Salatschale links oben angeschnitten). fokus 45 %: Schale und Lasagne im Rahmen von Monitor 2.
  lasagne: { datei: ORDNER + '38-lasagne-beilagensalat-quer.jpeg', hochkant: ORDNER + '39-lasagne-beilagensalat-hochkant.jpeg',
    alt: 'Hausgemachte Lasagne mit Beilagensalat', fokus: '45% 50%', nah: 1 },
  focaccia: { datei: ORDNER + '12-focaccia-quer.jpeg', alt: 'Saisonales Focaccia', fokus: '50% 64%', nah: 1.1 },
  wrap: { datei: ORDNER + '09-wrap-gemuese-quer.jpeg', alt: 'Getoasteter Wrap', fokus: '52% 64%', nah: 1.08 },
  pommes: { datei: ORDNER + '23-pommes-service-hochkant.jpeg', alt: 'Knusprige Pommes mit Dips', fokus: '46% 88%', nah: 1.12 },
  waffel: { datei: ORDNER + '18-waffel-puderzucker-quer.jpeg', alt: 'Hausgemachte Belgische Waffel mit Puderzucker', fokus: '47% 60%', nah: 1.15 },
  cookies: { datei: ORDNER + '37-cookies-hell-dunkel-quer.jpeg', alt: 'Helle und dunkle Cookies auf einem Teller', fokus: '45% 62%', nah: 1.12 },
  zimtschnecke: { datei: ORDNER + '06-zimtschnecken-quer.jpeg', alt: 'Zimtschnecken', fokus: '50% 72%', nah: 1 },
  // Eis-Foto (12/2026): Eisbecher und Eis am Stiel, Sorten von links Vanille, Himbeere-Erdbeere, Pistazie, Kakao,
  // Mango-Passionsfrucht. Querformat 1920 × 1248 (so breit wie die Rahmen bei einem und zwei Produkten, alle Sorten
  // zu sehen), schmal 1160 × 1180 (beide Becher lesbar, Mango nur angeschnitten). Ausschnitt mittig, keine Vergrößerung.
  eis: { datei: ORDNER + '40-eiscreme-sorten-quer.jpeg', schmal: ORDNER + '41-eiscreme-sorten-schmal.jpeg',
    alt: 'Eiscreme: Becher und Eis am Stiel in verschiedenen Sorten', fokus: '50% 50%', nah: 1 },
};

/** Zimtschnecke: nicht auf der Karte, aber Angebot auf Monitor 4 (api/_lib/monitore/katalog.js) und nach 16 Uhr auf Monitor 2 */
export const ZIMTSCHNECKE = { id: 'zimtschnecke', name: 'Zimtschnecke', preis: '3.5', bild: BILD.zimtschnecke };

export const SPEISEN = {
  gruppen: [
    {
      id: 'herzhaft', titel: 'herzhaft', eintraege: [
        { id: 'bowl', name: 'Tjorvens saisonale Bowl', preis: '13.5', bild: BILD.bowl },
        { id: 'lasagne', name: 'Hausgemachte Lasagne & Beilagensalat', kurz: 'Lasagne', preis: '12.5', bild: BILD.lasagne, nurMitLasagne: true,
          hinweis: 'Es gibt unsere Lasagne samstags, sonntags, feiertags und in den Schulferien.' },
        { id: 'pommes', name: 'Knusprige Pommes', preis: '4.5', bild: BILD.pommes },
        { id: 'loaded-pommes', name: 'Loaded Pommes – Veggie oder Bolo', preis: '9.0' },
        { id: 'focaccia', name: 'Saisonales Focaccia', preis: '5.5', bild: BILD.focaccia },
        { id: 'blattsalat', name: 'Bunter Blattsalat', preis: '4.5' },
        { id: 'wrap', name: 'Getoasteter Wrap', preis: '8.0', bild: BILD.wrap },
      ],
    },
    {
      id: 'suess', titel: 'süß', eintraege: [
        { id: 'waffel', name: 'Hausgemachte Belgische Waffel', preis: '4.5', bild: BILD.waffel,
          toppings: { inklusive: ['Puderzucker', 'Zimt & Zucker'], aufpreis: '+1.0', mitAufpreis: ['Schokosoße', 'Rübensirup', 'Apfelmus'] } },
        { id: 'cookies', name: 'Homemade Cookies', preis: '2.0' },
        { id: 'eis', name: 'Eiscreme', preis: '2.2 | 3.0' },
      ],
    },
  ],
  /** Reihenfolge der Fotos in der Bildfolge von Monitor 2 (und der Fotos auf der Website) */
  bildfolge: ['bowl', 'lasagne', 'focaccia', 'wrap', 'pommes', 'waffel'],

  /** „Kleines Bistro / reduziertes Angebot“ (Schalter in der Verwaltung): nur diese Speisen.
   *  Einträge als Text = derselbe Eintrag wie oben (gleicher Name, gleicher Preis). */
  kleinesBistro: {
    gruppen: [
      {
        id: 'herzhaft', titel: 'herzhaft', eintraege: [
          { id: 'brezel', name: 'Brezel', preis: '2.0' },
          { id: 'butterbrezel', name: 'Butterbrezel', preis: '3.0' },
          { id: 'gemuese-wrap', name: 'Gemüse Wrap', preis: '6.0', bild: { ...BILD.wrap, alt: 'Gemüse Wrap' } },   // im Normalbetrieb 8.0
        ],
      },
      { id: 'suess', titel: 'süß', eintraege: ['cookies', 'eis'] },
    ],
    bildfolge: ['gemuese-wrap'],
  },
};

/** alle Einträge des Normalbetriebs nach Kennung */
const ALLE = new Map(SPEISEN.gruppen.flatMap(g => g.eintraege).map(e => [e.id, e]));

/** ein Eintrag des Normalbetriebs (z. B. 'lasagne') */
export const speise = id => ALLE.get(id);

/**
 * Monitor 2 nach dem Ende der warmen Küche bis Ladenschluss: nur diese Produkte (Reihenfolge = Monitor).
 * Preise aus den Einträgen oben – nie doppelt pflegen. bild: null = noch kein Foto (Monitor zeigt eine grüne
 * Karte mit Name und Preis). Die Kennungen sind zugleich die Schalter in der Verwaltung – nie wiederverwenden.
 */
export const NACH16 = [
  { id: 'cookies', name: 'Cookies hell & dunkel', preis: speise('cookies').preis, bild: BILD.cookies },
  { id: 'eis', name: speise('eis').name, preis: speise('eis').preis, bild: BILD.eis },
  { id: 'zimtschnecke', name: ZIMTSCHNECKE.name, preis: ZIMTSCHNECKE.preis, bild: ZIMTSCHNECKE.bild },
];

/**
 * Karte für einen Modus → [{ id, titel, eintraege: [Eintrag] }] und die Fotos in Reihenfolge.
 * klein = „Kleines Bistro“; Verweise (Text) werden zum vollständigen Eintrag aufgelöst.
 */
export function karte(klein = false) {
  const quelle = klein ? SPEISEN.kleinesBistro : SPEISEN;
  const gruppen = quelle.gruppen.map(g => ({ ...g, eintraege: g.eintraege.map(e => (typeof e === 'string' ? ALLE.get(e) : e)) }));
  const nachId = new Map(gruppen.flatMap(g => g.eintraege).map(e => [e.id, e]));
  return { gruppen, bildfolge: quelle.bildfolge.map(id => nachId.get(id)) };
}
