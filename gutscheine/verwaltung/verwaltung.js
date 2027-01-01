// Verwaltung: Kennzahlen, alle Gutscheine mit aufklappbarem Verlauf, Storno und Korrektur, Datensicherung. Es gibt
// absichtlich keine Möglichkeit, Buchungen zu ändern oder zu löschen – Fehler werden gegengebucht (storno.js).
import { $, el, api, euro, datumDeutsch, starte, sitzungWeg, verlauf, statusMarke, STATUS, HERKUNFT } from '/gutscheine/kern.js';
import { stornoDialog } from '/gutscheine/verwaltung/storno.js';

const JE_SEITE = 100, AKTUALISIEREN_MS = 60000;
const text = (a, b) => a.localeCompare(b, 'de', { numeric: true });
const SPALTEN = [
  { id: 'nummer', name: 'Gutscheinnummer', vergleich: (a, b) => text(a.nummer, b.nummer) },
  { id: 'rechnung', name: 'Rechnungsnummer des Kaufs', vergleich: (a, b) => text(a.herkunft, b.herkunft) || text(a.nummer, b.nummer) },
  { id: 'datum', name: 'Ausgabedatum', vergleich: (a, b) => (a.ausgabedatum < b.ausgabedatum ? -1 : a.ausgabedatum > b.ausgabedatum ? 1 : b.platz - a.platz) },
  { id: 'wert', name: 'Ausgangswert', zahl: true, vergleich: (a, b) => a.ausgangswertCent - b.ausgangswertCent },
  { id: 'eingeloest', name: 'Eingelöst', zahl: true, vergleich: (a, b) => a.eingeloestCent - b.eingeloestCent },
  { id: 'rest', name: 'Restwert', zahl: true, vergleich: (a, b) => a.restwertCent - b.restwertCent },
  { id: 'status', name: 'Status', vergleich: (a, b) => Object.keys(STATUS).indexOf(a.status) - Object.keys(STATUS).indexOf(b.status) },
];
const SORTIERUNGEN = [['datum', -1, 'Neueste zuerst'], ['datum', 1, 'Älteste zuerst'], ['rest', -1, 'Höchster Restwert'], ['wert', -1, 'Höchster Ausgangswert'], ['nummer', 1, 'Gutscheinnummer']];

let alle = [], filter = 'alle', sort = ['datum', -1], sichtbar = JE_SEITE, test = false;
const aufgeklappt = new Set();   // id der Gutscheine – eine Nummer kann nach einem Storno zweimal vorkommen

/* ------------------------------------------------------------ Kennzahlen */

function zeigeKennzahlen(k) {
  $('kennzahlen').replaceChildren(...[
    ['Ausgegebener Gutscheinwert gesamt', euro(k.ausgegebenCent)],
    ['Eingelöster Wert gesamt', euro(k.eingeloestCent)],
    ['Offener Wert gesamt', euro(k.offenCent)],
    ['Erfasste Gutscheine gesamt', String(k.anzahl)],
    ['Gutscheine mit Restguthaben', String(k.mitRestwert)],
    ['Vollständig eingelöste Gutscheine', String(k.vollstaendig)],
  ].map(([name, wert]) => el('div', '', el('dt', '', name), el('dd', '', wert))));
  const teile = [[k.stornierteVerkaeufe, 'stornierter Verkauf', 'stornierte Verkäufe', k.stornierteVerkaeufeCent], [k.stornierteEinloesungen, 'stornierte Einlösung', 'stornierte Einlösungen', k.stornierteEinloesungenCent]]
    .filter(([n]) => n).map(([n, eins, viele, cent]) => `${n} ${n === 1 ? eins : viele} (${euro(cent)})`);
  $('storniertZeile').textContent = teile.length ? `In diesen Zahlen nicht mitgezählt: ${teile.join(' und ')}.` : '';
}

/* ----------------------------------------------------------------- Liste */

const gesucht = g => {
  const s = $('suche').value.replace(/\s/g, '').toUpperCase();
  return !s || [g.nummer, ...g.einloesungen.map(e => e.rechnungsnummer)].some(n => n.replace(/\s/g, '').toUpperCase().includes(s));
};

function stornoKnopf(g, e, text) {
  const b = el('button', 'knopf klein leise', text);
  b.type = 'button';
  b.dataset.storno = e ? `e${e.id}` : `g${g.id}`;
  b.addEventListener('click', () => storno.oeffne(g, e));
  return b;
}

/** aufgeklappter Bereich: Verlauf, Zusammenhänge nach Korrekturen, Storno des Verkaufs */
function einzelheiten(g) {
  const wirksam = g.einloesungen.some(e => !e.storniert);
  return [
    g.einloesungen.length || g.stornos.length ? verlauf(g, e => stornoKnopf(g, e, 'Stornieren / korrigieren')) : el('p', 'leise', 'Noch nicht eingelöst.'),
    g.ersetzt ? el('p', 'leise', `Korrektur: ersetzt den stornierten Verkauf ${g.ersetzt}.`) : null,
    g.ersetztDurch ? el('p', 'leise', `Neu erfasst als Gutschein ${g.ersetztDurch}.`) : null,
    g.status === 'storniert' ? null : wirksam ? el('p', 'leise klein', 'Der Verkauf selbst lässt sich erst stornieren, wenn alle Einlösungen storniert sind.') : el('p', '', stornoKnopf(g, null, 'Verkauf stornieren / korrigieren')),
  ].filter(Boolean);
}

function zeile(g) {
  const zelle = (name, cls, ...inhalt) => { const td = el('td', cls, ...inhalt); td.dataset.name = name; return td; };
  const offen = aufgeklappt.has(g.id), n = g.einloesungen.filter(e => !e.storniert).length;
  const knopf = el('button', 'auf', n ? `${n} ${n === 1 ? 'Einlösung' : 'Einlösungen'}` : 'Details');
  knopf.type = 'button';
  knopf.setAttribute('aria-expanded', String(offen));
  knopf.addEventListener('click', () => {
    if (!aufgeklappt.delete(g.id)) aufgeklappt.add(g.id);
    zeichne();
    document.querySelector(`[data-id="${g.id}"] .auf`)?.focus({ preventScroll: true });
  });
  const tr = el('tr', `${offen ? 'offen-zeile' : ''} ${g.status === 'storniert' ? 'ungueltig' : ''}`.trim(),
    zelle('Gutscheinnummer', '', el('strong', '', g.nummer)), zelle('Rechnungsnummer des Kaufs', '', el('span', '', g.nummer, el('span', 'herkunft', HERKUNFT[g.herkunft]))), zelle('Ausgabedatum', '', datumDeutsch(g.ausgabedatum)),
    zelle('Ausgangswert', 'zahl', g.status === 'storniert' ? el('s', '', euro(g.ausgangswertCent)) : euro(g.ausgangswertCent)), zelle('Eingelöst', 'zahl', euro(g.eingeloestCent)), zelle('Restwert', 'zahl', el('strong', '', euro(g.restwertCent))), zelle('Status', '', statusMarke(g.status)), el('td', 'aktion', knopf));
  tr.dataset.gutschein = g.nummer;
  tr.dataset.id = g.id;
  if (!offen) return [tr];
  const td = el('td', 'verlaufszelle', ...einzelheiten(g));
  td.colSpan = SPALTEN.length + 1;
  return [tr, el('tr', 'verlaufszeile', td)];
}

function zeichne() {
  const gefunden = alle.filter(gesucht), treffer = gefunden.filter(g => filter === 'alle' || g.status === filter);
  const { vergleich } = SPALTEN.find(s => s.id === sort[0]);
  treffer.sort((a, b) => vergleich(a, b) * sort[1] || a.platz - b.platz);

  $('filter').replaceChildren(...[['alle', 'Alle'], ...Object.entries(STATUS)].map(([id, name]) => {
    const b = el('button', '', `${name} (${id === 'alle' ? gefunden.length : gefunden.filter(g => g.status === id).length})`);
    b.type = 'button'; b.setAttribute('aria-pressed', String(filter === id));
    b.addEventListener('click', () => { filter = id; sichtbar = JE_SEITE; zeichne(); $('filter').querySelector('[aria-pressed=true]').focus(); });
    return b;
  }));
  $('sortierung').value = SORTIERUNGEN.findIndex(s => s[0] === sort[0] && s[1] === sort[1]);
  $('anzahl').textContent = !alle.length ? '' : `${Math.min(sichtbar, treffer.length)} von ${treffer.length} ${treffer.length === 1 ? 'Gutschein' : 'Gutscheinen'} angezeigt`;
  $('mehr').hidden = treffer.length <= sichtbar;

  if (!treffer.length) { $('tabelle').replaceChildren(el('p', 'leise', alle.length ? 'Kein Gutschein passt zu Suche und Filter.' : 'Noch keine Gutscheine gespeichert.')); return; }
  const kopf = el('tr', '', ...SPALTEN.map(s => {
    const th = el('th', s.zahl ? 'zahl' : ''), b = el('button', '', s.name);
    th.scope = 'col'; b.type = 'button';
    if (sort[0] === s.id) th.setAttribute('aria-sort', sort[1] > 0 ? 'ascending' : 'descending');
    b.addEventListener('click', () => { sort = [s.id, sort[0] === s.id ? -sort[1] : s.zahl || s.id === 'datum' ? -1 : 1]; zeichne(); document.querySelector('th[aria-sort] button').focus(); });
    th.append(b);
    return th;
  }), el('th', '', 'Verlauf'));
  $('tabelle').replaceChildren(el('table', 'liste', el('thead', '', kopf), el('tbody', '', ...treffer.slice(0, sichtbar).flatMap(zeile))));
}

/* ----------------------------------------------------------------- Laden */

function zeigeSicherung(zeit) {
  const s = $('sicherung');
  s.className = '';
  if (test) s.textContent = 'In der Testversion läuft keine automatische Sicherung. Im echten Betrieb wird jede Nacht gesichert.';
  else if (zeit && Date.now() - new Date(zeit) < 36 * 3600000) s.textContent = `Letzte automatische Sicherung: ${new Date(zeit).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Berlin' })} Uhr.`;
  else { s.className = 'meldung'; s.textContent = zeit ? `Achtung: Die letzte automatische Sicherung ist vom ${new Date(zeit).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' })}. Bitte Bescheid geben und hier von Hand sichern.` : 'Es gibt noch keine automatische Sicherung. Bitte hier von Hand sichern.'; }
}

async function lade(immerZeichnen = false) {
  try {
    const d = await api('uebersicht');
    alle = d.gutscheine.map((g, platz) => ({ ...g, platz }));   // platz 0 = zuletzt erfasst
    $('meldung').textContent = '';
    $('stand').textContent = `Stand ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr, aktualisiert sich selbst`;
    zeigeKennzahlen(d.kennzahlen);
    zeigeSicherung(d.letzteSicherung);
    const aktiv = document.activeElement;
    if (immerZeichnen || !$('tabelle').contains(aktiv) && !$('filter').contains(aktiv) || !$('tabelle').childElementCount) zeichne();   // niemandem den Knopf unter dem Finger wegziehen
  } catch (f) {
    if (!sitzungWeg(f)) $('meldung').textContent = alle.length ? `${f.meldung} Angezeigt wird der Stand von vorhin.` : f.meldung;
  }
}

const storno = stornoDialog({
  laden: () => lade(true),
  zurueck: ziel => (document.querySelector(ziel) || $('suche')).focus({ preventScroll: true }),
});

$('sortierung').replaceChildren(...SORTIERUNGEN.map(([, , name], i) => new Option(name, i)));
$('sortierung').addEventListener('change', () => { sort = SORTIERUNGEN[$('sortierung').value].slice(0, 2); zeichne(); });
$('suche').addEventListener('input', () => { sichtbar = JE_SEITE; zeichne(); });
$('mehr').addEventListener('click', () => { sichtbar += JE_SEITE; zeichne(); });

$('sichern').addEventListener('click', async () => {
  $('sichern').disabled = true;
  $('meldung').textContent = '';
  try {
    const inhalt = await api('datensicherung');
    const a = el('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(inhalt)], { type: 'application/json' }));
    a.download = `gutscheine-sicherung-${inhalt.erstellt.slice(0, 10)}${inhalt.umgebung === 'test' ? '-TEST' : ''}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
  } catch (f) { if (!sitzungWeg(f)) $('meldung').textContent = f.meldung; } finally { $('sichern').disabled = false; }
});

starte({
  rolle: 'verwaltung',
  gesperrt() { storno.sperre(); alle = []; for (const id of ['tabelle', 'kennzahlen', 'storniertZeile', 'filter']) $(id).replaceChildren(); },   // nichts im Hintergrund stehen lassen
  erneut() { lade(); storno.weiter(); },
  bereit() {
    test = !$('testhinweis').hidden;
    lade().then(() => storno.klaere()).then(text => { if (text) $('meldung').textContent = text; }, f => { if (!sitzungWeg(f)) $('meldung').textContent = f.meldung; });
    const sichtbarLaden = () => { if (!document.hidden && !$('app').hidden) lade(); };
    setInterval(sichtbarLaden, AKTUALISIEREN_MS);
    document.addEventListener('visibilitychange', sichtbarLaden);
  },
});
