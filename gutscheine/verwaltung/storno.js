// Verwaltung: Dialog zum Stornieren und Korrigieren. Gebucht wird immer eine Gegenbuchung mit Begründung – die falsche
// Buchung bleibt im Verlauf stehen. Ob ein Storno erlaubt ist, entscheidet der Server (api/gutscheine, schema.sql).
import { $, el, euro, leseBetrag, datumDeutsch, heute, sitzungWeg, vorgang, werte, feldFehler, HERKUNFT } from '/gutscheine/kern.js';

const buchung = vorgang('stornieren');
const KASSE = 'Die Flatpay-Kasse wird dadurch nicht geändert. War auch der Kassenbeleg falsch, bitte dort zusätzlich stornieren.';
const FELD = { ausgabedatum: 'neuDatum', einloesedatum: 'neuDatum', ausgangswert: 'neuBetrag', betrag: 'neuBetrag', nummer: 'neuNummer', rechnungsnummer: 'neuBeleg', grund: 'grund' };
const JE_CODE = { vergeben: 'neuNummer', betrag: 'neuBetrag', beleg: 'neuBeleg', datum: 'neuDatum' };

/** laden() holt die Liste neu, zurueck(auswahl) setzt den Fokus nach dem Schließen wieder auf den Knopf von vorher */
export function stornoDialog({ laden, zurueck }) {
  const dialog = $('storno'), felder = ['neuDatum', 'neuBetrag', 'neuNummer', 'neuBeleg', 'grund'];
  let g = null, e = null;            // betroffener Gutschein; e = Einlösung oder null für den Verkauf
  let sendet = false, unterbrochen = false;
  let veraltet = false, geladen = null;   // Liste nach Ablehnung oder unklarem Ergebnis neu laden; nach Erfolg läuft das schon

  const korrektur = () => dialog.querySelector('[name=art]:checked').value === 'korrektur';
  const herkunft = () => dialog.querySelector('[name=neuHerkunft]:checked').value;
  const betragstext = cent => (cent / 100).toFixed(2).replace('.', ',');

  /** Folgen in einem Satz, bevor gebucht wird */
  function zeigeFolge() {
    const neu = korrektur(), cent = leseBetrag($('neuBetrag').value), frei = e && g.restwertCent + e.betragCent;
    $('ersatz').hidden = !neu;
    $('stornoBuchen').textContent = neu ? 'Korrektur buchen' : 'Storno buchen';
    $('stornoFolge').textContent = e
      ? (neu ? (cent && cent <= frei ? frei - cent === g.restwertCent ? `Der Restwert bleibt bei ${euro(g.restwertCent)}.` : `Der Restwert ändert sich von ${euro(g.restwertCent)} auf ${euro(frei - cent)}.` : 'Die falsche Einlösung wird storniert und die richtige neu gebucht.')
        : `Der Restwert steigt von ${euro(g.restwertCent)} auf ${euro(frei)}.`)
      : (neu ? 'Der falsche Verkauf wird storniert und der richtige neu gebucht.' : 'Der Gutschein wird ungültig und kann nicht mehr eingelöst werden.');
    if (e) feldFehler($('neuBetrag'), neu && cent > frei ? 'Ungültiger Betrag!' : '');
  }

  function oeffne(gutschein, einloesung) {
    g = gutschein; e = einloesung; veraltet = unterbrochen = false; geladen = null;
    $('stornoForm').reset();
    $('stornoFelder').disabled = false;
    $('stornoMeldung').textContent = '';
    for (const f of felder) feldFehler($(f));
    $('stornoTitel').textContent = e ? 'Einlösung stornieren oder korrigieren' : 'Gutscheinverkauf stornieren oder korrigieren';
    $('stornoBuchung').replaceChildren(el('strong', '', `Gutschein ${g.nummer}`), el('br'), e
      ? `${euro(e.betragCent)} eingelöst am ${datumDeutsch(e.datum)}, Rechnungsnummer ${e.rechnungsnummer}`
      : `${euro(g.ausgangswertCent)}, ausgegeben am ${datumDeutsch(g.ausgabedatum)}, Rechnung von ${HERKUNFT[g.herkunft]}`);
    $('neuDatumName').textContent = e ? 'Richtiges Einlösedatum' : 'Richtiges Ausgabedatum';
    $('neuBetragName').textContent = e ? 'Richtiger Betrag' : 'Richtiger Ausgangswert';
    $('nurVerkauf').hidden = Boolean(e);
    $('nurEinloesung').hidden = !e;
    $('neuDatum').max = heute();
    $('neuDatum').value = e ? e.datum : g.ausgabedatum;
    $('neuBetrag').value = betragstext(e ? e.betragCent : g.ausgangswertCent);
    $('neuNummer').value = g.nummer;
    $('neuBeleg').value = e ? e.rechnungsnummer : '';
    dialog.querySelector(`[name=neuHerkunft][value="${g.herkunft}"]`).checked = true;
    $('stornoForm').hidden = false;
    $('stornoErgebnis').hidden = true;
    zeigeFolge();
    dialog.showModal();
    dialog.scrollTop = 0;
  }

  function lies() {
    const grund = $('grund').value.trim(), neu = korrektur(), cent = leseBetrag($('neuBetrag').value), tag = $('neuDatum').value, nummer = $('neuNummer').value.trim(), beleg = $('neuBeleg').value.trim();
    const fehler = [
      [$('neuDatum'), !neu ? '' : !tag ? 'Bitte gib das Datum ein.' : tag > heute() ? 'Das Datum liegt in der Zukunft.' : e && tag < g.ausgabedatum ? 'Das Einlösedatum liegt vor dem Ausgabedatum des Gutscheins.' : ''],
      [$('neuBetrag'), !neu ? '' : !cent ? 'Bitte gib einen gültigen Betrag über 0,00 € ein.' : e && cent > g.restwertCent + e.betragCent ? 'Ungültiger Betrag!' : ''],
      [$('neuNummer'), !neu || e ? '' : !nummer ? 'Bitte gib die Rechnungsnummer ein.' : herkunft() === 'flatpay' && !/^\d{7}$/.test(nummer) ? 'Die Flatpay-Rechnungsnummer hat genau sieben Ziffern – führende Nullen bitte mit eingeben.' : ''],
      [$('neuBeleg'), !neu || !e ? '' : !/^\d{7}$/.test(beleg) ? 'Die Rechnungsnummer hat genau sieben Ziffern – führende Nullen bitte mit eingeben.' : ''],
      [$('grund'), grund.length < 5 ? 'Bitte gib eine Begründung ein (mindestens 5 Zeichen).' : ''],
    ];
    for (const [feld, text] of fehler) feldFehler(feld, text);
    const erster = fehler.find(([, text]) => text);
    if (erster) { erster[0].focus(); return null; }
    const ersatz = !neu ? null : e
      ? { nummer: g.nummer, einloesedatum: tag, betragCent: cent, rechnungsnummer: beleg }
      : { nummer, herkunft: herkunft(), ausgabedatum: tag, ausgangswertCent: cent };
    return { gutschein: g.id, einloesung: e ? e.id : null, grund, ersatz };
  }

  function zeigeErgebnis(b, hinweis) {
    veraltet = false;
    geladen = laden();                 // die Liste hinter dem Dialog ist aktuell, bevor er geschlossen wird
    const voll = b.was === 'einloesung' && b.restwertCent === 0;
    const gross = b.was === 'einloesung' ? (voll ? 'Gutschein vollständig eingelöst: einbehalten und ablegen!' : `Restwert: ${euro(b.restwertCent)}`) : b.ersatz ? `Neuer Wert: ${euro(b.ersatz.ausgangswertCent)}` : 'Gutschein ungültig';
    const tun = b.was === 'einloesung'
      ? (voll ? null : b.warVollstaendig ? 'Der Gutschein war schon vollständig eingelöst und ist jetzt wieder gültig. Bitte heraussuchen, den neuen Restwert eintragen und dem Gast zurückgeben.' : 'Bitte diesen Restwert auf dem Gutschein eintragen.')
      : b.ersatz ? `Bitte prüfe, ob auf dem Gutschein die Nummer ${b.ersatz.nummer} und der Wert ${euro(b.ersatz.ausgangswertCent)} stehen.` : 'Bitte den Gutschein einziehen und entwerten.';
    const fertig = el('button', 'knopf haupt gross', 'Fertig');
    fertig.type = 'button';
    fertig.addEventListener('click', () => dialog.close());
    $('stornoErgebnis').replaceChildren(...[
      hinweis && el('p', 'kasten hinweis', hinweis),
      el('h2', '', b.ersatz ? 'Korrektur gespeichert' : 'Storno gespeichert'),
      el('p', 'ergebnis-gross', gross), tun && el('p', '', tun),
      werte([['Gutscheinnummer', b.nummer], [b.was === 'einloesung' ? 'Stornierte Einlösung' : 'Stornierter Verkauf', euro(b.betragCent)],
        ...(b.ersatz && b.was === 'einloesung' ? [['Neu gebucht', euro(b.ersatz.betragCent)]] : b.ersatz ? [['Neu gebucht', `${b.ersatz.nummer}, ${euro(b.ersatz.ausgangswertCent)}`]] : []), ['Begründung', b.grund]]),
      el('p', 'leise klein', KASSE), fertig].filter(Boolean));
    $('stornoForm').hidden = true;
    $('stornoErgebnis').hidden = false;
    if (!dialog.open) dialog.showModal();
    dialog.scrollTop = 0;
    $('stornoErgebnis').focus();
  }

  $('stornoForm').addEventListener('input', ev => { if (ev.target.id) feldFehler(ev.target); $('stornoMeldung').textContent = ''; zeigeFolge(); });

  $('stornoForm').addEventListener('submit', async ev => {
    ev.preventDefault();
    if (sendet) return;
    const daten = lies();
    if (!daten) return;
    sendet = true;
    $('stornoMeldung').textContent = '';
    $('stornoBuchen').disabled = $('stornoAbbruch').disabled = $('stornoFelder').disabled = true;
    $('stornoBuchen').textContent = 'Wird gebucht …';
    try {
      const r = await buchung.sende(daten);
      if (r) zeigeErgebnis(r.buchung, r.hinweis);
    } catch (f) {
      veraltet ||= Boolean(f.ungeklaert) || f.status === 409;
      $('stornoFelder').disabled = Boolean(f.ungeklaert);   // Ergebnis unbekannt: nur „Erneut versuchen“, bucht höchstens einmal
      zeigeFolge();
      if (f.ungeklaert) $('stornoBuchen').textContent = 'Erneut versuchen';
      const feld = korrektur() && JE_CODE[f.code] || FELD[f.daten.feld];
      if (sitzungWeg(f)) return;
      if (f.ungeklaert) $('stornoMeldung').textContent = f.status ? f.meldung : 'Keine Verbindung. Es ist noch nicht sicher, ob das Storno gespeichert wurde. „Erneut versuchen“ bucht es höchstens einmal.';
      else if (feld && $(feld).offsetParent) { feldFehler($(feld), f.meldung); $(feld).focus(); }
      else $('stornoMeldung').textContent = f.meldung;
    } finally { sendet = false; $('stornoBuchen').disabled = $('stornoAbbruch').disabled = false; }
  });

  $('stornoAbbruch').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', ev => { if (sendet) ev.preventDefault(); });   // Esc-Taste
  dialog.addEventListener('close', async () => {
    if (unterbrochen) return;
    const ziel = e ? `[data-storno="e${e.id}"]` : g ? `[data-storno="g${g.id}"]` : '#suche';
    await (veraltet ? laden() : geladen);
    if (!dialog.open) zurueck(ziel);
  });

  return {
    oeffne,
    /** Sitzung abgelaufen: Dialog weglegen, Eingaben behalten */
    sperre() { if (dialog.open) { unterbrochen = true; dialog.close(); } },
    weiter() { if (unterbrochen) { dialog.showModal(); setTimeout(() => { unterbrochen = false; }); } },
    /** nach dem Neuladen: Was wurde aus einem ungeklärten Storno? → Hinweistext oder '' */
    async klaere() {
      const b = await buchung.klaere();
      if (b) zeigeErgebnis(b, 'Dein letztes Storno war vor dem Neuladen noch ungeklärt. Es wurde gespeichert:');
      return b === null ? 'Dein letztes Storno wurde nicht gespeichert. Bitte noch einmal eingeben.' : '';
    },
  };
}
