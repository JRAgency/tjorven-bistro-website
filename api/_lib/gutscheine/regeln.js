// Gutscheinverwaltung – Prüfung aller Eingaben auf dem Server (die Seiten prüfen nur zur Bequemlichkeit mit).
// Beträge kommen immer als ganze Cent an. Die Datenbank prüft dieselben Regeln noch einmal (tools/gutscheine/schema.sql).

export const MAX_CENT = 500000;              // 5.000,00 € – Schutz vor Tippfehlern, gleiche Grenze wie in der Datenbank
export const FRUEHESTES_DATUM = '2015-01-01';
const HERKUNFT = ['flatpay', 'vr-smartguide'];
const FLATPAY = /^\d{7}$/;
// Bewusst weit gefasst, das Format von VR Smartguide steht nicht fest. Nur ASCII, damit Groß-/Kleinschreibung hier und in der
// Datenbank gleich verglichen wird; am Anfang kein Sonderzeichen. Gleiche Regel: gutschein_nummer_form in schema.sql.
const VR = /^[A-Za-z0-9][A-Za-z0-9 ._/:#+*()&,-]{0,39}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Eingabefehler: wird als 400 mit feld + Meldung beantwortet, gespeichert wird nichts */
export class Eingabefehler extends Error {
  constructor(feld, meldung) { super(meldung); this.feld = feld; }
}

export const heuteInBerlin = (jetzt = new Date()) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(jetzt);

/** Nummer als Text: äußere Leerzeichen weg, innere zusammengefasst, typografische Striche aus Kopien → „-“. Führende Nullen bleiben. */
const saubereNummer = w => (typeof w === 'string' ? w.replace(/\p{Cf}/gu, '').replace(/[\u2010-\u2015\u2212]/g, '-').trim().replace(/\s+/g, ' ') : '');

/** Vergleichsform wie gutscheine.norm() in der Datenbank */
export const norm = w => String(w).replace(/\s/g, '').toUpperCase();

function datum(wert, feld) {
  const gueltig = typeof wert === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(wert)
    && !Number.isNaN(Date.parse(wert + 'T00:00:00Z')) && new Date(wert + 'T00:00:00Z').toISOString().slice(0, 10) === wert;
  if (!gueltig || wert < FRUEHESTES_DATUM) throw new Eingabefehler(feld, 'Bitte gib ein gültiges Datum ein.');
  if (wert > heuteInBerlin()) throw new Eingabefehler(feld, 'Das Datum liegt in der Zukunft.');
  return wert;
}

function cent(wert, feld) {
  if (!Number.isSafeInteger(wert) || wert <= 0) throw new Eingabefehler(feld, 'Bitte gib einen gültigen Betrag über 0,00 € ein.');
  return wert;
}

export function vorgang(wert) {
  if (typeof wert !== 'string' || !UUID.test(wert)) throw new Eingabefehler('vorgang', 'Die Anfrage ist ungültig. Bitte lade die Seite neu.');
  return wert;
}

export function gutscheinnummer(wert) {
  const nummer = saubereNummer(wert);
  if (!nummer) throw new Eingabefehler('nummer', 'Bitte gib die Gutscheinnummer ein.');
  if (!VR.test(nummer)) throw new Eingabefehler('nummer', 'Diese Gutscheinnummer ist ungültig.');
  return nummer;
}

export function verkauf(d) {
  const herkunft = d.herkunft;
  if (!HERKUNFT.includes(herkunft)) throw new Eingabefehler('herkunft', 'Bitte wähle, woher die Rechnungsnummer stammt.');
  const ausgabedatum = datum(d.ausgabedatum, 'ausgabedatum');
  const ausgangswertCent = cent(d.ausgangswertCent, 'ausgangswert');
  if (ausgangswertCent > MAX_CENT) throw new Eingabefehler('ausgangswert', 'Ein Gutschein kann höchstens 5.000,00 € wert sein.');
  const nummer = saubereNummer(d.nummer);
  if (!nummer) throw new Eingabefehler('nummer', 'Bitte gib die Rechnungsnummer ein.');
  if (herkunft === 'flatpay' && !FLATPAY.test(nummer)) throw new Eingabefehler('nummer', 'Die Flatpay-Rechnungsnummer hat genau sieben Ziffern – führende Nullen bitte mit eingeben.');
  if (herkunft !== 'flatpay' && !VR.test(nummer)) throw new Eingabefehler('nummer', nummer.length > 40 ? 'Die Rechnungsnummer ist zu lang (höchstens 40 Zeichen).' : 'Bitte nur Buchstaben ohne Umlaute, Ziffern, Leerzeichen und . - / _ : # + * & , ( ) verwenden. Das erste Zeichen muss ein Buchstabe oder eine Ziffer sein.');
  return { vorgang: vorgang(d.vorgang), herkunft, ausgabedatum, ausgangswertCent, nummer };
}

export function einloesung(d) {
  const nummer = gutscheinnummer(d.nummer);
  const einloesedatum = datum(d.einloesedatum, 'einloesedatum');
  const betragCent = cent(d.betragCent, 'betrag');
  const rechnungsnummer = saubereNummer(d.rechnungsnummer);
  if (!FLATPAY.test(rechnungsnummer)) throw new Eingabefehler('rechnungsnummer', 'Die Rechnungsnummer vom Flatpay-Kassenbeleg hat genau sieben Ziffern – führende Nullen bitte mit eingeben.');
  if (norm(nummer) === rechnungsnummer) throw new Eingabefehler('rechnungsnummer', 'Das ist die Gutscheinnummer. Bitte gib die Rechnungsnummer vom heutigen Kassenbeleg ein.');
  return { vorgang: vorgang(d.vorgang), nummer, einloesedatum, betragCent, rechnungsnummer };
}

const kennung = w => { if (!Number.isSafeInteger(w) || w <= 0) throw new Eingabefehler('gutschein', 'Diese Buchung gibt es nicht.'); return w; };

/** Storno eines Verkaufs (einloesung leer) oder einer Einlösung; ersatz = richtige Buchung, die an ihre Stelle tritt */
export function storno(d) {
  const grund = typeof d.grund === 'string' ? d.grund.trim().replace(/\s+/g, ' ') : '';
  if (grund.length < 5 || !/\p{L}{2}/u.test(grund)) throw new Eingabefehler('grund', 'Bitte gib eine Begründung ein (mindestens 5 Zeichen).');
  if (grund.length > 300) throw new Eingabefehler('grund', 'Die Begründung ist zu lang (höchstens 300 Zeichen).');
  const gutschein = kennung(d.gutschein), einloesungId = d.einloesung == null ? null : kennung(d.einloesung);
  let ersatz = null;
  if (d.ersatz != null) {
    if (typeof d.ersatz !== 'object') throw new Eingabefehler('ersatz', 'Die Anfrage ist ungültig.');
    // nummer: Bei einer Einlösung prüft der Server gegen die echte Gutscheinnummer (datenbank.js), hier nur die Form
    const { vorgang: _, nummer, ...rest } = einloesungId ? einloesung({ ...d.ersatz, vorgang: d.vorgang }) : verkauf({ ...d.ersatz, vorgang: d.vorgang });
    ersatz = { nummer, ...rest };
  }
  return { vorgang: vorgang(d.vorgang), gutschein, einloesung: einloesungId, grund, ersatz };
}
