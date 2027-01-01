// Verwaltung: Kennzahlen, alle Gutscheine mit aufklappbarem Verlauf, Datensicherung. Nur lesen – es gibt hier
// absichtlich keine Möglichkeit, Buchungen zu ändern oder zu löschen.
import { $, el, api, euro, datumDeutsch, starte, sitzungWeg, verlauf, statusMarke, STATUS, HERKUNFT } from '/gutscheine/kern.js';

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
const aufgeklappt = new Set();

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
}

/* ----------------------------------------------------------------- Liste */

const gesucht = g => {
  const s = $('suche').value.replace(/\s/g, '').toUpperCase();
  return !s || [g.nummer, ...g.einloesungen.map(e => e.rechnungsnummer)].some(n => n.replace(/\s/g, '').toUpperCase().includes(s));
};

function zeile(g) {
  const zelle = (name, cls, ...inhalt) => { const td = el('td', cls, ...inhalt); td.dataset.name = name; return td; };
  const offen = aufgeklappt.has(g.nummer) && g.einloesungen.length > 0;
  const aktion = el('td', 'aktion');
  if (g.einloesungen.length) {
    const n = g.einloesungen.length, knopf = el('button', 'auf', `${n} ${n === 1 ? 'Einlösung' : 'Einlösungen'}`);
    knopf.type = 'button';
    knopf.setAttribute('aria-expanded', String(offen));
    knopf.addEventListener('click', () => {
      if (!aufgeklappt.delete(g.nummer)) aufgeklappt.add(g.nummer);
      zeichne();
      document.querySelector(`[data-gutschein="${CSS.escape(g.nummer)}"] .auf`)?.focus({ preventScroll: true });
    });
    aktion.append(knopf);
  }
  const tr = el('tr', offen ? 'offen-zeile' : '',
    zelle('Gutscheinnummer', '', el('strong', '', g.nummer)), zelle('Rechnungsnummer des Kaufs', '', el('span', '', g.nummer, el('span', 'herkunft', HERKUNFT[g.herkunft]))), zelle('Ausgabedatum', '', datumDeutsch(g.ausgabedatum)),
    zelle('Ausgangswert', 'zahl', euro(g.ausgangswertCent)), zelle('Eingelöst', 'zahl', euro(g.eingeloestCent)), zelle('Restwert', 'zahl', el('strong', '', euro(g.restwertCent))), zelle('Status', '', statusMarke(g.status)), aktion);
  tr.dataset.gutschein = g.nummer;
  if (!offen) return [tr];
  const td = el('td', 'verlaufszelle', verlauf(g.einloesungen));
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

async function lade() {
  try {
    const d = await api('uebersicht');
    alle = d.gutscheine.map((g, platz) => ({ ...g, platz }));   // platz 0 = zuletzt erfasst
    $('meldung').textContent = '';
    $('stand').textContent = `Stand ${new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' })} Uhr, aktualisiert sich selbst`;
    zeigeKennzahlen(d.kennzahlen);
    zeigeSicherung(d.letzteSicherung);
    const aktiv = document.activeElement;
    if (!$('tabelle').contains(aktiv) && !$('filter').contains(aktiv) || !$('tabelle').childElementCount) zeichne();   // niemandem den Knopf unter dem Finger wegziehen
  } catch (f) {
    if (!sitzungWeg(f)) $('meldung').textContent = alle.length ? `${f.meldung} Angezeigt wird der Stand von vorhin.` : f.meldung;
  }
}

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
  gesperrt() { alle = []; for (const id of ['tabelle', 'kennzahlen', 'filter']) $(id).replaceChildren(); },   // nichts im Hintergrund stehen lassen
  erneut: lade,
  bereit() {
    test = !$('testhinweis').hidden;
    lade();
    const sichtbarLaden = () => { if (!document.hidden && !$('app').hidden) lade(); };
    setInterval(sichtbarLaden, AKTUALISIEREN_MS);
    document.addEventListener('visibilitychange', sichtbarLaden);
  },
});
