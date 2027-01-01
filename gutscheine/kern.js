// Gutscheinverwaltung – gemeinsame Teile aller fünf Seiten: Anmeldung, Anfragen, Beträge, sichere Buchung, Anzeige.
//
// Gerechnet und entschieden wird auf dem Server (api/gutscheine). Die Seiten prüfen nur mit, damit Tippfehler
// sofort auffallen. Im Browser bleibt nichts dauerhaft liegen – nur die Kennung einer noch ungeklärten Buchung.

export const $ = id => document.getElementById(id);

export function el(tag, cls, ...inhalt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  e.append(...inhalt.filter(x => x !== null && x !== undefined));
  return e;
}

/* ------------------------------------------------------ Beträge und Datum */

const EURO = new Intl.NumberFormat('de-DE', { style: 'currency', currency: 'EUR' });
export const euro = cent => EURO.format(cent / 100);

/** „50“, „50,5“, „50,00“, „1.250,00“ oder „50.00“ → ganze Cent, sonst null. Ohne Kommarechnung, also exakt. */
export function leseBetrag(text) {
  const t = text.replace(/[\s€]/g, '');
  const m = /^(\d{1,3}(?:\.\d{3})+|\d{1,7})(?:,(\d{0,2}))?$/.exec(t) || /^(\d{1,7})\.(\d{1,2})$/.exec(t);
  return m ? Number(m[1].replace(/\./g, '')) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
}

export const heute = () => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
export const datumDeutsch = iso => iso.split('-').reverse().join('.');

/** Datumsfeld auf heute (deutsche Zeit); wandert über Mitternacht mit, solange es niemand geändert hat */
export function datumsfeld(feld) {
  let vorgabe = '';
  const setze = () => {
    if (feld.matches(':disabled')) return;   // ungeklärte Buchung: Eingaben bleiben, wie sie gesendet wurden
    feld.max = heute();
    if (feld.value === vorgabe || feld.value === '') { vorgabe = heute(); feld.value = vorgabe; }
  };
  const neu = () => { feld.value = vorgabe = ''; setze(); };
  setInterval(() => { if (feld !== document.activeElement) setze(); }, 30000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) setze(); });
  neu();
  return { neu };
}

/* -------------------------------------------------------------- Anfragen */

const KEINE_VERBINDUNG = 'Keine Verbindung zum Server. Bitte die Internetverbindung prüfen und erneut versuchen.';

/** → Antwortdaten; wirft { status, code, meldung, daten }. status 0 = keine Antwort erhalten. */
export async function api(aktion, daten) {
  const optionen = { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(20000) };
  if (daten) Object.assign(optionen, { method: 'POST', headers: { 'X-Tagesabschluss': '1', 'Content-Type': 'application/json' }, body: JSON.stringify(daten) });
  let antwort, inhalt;
  try {
    antwort = await fetch(`/api/gutscheine/${aktion}/`, optionen);
    inhalt = await antwort.json();
  } catch {
    throw { status: 0, code: 'verbindung', meldung: KEINE_VERBINDUNG, daten: {} };
  }
  if (!antwort.ok) throw { status: antwort.status, code: inhalt.code, meldung: inhalt.fehler || 'Das hat nicht geklappt.', daten: inhalt };
  return inhalt;
}

/* -------------------------------------------------------------- Anmeldung */

/**
 * Seite starten: prüft die Anmeldung und zeigt erst danach #app. bereit() läuft einmal nach der ersten Anmeldung,
 * gesperrt() beim Ablauf der Sitzung, erneut() nach jeder weiteren Anmeldung.
 * Läuft die Sitzung mitten in einer Eingabe ab, bleibt das Formular samt Inhalt erhalten.
 */
export async function starte({ rolle = 'mitarbeiter', bereit = () => {}, gesperrt = () => {}, erneut = () => {} } = {}) {
  let gestartet = false;
  const genuegt = r => r === 'verwaltung' || r === rolle;

  function zeige(angemeldet, text = '') {
    $('startMeldung').textContent = '';
    $('anmeldung').hidden = angemeldet;
    $('app').hidden = !angemeldet;
    $('abmelden').hidden = !angemeldet;
    $('anmeldeMeldung').textContent = text;
    if (!angemeldet) { $('passwort').value = ''; $('passwort').focus(); return; }
    if (gestartet) erneut(); else { gestartet = true; bereit(); }
  }

  $('anmeldeForm').addEventListener('submit', async e => {
    e.preventDefault();
    const knopf = $('anmeldeForm').querySelector('button');
    knopf.disabled = true;
    $('anmeldeMeldung').textContent = '';
    try {
      await api('anmelden', { rolle, passwort: $('passwort').value });
      $('passwort').value = '';
      zeige(true);
    } catch (f) { $('anmeldeMeldung').textContent = f.meldung; } finally { knopf.disabled = false; }
  });

  $('abmelden').addEventListener('click', async () => {
    try {
      await api('abmelden', rolle === 'verwaltung' ? { nur: 'verwaltung' } : {});
      location.assign('/gutscheine/');
    } catch (f) { alert(f.meldung); }   // nie „abgemeldet“ vortäuschen
  });

  window.addEventListener('pageshow', e => { if (e.persisted) location.reload(); });   // „Zurück“ zeigt nie alte Guthaben
  abgelaufen = () => { gesperrt(); zeige(false, 'Deine Sitzung ist abgelaufen. Bitte erneut anmelden.'); };

  try {
    const s = await api('sitzung');
    $('testhinweis').hidden = !s.test;
    zeige(genuegt(s.rolle));
  } catch (f) { $('startMeldung').textContent = f.meldung; }
}

let abgelaufen = () => {};
/** true, wenn der Fehler eine abgelaufene Sitzung war (Anmeldung wird dann gezeigt) */
export function sitzungWeg(f) {
  const weg = f.status === 401 || f.code === 'rolle';
  if (weg) abgelaufen();
  return weg;
}

/* -------------------------------------------------------- Sichere Buchung */

/**
 * Buchung mit Vorgangskennung: Dieselbe Kennung gilt so lange, bis der Server den Erfolg bestätigt hat. Egal wie oft
 * gesendet wird (Doppelklick, Funkloch, Neuladen) – der Server bucht höchstens einmal.
 */
export function vorgang(aktion) {
  const platz = `gutscheine-${aktion}`;
  const lies = () => { try { return JSON.parse(sessionStorage.getItem(platz)); } catch { return null; } };
  const merke = v => (v ? sessionStorage.setItem(platz, JSON.stringify(v)) : sessionStorage.removeItem(platz));
  let laeuft = false;
  return {
    /** → { buchung } oder { buchung, hinweis }; wirft bei Ablehnung. f.ungeklaert = Ergebnis unbekannt */
    async sende(daten) {
      if (laeuft) return null;
      laeuft = true;
      const v = lies() || { id: crypto.randomUUID() };
      merke({ ...v, ungeklaert: true });
      try {
        const { buchung } = await api(aktion, { ...daten, vorgang: v.id });
        merke(null);
        return { buchung };
      } catch (f) {
        if (f.code === 'vorgang') { merke(null); return { buchung: f.daten.gespeichert, hinweis: f.meldung }; }
        f.ungeklaert = f.status === 0 || f.status >= 500;
        merke({ ...v, ungeklaert: f.ungeklaert || Boolean(v.ungeklaert) });
        throw f;
      } finally { laeuft = false; }
    },
    /** nach dem Neuladen: Was wurde aus einer ungeklärten Buchung? → buchung, null (nicht gespeichert), undefined (nichts offen) */
    async klaere() {
      const v = lies();
      if (!v?.ungeklaert) return undefined;
      const { buchung } = await api('vorgang', { vorgang: v.id });
      merke(buchung ? null : { id: v.id });
      return buchung;
    },
  };
}

/* ---------------------------------------------------------------- Anzeige */

export const STATUS = { offen: 'Nicht eingelöst', teilweise: 'Teilweise eingelöst', vollstaendig: 'Vollständig eingelöst' };
export const HERKUNFT = { flatpay: 'Flatpay', 'vr-smartguide': 'VR Smartguide' };
export const statusMarke = s => el('span', `marke ${s}`, STATUS[s]);

/** Liste aus Name und Wert */
export function werte(paare, cls = 'werte') {
  const dl = el('dl', cls);
  for (const [name, wert] of paare) dl.append(el('div', '', el('dt', '', name), el('dd', '', wert)));
  return dl;
}

export function verlauf(einloesungen) {
  const kopf = el('tr', '', ...[['Einlösedatum'], ['Rechnungsnummer'], ['Betrag', 'zahl'], ['Restwert danach', 'zahl']].map(([t, c]) => { const th = el('th', c || '', t); th.scope = 'col'; return th; }));
  const zeilen = einloesungen.map(e => el('tr', '', ...[['Einlösedatum', datumDeutsch(e.datum)], ['Rechnungsnummer', e.rechnungsnummer], ['Betrag', euro(e.betragCent), 'zahl'], ['Restwert danach', euro(e.restwertCent), 'zahl']]
    .map(([name, t, c]) => { const td = el('td', c || '', t); td.dataset.name = name; return td; })));
  return el('table', 'verlauf', el('thead', '', kopf), el('tbody', '', ...zeilen));
}

/** Fehler an einem Feld zeigen (leerer Text = weg) */
export function feldFehler(feld, text = '') {
  const huelle = feld.closest('.feld'), p = huelle.querySelector('.feld-fehler');
  huelle.classList.toggle('fehler', Boolean(text));
  p.textContent = text;
  if (text) feld.setAttribute('aria-invalid', 'true'); else feld.removeAttribute('aria-invalid');
}
