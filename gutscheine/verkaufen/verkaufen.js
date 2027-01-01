// Gutschein verkaufen: drei Angaben, ein Knopf, eine eindeutige Bestätigung.
import { $, el, euro, leseBetrag, datumsfeld, datumDeutsch, heute, starte, sitzungWeg, vorgang, werte, feldFehler, HERKUNFT } from '/gutscheine/kern.js';

const NACHFRAGE_AB_CENT = 30000;   // ab 300,00 € einmal nachfragen (Tippfehler wie 5000 statt 50,00)
const MAX_CENT = 500000;           // wie auf dem Server
const buchung = vorgang('verkaufen');
const datum = datumsfeld($('datum'));
let bestaetigt = null;

const herkunft = () => document.querySelector('[name=herkunft]:checked').value;

function herkunftGewechselt() {
  const flatpay = herkunft() === 'flatpay';
  $('nummer').inputMode = flatpay ? 'numeric' : 'text';
  $('nummerHinweis').textContent = flatpay ? 'Sieben Ziffern vom Kassenbeleg – führende Nullen mit eingeben.' : 'Genau so eingeben, wie sie auf der Rechnung steht.';
  feldFehler($('nummer'));
}

function knopfText(text) { $('speichern').textContent = text; }

function eingabeGeaendert(e) {
  if (e.target.matches('input[type=text], input[type=date]')) feldFehler(e.target);
  $('meldung').textContent = '';
  bestaetigt = null;
  knopfText('Speichern');
  const cent = leseBetrag($('betrag').value);
  $('betragGelesen').textContent = cent ? `Gutschein über ${euro(cent)}` : '';
}

/** → Daten für den Server oder null (Fehler stehen dann an den Feldern) */
function lies() {
  const cent = leseBetrag($('betrag').value), nummer = $('nummer').value.trim(), tag = $('datum').value;
  const fehler = [
    [$('datum'), !tag ? 'Bitte gib das Ausgabedatum ein.' : tag > heute() ? 'Das Datum liegt in der Zukunft.' : ''],
    [$('betrag'), !cent ? 'Bitte gib einen gültigen Betrag über 0,00 € ein.' : cent > MAX_CENT ? 'Ein Gutschein kann höchstens 5.000,00 € wert sein.' : ''],
    [$('nummer'), !nummer ? 'Bitte gib die Rechnungsnummer ein.' : herkunft() === 'flatpay' && !/^\d{7}$/.test(nummer) ? 'Die Flatpay-Rechnungsnummer hat genau sieben Ziffern – führende Nullen bitte mit eingeben.' : ''],
  ];
  for (const [feld, text] of fehler) feldFehler(feld, text);
  const erster = fehler.find(([, text]) => text);
  if (erster) { erster[0].focus(); return null; }
  return { ausgabedatum: tag, ausgangswertCent: cent, herkunft: herkunft(), nummer };
}

function zeigeErgebnis(b, hinweis) {
  $('hinweis').hidden = !hinweis;
  $('hinweis').textContent = hinweis || '';
  $('ergebnis').replaceChildren(
    el('h2', '', 'Gutschein gespeichert'),
    el('p', 'ergebnis-gross', euro(b.ausgangswertCent)),
    werte([['Gutscheinnummer', b.nummer], ['Ausgangswert', euro(b.ausgangswertCent)], ['Ausgabedatum', datumDeutsch(b.ausgabedatum)], ['Rechnungsnummer von', HERKUNFT[b.herkunft]]]));
  $('formular').hidden = true;
  $('ergebnis').hidden = $('danach').hidden = false;
  $('ergebnis').focus();
  scrollTo(0, 0);
}

function neuesFormular() {
  $('formular').reset();
  datum.neu();
  bestaetigt = null;
  for (const f of ['datum', 'betrag', 'nummer']) feldFehler($(f));
  $('betragGelesen').textContent = $('meldung').textContent = '';
  knopfText('Speichern');
  herkunftGewechselt();
  $('ergebnis').hidden = $('danach').hidden = $('hinweis').hidden = true;
  $('formular').hidden = false;
  $('betrag').focus();
}

$('formular').addEventListener('input', eingabeGeaendert);
for (const r of document.querySelectorAll('[name=herkunft]')) r.addEventListener('change', herkunftGewechselt);
$('weiter').addEventListener('click', neuesFormular);

$('formular').addEventListener('submit', async e => {
  e.preventDefault();
  const daten = lies();
  if (!daten) return;
  if (daten.ausgangswertCent >= NACHFRAGE_AB_CENT && bestaetigt !== daten.ausgangswertCent) {
    bestaetigt = daten.ausgangswertCent;
    $('meldung').textContent = `Der Gutschein ist ${euro(daten.ausgangswertCent)} wert. Stimmt das?`;
    knopfText(`Ja, ${euro(daten.ausgangswertCent)} speichern`);
    return;
  }
  $('meldung').textContent = '';
  $('speichern').disabled = $('felder').disabled = true;
  knopfText('Wird gespeichert …');
  try {
    const r = await buchung.sende(daten);
    if (r) zeigeErgebnis(r.buchung, r.hinweis);
    $('felder').disabled = false;
  } catch (f) {
    // Ergebnis unbekannt: Felder bleiben gesperrt, „Erneut versuchen“ bucht höchstens einmal
    $('felder').disabled = Boolean(f.ungeklaert);
    knopfText(f.ungeklaert ? 'Erneut versuchen' : 'Speichern');
    if (sitzungWeg(f)) return;
    if (f.ungeklaert) $('meldung').textContent = f.status ? f.meldung : 'Keine Verbindung. Es ist noch nicht sicher, ob der Gutschein gespeichert wurde. „Erneut versuchen“ speichert ihn höchstens einmal.';
    else if (f.code === 'vergeben' && f.daten.vorhanden) { const v = f.daten.vorhanden; feldFehler($('nummer'), `Diese Gutscheinnummer ist bereits vergeben: ${v.nummer} über ${euro(v.ausgangswertCent)} vom ${datumDeutsch(v.ausgabedatum)}.`); }
    else if (['nummer', 'datum', 'ausgabedatum', 'ausgangswert'].includes(f.daten.feld)) feldFehler($({ nummer: 'nummer', ausgangswert: 'betrag' }[f.daten.feld] || 'datum'), f.meldung);
    else $('meldung').textContent = f.meldung;
  } finally { $('speichern').disabled = false; }
});

herkunftGewechselt();
starte({
  async bereit() {
    $('betrag').focus();
    try {
      const b = await buchung.klaere();
      if (b) zeigeErgebnis(b, 'Deine letzte Eingabe war vor dem Neuladen noch ungeklärt. Sie wurde gespeichert:');
      else if (b === null) { $('hinweis').hidden = false; $('hinweis').textContent = 'Deine letzte Eingabe wurde nicht gespeichert. Bitte gib den Gutschein noch einmal ein.'; }
    } catch (f) { if (!sitzungWeg(f)) $('meldung').textContent = f.meldung; }
  },
});
