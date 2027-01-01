// Gutschein nachschlagen: nur Anzeige, verändert nichts.
import { $, el, api, euro, datumDeutsch, starte, sitzungWeg, werte, verlauf, statusMarke, feldFehler, HERKUNFT } from '/gutscheine/kern.js';

function zeige(g) {
  const karte = el('section', 'karte stapel',
    el('p', 'guthaben-wert', `Restwert: ${euro(g.restwertCent)}`),
    werte([
      ['Gutscheinnummer', g.nummer],
      ['Status', statusMarke(g.status)],
      ['Ausgangswert', euro(g.ausgangswertCent)],
      ['Ausgabedatum', datumDeutsch(g.ausgabedatum)],
      [`Rechnungsnummer des Gutscheinkaufs (${HERKUNFT[g.herkunft]})`, g.nummer],
      ['Bisher eingelöst', euro(g.eingeloestCent)],
      ['Aktueller Restwert', euro(g.restwertCent)],
    ]),
    el('h2', '', 'Bisherige Einlösungen'),
    g.einloesungen.length ? verlauf(g.einloesungen) : el('p', 'leise', 'Dieser Gutschein wurde noch nicht eingelöst.'));
  $('treffer').replaceChildren(karte);
}

$('nummer').addEventListener('input', () => { feldFehler($('nummer')); $('meldung').textContent = ''; $('treffer').replaceChildren(); });

$('formular').addEventListener('submit', async e => {
  e.preventDefault();
  const nummer = $('nummer').value.trim();
  $('treffer').replaceChildren();
  $('meldung').textContent = '';
  if (!nummer) { feldFehler($('nummer'), 'Bitte gib die Gutscheinnummer ein.'); $('nummer').focus(); return; }
  $('suchen').disabled = true;
  try {
    zeige((await api('nachschlagen', { nummer })).gutschein);
    feldFehler($('nummer'));
  } catch (f) {
    if (sitzungWeg(f)) return;
    if (f.code === 'unbekannt' || f.code === 'eingabe') feldFehler($('nummer'), f.code === 'unbekannt' && /^\d{1,6}$/.test(nummer) ? 'Diese Gutscheinnummer ist nicht bekannt. Flatpay-Nummern haben sieben Ziffern – führende Nullen mit eingeben.' : f.meldung);
    else $('meldung').textContent = f.meldung;
  } finally { $('suchen').disabled = false; }
});

starte({ bereit: () => $('nummer').focus() });
