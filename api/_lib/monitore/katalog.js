// Monitor 4 „Heute bei uns“ – alle Angebote, die in der Verwaltung (/monitor/admin/) an- und
// abgeschaltet werden können. Reihenfolge hier = Reihenfolge auf dem Monitor und in der Liste.
//
// Neues Angebot: Eintrag ergänzen (id nur Kleinbuchstaben, Ziffern und Bindestriche, nie
// wiederverwenden) und neu deployen. In der Verwaltung erscheint es sofort, aktiv ist es erst
// nach dem Einschalten (oder bei standard: true, solange noch nie gespeichert wurde).
// Entfernt (Version 4, auf Wunsch des Bistros) und deshalb gesperrt: weihnachtswaffel, kuerbissuppe,
// gemuese-wrap, saisonangebot, brezel – alte gespeicherte Schalter dieser Kennungen werden ignoriert.
//
//   art    'produkt' (Speise/Getränk, steht mit Preis in der Liste), 'event' (Feier mit QR-Code, steht in
//          der Liste), 'info' (feste Information wie die Öffnungszeiten – nie in der Liste) oder 'frei'
//          (freie Kachel aus der Verwaltung: Freitext oder Produkt mit Preis, Farbe, optional ein Bild)
//   bild   vorhandenes Foto (keine KI-Bilder); ohne Bild zeigt der Monitor eine Textkarte
//   pos    Bildausschnitt (CSS object-position)
//   zoom   nur den oberen Teil des Bildes zeigen (Faktor; Kindergeburtstag: Deckblatt ohne dessen Schrift)
//   preis  genau wie auf der Karte geschrieben (eine Nachkommastelle, „2.0 | 3.0“)
//   unter  kurze Zeile unter dem Titel (optional)
//   punkte nur für die ganz große Darstellung (1 aktives Angebot)
//   qr     Schlüssel aus QRS
//   zeilen/klein  Text einer Info-Kachel (groß / darunter klein)
//
// Preise nur dort, wo sie bestätigt sind. Stichpunkte der Feiern 1:1 wie auf Monitor 1 (Abholmonitor).
// Lasagne ist hier ein normales, von Hand schaltbares Angebot – unabhängig von der Lasagne-Regel
// auf Monitor 2.
//
// Gemeinsame Daten (dieselben wie Monitore 2/3 und Startseite, Ordner daten/): Preis und Foto der Lasagne
// und der Zimtschnecke kommen aus daten/speisen.js, Texte und Fotos der Feiern aus daten/feiern.js, der Text
// der Kachel „Öffnungszeiten“ wird bei jeder Anfrage aus daten/oeffnungszeiten.js erzeugt. Hier stehen nur die
// übrigen Monitor-4-Angebote (Apfelkuchen, Mousse) und die Darstellung (Bildausschnitt, QR).
//
//   bildSchmal  eigener Ausschnitt desselben Fotos für hochkant stehende Kacheln (drei Angebote nebeneinander,
//               581 × 814 px) – Monitor 4 nimmt ihn statt „bild“, sobald die Kachel höher als breit ist.
//               Nur die Lasagne: Teller und Salatschale stehen im Querformat nebeneinander, ein Hochkant-
//               Ausschnitt per „pos“ allein zeigte je nach Bildschirm fast nur den Salat. Datei aus
//               daten/speisen.js (hochkant). pos '50% 30%': eine Kachel (sehr breit) zeigt Schale und
//               Lasagne ganz, zwei Kacheln bzw. die Bildfolge links (fast quadratisch) mittig.
//
// Monitor 2 nach 16 Uhr (NACH16 in daten/speisen.js): die Verwaltung speichert nur, welche dieser Produkte
// heute angeboten werden (nach16: { id: true/false }); fehlt ein Wert, ist das Produkt eingeschaltet.

import { speise, ZIMTSCHNECKE, NACH16 } from '../../../daten/speisen.js';
import { feier } from '../../../daten/feiern.js';
import { monitorKachel } from '../../../daten/oeffnungszeiten.js';
import { heuteInBerlin } from '../../../monitor/kalender-bw.js';

const LASAGNE = speise('lasagne');

/** eine Feier aus daten/feiern.js als Monitor-4-Angebot (mit Bildausschnitt, Zoom und QR-Code) */
function feierAngebot(id, darstellung, qr) {
  const f = feier(id);
  return { id, titel: f.titel, art: 'event', bild: f.bild.datei, ...darstellung, unter: f.unter, punkte: f.punkte, qr, standard: true };
}

export const QRS = {
  catering: { bild: '/monitor/qr/qr-catering-broschuere.svg', text: 'tjorven-bistro.de/catering/broschuere' },
  kindergeburtstag: { bild: '/monitor/qr/qr-kindergeburtstag.svg', text: 'tjorven-bistro.de/kindergeburtstag' },
};

export const KATALOG = [
  { id: 'frei-1', titel: 'Freie Kachel 1', art: 'frei', standard: false },
  { id: 'frei-2', titel: 'Freie Kachel 2', art: 'frei', standard: false },
  { id: 'frei-3', titel: 'Freie Kachel 3', art: 'frei', standard: false },
  { id: 'frei-4', titel: 'Freie Kachel 4', art: 'frei', standard: false },
  { id: 'zimtschnecke', titel: ZIMTSCHNECKE.name, art: 'produkt', bild: ZIMTSCHNECKE.bild.datei, pos: '50% 60%', preis: ZIMTSCHNECKE.preis, standard: false },
  { id: 'apfelkuchen', titel: 'Apfelkuchen', art: 'produkt', standard: false },
  { id: 'mousse-au-chocolat', titel: 'Mousse au Chocolat', art: 'produkt', preis: '2.0', standard: false },
  { id: 'lasagne', titel: LASAGNE.kurz, art: 'produkt', bild: LASAGNE.bild.datei, pos: '50% 30%', bildSchmal: LASAGNE.bild.hochkant, preis: LASAGNE.preis, standard: false },
  feierAngebot('kindergeburtstag', { pos: '45% 0%', zoom: 2.3 }, 'kindergeburtstag'),
  feierAngebot('familienfeiern', { pos: '50% 30%' }, 'catering'),
  feierAngebot('feiern-im-bistro', { pos: '50% 40%' }, 'catering'),
  // Text immer für den heutigen Tag (deutsche Zeit) aus den zentralen Öffnungszeiten
  { id: 'oeffnungszeiten', titel: 'Öffnungszeiten', art: 'info',
    get zeilen() { return monitorKachel(heuteInBerlin()).zeilen; },
    get klein() { return monitorKachel(heuteInBerlin()).klein; },
    standard: false },
];

export const IDS = new Set(KATALOG.map(k => k.id));
/** freie Kacheln (Inhalt kommt aus der Verwaltung) */
export const FREI_IDS = KATALOG.filter(k => k.art === 'frei').map(k => k.id);

/** Grenzen (Verwaltung und Server prüfen dasselbe) */
export const FREI_MAX_ZEICHEN = 160;
export const FREI_MAX_ZEILEN = 6;
export const NAME_MAX_ZEICHEN = 40;
export const UEBERSCHRIFT_MAX_ZEICHEN = 40;
export const UEBERSCHRIFT_STANDARD = 'Heute bei uns';
/** Typ einer freien Kachel: Freitext (nie in der Preisliste) oder Produkt mit Preis (immer in der Preisliste) */
export const FREI_TYPEN = ['text', 'produkt'];
/** Hintergrund einer freien Kachel: Bistro-Grün (Standard) oder Markenrot */
export const FREI_FARBEN = ['gruen', 'rot'];
/** Lasagne auf Monitor 1 (Folie im Abholmonitor) und – davon getrennt gespeichert – auf Monitor 2 (Speisekarte):
 *  'auto' = Lasagne-Regel (monitor/lasagne.js), 'immer' (Verwaltung: „Immer“ bzw. „Anzeigen“), 'nie' („Nie“ bzw. „Ausblenden“) */
export const LASAGNE_MODI = ['auto', 'immer', 'nie'];
/** Produkte von Monitor 2 nach 16 Uhr (Kennungen aus daten/speisen.js) – je ein Schalter in der Verwaltung */
export const NACH16_IDS = NACH16.map(e => e.id);
/** Sonderzeit „Ende der warmen Küche“ für Monitor 2 – gilt nur an ihrem Datum (deutsche Zeit, entscheidet der Monitor) */
export const UHRZEIT_MUSTER = /^([01]\d|2[0-3]):[0-5]\d$/;
const istDatum = d => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) && new Date(d + 'T12:00:00Z').toISOString().slice(0, 10) === d;
/** gespeicherte Sonderzeit → { datum: 'JJJJ-MM-TT', bis: 'HH:MM' } oder null (= automatisch); Ungültiges = null */
export function sonderzeit(w) {
  return w && typeof w === 'object' && !Array.isArray(w) && istDatum(w.datum) && typeof w.bis === 'string' && UHRZEIT_MUSTER.test(w.bis) ? { datum: w.datum, bis: w.bis } : null;
}
/** hochgeladenes Bild einer freien Kachel: SHA-256 des Inhalts + Endung (liegt privat unter monitore/bilder/) */
export const BILD_MUSTER = /^[0-9a-f]{64}\.(jpg|png|webp)$/;
/** öffentliche Adresse eines hochgeladenen Bildes (ausgeliefert von /api/monitore/specials/) */
export const bildAdresse = id => '/api/monitore/specials/?bild=' + id;

const ohneSteuerzeichen = t => t.replace(/[^\P{C}\n]/gu, '');   // Steuer-, Format- (z. B. Richtungswechsel), private und unbelegte Zeichen

/**
 * Text einer freien Kachel vereinheitlichen: Zeilenumbrüche, keine Steuer- oder unsichtbaren
 * Formatzeichen, Leerzeichen zusammengefasst, Zeilen ohne Rand, höchstens eine Leerzeile am Stück.
 * → { text } oder { fehler } (zu lang / zu viele Zeilen). Kein HTML: der Monitor setzt den Text
 * ausschließlich als reinen Text (textContent).
 */
export function bereinigeFreitext(roh) {
  if (typeof roh !== 'string') return { fehler: 'Der Text ist ungültig.' };
  if (roh.length > 2000) return { fehler: `Der Text ist zu lang (höchstens ${FREI_MAX_ZEICHEN} Zeichen).` };
  let t = roh.normalize('NFC').replace(/\r\n?|[\u2028\u2029\u0085]/g, '\n').replace(/\t/g, ' ');
  t = ohneSteuerzeichen(t);
  const zeilen = t.split('\n').map(z => z.replace(/\s+/g, ' ').trim());
  const sauber = [];
  for (const z of zeilen) if (z !== '' || (sauber.length && sauber[sauber.length - 1] !== '')) sauber.push(z);
  while (sauber.length && sauber[sauber.length - 1] === '') sauber.pop();
  const text = sauber.join('\n');
  if ([...text.replace(/\n/g, '')].length > FREI_MAX_ZEICHEN) return { fehler: `Der Text ist zu lang (höchstens ${FREI_MAX_ZEICHEN} Zeichen).` };
  if (sauber.length > FREI_MAX_ZEILEN) return { fehler: `Der Text hat zu viele Zeilen (höchstens ${FREI_MAX_ZEILEN}).` };
  return { text };
}

/** einzeiliger Text (Produktname, Überschrift): wie oben bereinigt, Zeilenumbrüche werden Leerzeichen → { text } | { fehler } */
export function bereinigeZeile(roh, max) {
  if (typeof roh !== 'string' || roh.length > 500) return { fehler: `Der Text ist zu lang (höchstens ${max} Zeichen).` };
  const text = ohneSteuerzeichen(roh.normalize('NFC').replace(/[\r\n\t\u2028\u2029\u0085]/g, ' ')).replace(/\s+/g, ' ').trim();
  if ([...text].length > max) return { fehler: `Der Text ist zu lang (höchstens ${max} Zeichen).` };
  return { text };
}

/**
 * Preis wie auf der Karte: eine Nachkommastelle, höchstens zwei Preise („2.0 | 3.0“).
 * Nimmt auch „3,50 €“, „3“ oder „2 / 3“ an → { preis } ('' = kein Preis) | { fehler }
 */
export function bereinigePreis(roh) {
  const hinweis = 'Den Preis bitte wie auf der Karte eingeben, z. B. 3.5 oder 2.0 | 3.0.';
  if (typeof roh !== 'string' || roh.length > 40) return { fehler: hinweis };
  const t = roh.normalize('NFKC').replace(/€|euro?/gi, '').replace(/\s+/g, '');
  if (t === '') return { preis: '' };
  const teile = t.split(/[|/]/);
  if (teile.length > 2) return { fehler: hinweis };
  const aus = [];
  for (const teil of teile) {
    const m = teil.match(/^(\d{1,3})(?:[.,](\d{1,2}))?$/);
    if (!m) return { fehler: hinweis };
    const nach = m[2] || '0';
    if (nach.length === 2 && nach[1] !== '0') return { fehler: 'Preise haben auf der Karte genau eine Nachkommastelle, z. B. 3.5.' };
    const preis = `${Number(m[1])}.${nach[0]}`;
    if (Number(preis) <= 0) return { fehler: hinweis };
    aus.push(preis);
  }
  return { preis: aus.join(' | ') };
}

/** aktiv-Zustand je Angebot: gespeicherter Wert, sonst Standard aus dem Katalog */
export function zustand(gespeichert) {
  const aktiv = (gespeichert && gespeichert.aktiv) || {};
  return KATALOG.map(k => ({ id: k.id, aktiv: typeof aktiv[k.id] === 'boolean' ? aktiv[k.id] : k.standard }));
}

/**
 * gespeicherte freie Kacheln → { id: { typ, text, name, preis, farbe, bild } } (beim Lesen erneut geprüft;
 * fehlend/ungültig = leerer Freitext, grün, ohne Bild). Liest auch ältere Stände: format 2 (nur der Text
 * als Zeichenkette) und format 3 ({ text, farbe, bild } – damals gab es nur Freitext und zwei Kacheln).
 */
export function freieKacheln(gespeichert) {
  const frei = (gespeichert && gespeichert.frei && typeof gespeichert.frei === 'object') ? gespeichert.frei : {};
  return Object.fromEntries(FREI_IDS.map(id => {
    const k = frei[id];
    const roh = typeof k === 'string' ? { text: k } : (k && typeof k === 'object' ? k : {});
    return [id, {
      typ: FREI_TYPEN.includes(roh.typ) ? roh.typ : 'text',
      text: bereinigeFreitext(roh.text).text || '',
      name: bereinigeZeile(roh.name, NAME_MAX_ZEICHEN).text || '',
      preis: bereinigePreis(roh.preis).preis || '',
      farbe: FREI_FARBEN.includes(roh.farbe) ? roh.farbe : 'gruen',
      bild: typeof roh.bild === 'string' && BILD_MUSTER.test(roh.bild) ? roh.bild : null,
    }];
  }));
}

/** Einstellungen für alle Monitore: eigene Überschrift von Monitor 4 ('' = Standard), „Kleines Bistro“,
 *  die Lasagne-Folie des Abholmonitors und die Lasagne auf der Speisekarte (Monitor 2) – zwei getrennte Werte,
 *  fehlen sie in älteren Ständen → 'auto' –, die Produkte von Monitor 2 nach 16 Uhr (fehlt ein Wert → eingeschaltet)
 *  und die Sonderzeit für das Ende der warmen Küche auf Monitor 2 (fehlt → null = automatisch) */
export function einstellungen(gespeichert) {
  const g = gespeichert && typeof gespeichert === 'object' ? gespeichert : {};
  const n16 = g.nach16 && typeof g.nach16 === 'object' && !Array.isArray(g.nach16) ? g.nach16 : {};
  return {
    ueberschrift: bereinigeZeile(g.ueberschrift, UEBERSCHRIFT_MAX_ZEICHEN).text || '',
    kleinesBistro: g.kleinesBistro === true,
    lasagneAbholmonitor: LASAGNE_MODI.includes(g.lasagneAbholmonitor) ? g.lasagneAbholmonitor : 'auto',
    lasagneSpeisekarte: LASAGNE_MODI.includes(g.lasagneSpeisekarte) ? g.lasagneSpeisekarte : 'auto',
    nach16: Object.fromEntries(NACH16_IDS.map(id => [id, typeof n16[id] === 'boolean' ? n16[id] : true])),
    warmeKueche: sonderzeit(g.warmeKueche),
  };
}

/** eine freie Kachel für den Monitor: Produkt wie ein festes Produkt (mit Farbe), Freitext als art 'frei'; leer → null */
function freiAnzeige(id, f) {
  const bild = f.bild ? { bild: bildAdresse(f.bild) } : {};
  if (f.typ === 'produkt') return f.name && f.preis ? { id, art: 'produkt', titel: f.name, preis: f.preis, farbe: f.farbe, frei: true, ...bild } : null;
  return f.text || f.bild ? { id, art: 'frei', zeilen: f.text ? f.text.split('\n') : [], farbe: f.farbe, ...bild } : null;   // leer: Verwaltung lässt das nicht zu
}

/** nur die Anzeigedaten der aktiven Angebote (für den öffentlichen Monitor) */
export function anzeige(gespeichert) {
  const an = new Set(zustand(gespeichert).filter(z => z.aktiv).map(z => z.id));
  const frei = freieKacheln(gespeichert);
  return KATALOG.filter(k => an.has(k.id)).flatMap(({ standard, qr, titel, ...k }) => {
    if (k.art === 'frei') { const a = freiAnzeige(k.id, frei[k.id]); return a ? [a] : []; }
    return [qr ? { ...k, titel, qr: QRS[qr] } : { ...k, titel }];
  });
}

/** öffentliche Antwort für die Monitore 1–4 (Monitor 1 liest nur lasagneAbholmonitor, Monitor 2 zusätzlich
 *  lasagneSpeisekarte, nach16 und warmeKueche). warmeKueche geht mit Datum hinaus: ob sie heute gilt, entscheidet
 *  der Monitor – die Antwort liegt bis zu einer Stunde im CDN und darf nach Mitternacht nicht falsch werden. */
export function oeffentlich(gespeichert) {
  const { ueberschrift, kleinesBistro, lasagneAbholmonitor, lasagneSpeisekarte, nach16, warmeKueche } = einstellungen(gespeichert);
  return { angebote: anzeige(gespeichert), ueberschrift: ueberschrift || UEBERSCHRIFT_STANDARD, kleinesBistro, lasagneAbholmonitor, lasagneSpeisekarte, nach16, warmeKueche };
}
