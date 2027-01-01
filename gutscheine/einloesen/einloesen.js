// Gutschein einlösen: Nummer eingeben → Restwert erscheint → Betrag und Beleg eintragen → speichern → neuer Restwert.
import { $, el, api, euro, leseBetrag, datumsfeld, datumDeutsch, heute, starte, sitzungWeg, vorgang, werte, feldFehler, statusMarke } from '/gutscheine/kern.js';

const buchung = vorgang('einloesen');
const datum = datumsfeld($('datum'));
let gutschein = null;      // zuletzt geladener Gutschein zur Nummer im Feld
let suche = 0, warten = 0;

/* ------------------------------------------- Gutschein zur Nummer laden */

/** Warum kann dieser Gutschein nicht eingelöst werden? leer = er kann */
const gesperrt = g => (g?.status === 'storniert' ? 'Dieser Gutschein wurde storniert und ist nicht mehr gültig.' : g?.restwertCent === 0 ? 'Dieser Gutschein ist bereits vollständig eingelöst.' : '');

function zeigeGuthaben() {
  const k = $('guthaben');
  k.hidden = !gutschein;
  if (!gutschein) { k.replaceChildren(); return; }   // kein altes Guthaben im Hintergrund stehen lassen
  const leer = gutschein.restwertCent === 0;
  k.className = 'guthaben' + (leer ? ' leer' : '');
  const teile = [el('p', 'guthaben-wert', gutschein.status === 'storniert' ? 'Nicht mehr gültig' : `Restwert: ${euro(gutschein.restwertCent)}`), el('p', 'leise', `Ausgangswert ${euro(gutschein.ausgangswertCent)}, ausgegeben am ${datumDeutsch(gutschein.ausgabedatum)}`), el('p', '', statusMarke(gutschein.status))];
  if (!leer) {
    const alles = el('button', 'knopf klein', 'Ganzen Restwert einlösen');
    alles.type = 'button';
    alles.addEventListener('click', () => { $('betrag').value = (gutschein.restwertCent / 100).toFixed(2).replace('.', ','); betragGeaendert(); $('beleg').focus(); });
    teile.push(alles);
  }
  k.replaceChildren(...teile);
}

async function ladeGutschein() {
  clearTimeout(warten);
  const nummer = $('nummer').value.trim(), lauf = ++suche;
  if (!nummer) return;
  try {
    const g = (await api('nachschlagen', { nummer })).gutschein;
    if (lauf !== suche) return;              // inzwischen wurde weitergetippt
    gutschein = g;
    feldFehler($('nummer'), gesperrt(g));
  } catch (f) {
    if (lauf !== suche) return;
    gutschein = null;
    if (!sitzungWeg(f)) feldFehler($('nummer'), f.code === 'unbekannt' && /^\d{1,6}$/.test(nummer) ? 'Diese Gutscheinnummer ist nicht bekannt. Flatpay-Nummern haben sieben Ziffern – führende Nullen mit eingeben.' : f.meldung);
  }
  zeigeGuthaben();
  betragGeaendert();
}

$('nummer').addEventListener('input', () => {
  suche++; clearTimeout(warten);
  gutschein = null; zeigeGuthaben(); feldFehler($('nummer')); betragGeaendert();
  const nummer = $('nummer').value.trim();
  if (/^\d{7}$/.test(nummer)) ladeGutschein();
  else if (nummer && !/^\d+$/.test(nummer)) warten = setTimeout(ladeGutschein, 900);
});
$('nummer').addEventListener('change', () => { if (!gutschein) ladeGutschein(); });

/* ---------------------------------------------------------------- Betrag */

function betragGeaendert() {
  const cent = leseBetrag($('betrag').value), zuViel = gutschein && cent > gutschein.restwertCent;
  feldFehler($('betrag'), zuViel ? 'Ungültiger Betrag!' : '');
  $('betragGelesen').textContent = !cent || zuViel ? '' : gutschein ? `${euro(cent)} einlösen, danach bleiben ${euro(gutschein.restwertCent - cent)}` : `${euro(cent)} einlösen`;
}
$('betrag').addEventListener('input', betragGeaendert);
for (const f of ['datum', 'beleg']) $(f).addEventListener('input', () => feldFehler($(f)));
$('formular').addEventListener('input', () => { $('meldung').textContent = ''; });

function lies() {
  const nummer = $('nummer').value.trim(), cent = leseBetrag($('betrag').value), beleg = $('beleg').value.trim(), tag = $('datum').value;
  const fehler = [
    [$('nummer'), !nummer ? 'Bitte gib die Gutscheinnummer ein.' : gesperrt(gutschein)],
    [$('datum'), !tag ? 'Bitte gib das Einlösedatum ein.' : tag > heute() ? 'Das Datum liegt in der Zukunft.' : gutschein && tag < gutschein.ausgabedatum ? 'Das Einlösedatum liegt vor dem Ausgabedatum des Gutscheins.' : ''],
    [$('betrag'), !cent ? 'Bitte gib einen gültigen Betrag über 0,00 € ein.' : gutschein && cent > gutschein.restwertCent ? 'Ungültiger Betrag!' : ''],
    [$('beleg'), !/^\d{7}$/.test(beleg) ? 'Die Rechnungsnummer hat genau sieben Ziffern – führende Nullen bitte mit eingeben.' : beleg === nummer ? 'Das ist die Gutscheinnummer. Bitte gib die Nummer vom heutigen Kassenbeleg ein.' : ''],
  ];
  for (const [feld, text] of fehler) feldFehler(feld, text);
  const erster = fehler.find(([, text]) => text);
  if (erster) { erster[0].focus(); return null; }
  return { nummer, einloesedatum: tag, betragCent: cent, rechnungsnummer: beleg };
}

/* -------------------------------------------------------------- Speichern */

function zeigeErgebnis(b, hinweis) {
  const voll = b.restwertCent === 0;
  $('hinweis').hidden = !hinweis;
  $('hinweis').textContent = hinweis || '';
  $('ergebnis').className = 'karte ergebnis' + (voll ? ' voll' : '');
  $('ergebnis').replaceChildren(
    el('h2', '', 'Einlösung gespeichert'),
    ...(voll
      ? [el('p', 'ergebnis-gross', 'Gutschein vollständig eingelöst: einbehalten und ablegen!'), el('p', '', `Restwert: ${euro(0)}`)]
      : [el('p', 'ergebnis-gross', `Restwert: ${euro(b.restwertCent)}`), el('p', '', 'Bitte diesen Restwert auf dem Gutschein eintragen.')]),
    werte([['Gutscheinnummer', b.nummer], ['Eingelöst', euro(b.betragCent)], ['Einlösedatum', datumDeutsch(b.einloesedatum)], ['Rechnungsnummer des Einlösekaufs', b.rechnungsnummer]]));
  $('formular').hidden = true;
  $('ergebnis').hidden = $('danach').hidden = false;
  $('ergebnis').focus();
  scrollTo(0, 0);
}

function neuesFormular() {
  $('formular').reset();
  datum.neu();
  suche++; gutschein = null; zeigeGuthaben(); betragGeaendert();
  for (const f of ['nummer', 'datum', 'betrag', 'beleg']) feldFehler($(f));
  $('meldung').textContent = '';
  $('speichern').textContent = 'Speichern';
  $('ergebnis').hidden = $('danach').hidden = $('hinweis').hidden = true;
  $('formular').hidden = false;
  $('nummer').focus();
}
$('weiter').addEventListener('click', neuesFormular);

const FELD = { nummer: 'nummer', einloesedatum: 'datum', betrag: 'betrag', rechnungsnummer: 'beleg' };
$('formular').addEventListener('submit', async e => {
  e.preventDefault();
  const daten = lies();
  if (!daten) return;
  $('meldung').textContent = '';
  $('speichern').disabled = $('felder').disabled = true;
  $('speichern').textContent = 'Wird gespeichert …';
  try {
    const r = await buchung.sende(daten);
    if (r) zeigeErgebnis(r.buchung, r.hinweis);
    $('felder').disabled = false;
  } catch (f) {
    $('felder').disabled = Boolean(f.ungeklaert);   // Ergebnis unbekannt: nur „Erneut versuchen“, bucht höchstens einmal
    $('speichern').textContent = f.ungeklaert ? 'Erneut versuchen' : 'Speichern';
    if (sitzungWeg(f)) return;
    if (f.ungeklaert) { $('meldung').textContent = f.status ? f.meldung : 'Keine Verbindung. Es ist noch nicht sicher, ob die Einlösung gespeichert wurde. „Erneut versuchen“ bucht sie höchstens einmal.'; return; }
    if (['betrag', 'vollstaendig', 'storniert'].includes(f.code)) await ladeGutschein();   // ein anderes Gerät war schneller → neuer Restwert
    if (['unbekannt', 'vollstaendig', 'storniert'].includes(f.code)) feldFehler($('nummer'), f.meldung);
    else if (f.code === 'beleg') feldFehler($('beleg'), f.meldung);
    else if (f.code === 'datum') feldFehler($('datum'), f.meldung);
    else if (FELD[f.daten.feld]) feldFehler($(FELD[f.daten.feld]), f.meldung);
    else $('meldung').textContent = f.meldung;
  } finally { $('speichern').disabled = false; }
});

starte({
  async bereit() {
    $('nummer').focus();
    try {
      const b = await buchung.klaere();
      if (b) zeigeErgebnis(b, 'Deine letzte Eingabe war vor dem Neuladen noch ungeklärt. Sie wurde gespeichert:');
      else if (b === null) { $('hinweis').hidden = false; $('hinweis').textContent = 'Deine letzte Eingabe wurde nicht gespeichert. Bitte gib die Einlösung noch einmal ein.'; }
    } catch (f) { if (!sitzungWeg(f)) $('meldung').textContent = f.meldung; }
  },
});
