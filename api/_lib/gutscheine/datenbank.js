// Gutscheinverwaltung – Zugriff auf die Postgres-Datenbank (nur serverseitig).
//
//   GUTSCHEINE_DATABASE_URL   Verbindung der eingeschränkten Rolle gutscheine_app (darf nur lesen und anfügen)
//
// Die Rechenregeln stehen in der Datenbank selbst (tools/gutscheine/schema.sql): Jede Einlösung ist EIN Befehl,
// der den Gutschein sperrt, den Restwert prüft und bucht – ganz oder gar nicht.
//
// Fehler werden nie überschrieben: Ein Storno ist eine eigene Gegenbuchung mit Begründung. Eine Korrektur ist ein
// Storno plus die richtige Buchung in EINEM Vorgang – scheitert ein Teil, wird nichts gespeichert.
//
// Wiederholte Anfragen: Jede Buchung trägt eine Vorgangskennung (UUID) der Seite. Kommt dieselbe Kennung noch
// einmal (Doppelklick, Funkloch, „Erneut versuchen“), wird nichts gebucht, sondern die gespeicherte Buchung gezeigt.

import crypto from 'node:crypto';
import pg from 'pg';
import { attachDatabasePool } from '@vercel/functions';
import { norm } from './regeln.js';

let pool = null;
let passt = null;

/** Fachlicher Fehler mit HTTP-Status und Kennwort; alles andere gilt als Störung */
export class Buchungsfehler extends Error {
  constructor(status, code, meldung, extra = {}) { super(meldung); this.status = status; this.code = code; this.extra = extra; }
}

export const istEingerichtet = () => Boolean(process.env.GUTSCHEINE_DATABASE_URL);
/** Vorschau und lokal = Testdatenbank, Produktion = echte Datenbank */
export const umgebung = () => (process.env.VERCEL_ENV === 'production' ? 'echt' : 'test');

function verbindung() {
  if (pool) return pool;
  pool = new pg.Pool({
    connectionString: process.env.GUTSCHEINE_DATABASE_URL,
    max: 4,
    idleTimeoutMillis: 5000,
    connectionTimeoutMillis: 10000,
    query_timeout: 12000,
  });
  pool.on('error', f => console.error(`[gutscheine] Verbindung: ${f.code || f.name}`));   // unbenutzte Verbindung getrennt
  attachDatabasePool(pool);
  return pool;
}

/** Datenbank der falschen Umgebung nie benutzen: Testbuchungen landen nie im Echtbestand und umgekehrt */
async function db() {
  const p = verbindung();
  passt ??= p.query("SELECT wert FROM gutscheine.meta WHERE schluessel = 'umgebung'").then(r => r.rows[0]?.wert === umgebung());
  let ok;
  try { ok = await passt; } catch (f) { passt = null; throw f; }
  if (!ok) { passt = null; throw new Buchungsfehler(503, 'umgebung', 'Die Gutscheinverwaltung ist falsch verbunden. Bitte nichts buchen und Bescheid geben.'); }
  return p;
}

/* ------------------------------------------------------------------ Lesen */

const AUSWAHL = `
  SELECT g.id::int AS id, g.nummer, g.fassung, g.herkunft, to_char(g.ausgabedatum, 'YYYY-MM-DD') AS ausgabedatum, g.ausgangswert_cent,
         (SELECT a.nummer FROM gutscheine.gutschein a WHERE a.id = g.ersetzt_id) AS ersetzt,
         (SELECT n.nummer FROM gutscheine.gutschein n WHERE n.ersetzt_id = g.id) AS ersetzt_durch,
         coalesce((SELECT json_agg(json_build_object(
                     'id', e.id, 'nr', e.lfd_nr, 'datum', to_char(e.einloesedatum, 'YYYY-MM-DD'), 'rechnungsnummer', e.rechnungsnummer,
                     'betragCent', e.betrag_cent, 'restwertCent', e.restwert_nach_cent, 'korrektur', e.ersetzt_id IS NOT NULL,
                     'storniert', EXISTS (SELECT 1 FROM gutscheine.storno s WHERE s.einloesung_id = e.id)) ORDER BY e.lfd_nr)
                   FROM gutscheine.einloesung e WHERE e.gutschein_id = g.id), '[]'::json) AS einloesungen,
         coalesce((SELECT json_agg(json_build_object(
                     'nr', s.lfd_nr, 'zuNr', e.lfd_nr, 'rechnungsnummer', e.rechnungsnummer,
                     'datum', to_char(s.erfasst_am AT TIME ZONE 'Europe/Berlin', 'YYYY-MM-DD'),
                     'betragCent', s.betrag_cent, 'restwertCent', s.restwert_nach_cent, 'grund', s.grund) ORDER BY s.lfd_nr)
                   FROM gutscheine.storno s LEFT JOIN gutscheine.einloesung e ON e.id = s.einloesung_id WHERE s.gutschein_id = g.id), '[]'::json) AS stornos
  FROM gutscheine.gutschein g`;

/** intern = Verwaltung: mit Buchungskennungen und Begründungen der Stornos */
function alsGutschein(z, intern = false) {
  const storniert = z.stornos.some(s => s.zuNr === null);
  const eingeloestCent = z.einloesungen.reduce((s, e) => s + (e.storniert ? 0 : e.betragCent), 0);
  const restwertCent = storniert ? 0 : z.ausgangswert_cent - eingeloestCent;
  return {
    ...(intern && { id: z.id }), nummer: z.nummer, fassung: z.fassung, herkunft: z.herkunft, ausgabedatum: z.ausgabedatum, ausgangswertCent: z.ausgangswert_cent,
    eingeloestCent, restwertCent,
    status: storniert ? 'storniert' : restwertCent === 0 ? 'vollstaendig' : eingeloestCent > 0 ? 'teilweise' : 'offen',
    ersetzt: z.ersetzt, ersetztDurch: z.ersetzt_durch,
    einloesungen: z.einloesungen.map(({ id, ...e }) => (intern ? { id, ...e } : e)),
    stornos: z.stornos.map(({ grund, ...s }) => (intern ? { ...s, grund } : s)),
  };
}

/** Gutschein samt Verlauf oder null; nach Storno und Neuerfassung derselben Nummer zählt die neueste Fassung */
export async function finde(nummer) {
  const r = await (await db()).query(`${AUSWAHL} WHERE g.nummer_norm = $1 ORDER BY g.fassung DESC LIMIT 1`, [norm(nummer)]);
  return r.rows[0] ? alsGutschein(r.rows[0]) : null;
}

/** mehrere Abfragen auf EINEM unveränderlichen Stand (Liste und Kennzahlen passen immer zusammen) */
async function aufEinemStand(lesen) {
  const c = await (await db()).connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const ergebnis = await lesen(c);
    await c.query('COMMIT');
    c.release();
    return ergebnis;
  } catch (f) {
    c.release(true);   // Verbindung verwerfen statt in unklarem Zustand weiterzugeben
    throw f;
  }
}

const KENNZAHLEN = 'SELECT * FROM gutscheine.kennzahlen';   // stornierte Buchungen zählen nicht mit, siehe schema.sql

export async function uebersicht() {
  return aufEinemStand(async c => {
    const liste = await c.query(`${AUSWAHL} ORDER BY g.id DESC`);
    const zahlen = await c.query(KENNZAHLEN);
    const sicherung = await c.query('SELECT zeit, gutscheine FROM gutscheine.sicherung ORDER BY id DESC LIMIT 1');
    return { gutscheine: liste.rows.map(z => alsGutschein(z, true)), kennzahlen: zahlen.rows[0], letzteSicherung: sicherung.rows[0]?.zeit ?? null };
  });
}

/* ----------------------------------------------------------------- Buchen */

const AUS_DB = {
  GU001: [409, 'betrag', 'Ungültiger Betrag!'],
  GU002: [409, 'vollstaendig', 'Dieser Gutschein ist bereits vollständig eingelöst.'],
  GU003: [400, 'datum', 'Das Datum liegt in der Zukunft.'],
  GU004: [404, 'unbekannt', 'Diese Buchung gibt es nicht.'],
  GU005: [400, 'datum', 'Das Einlösedatum liegt vor dem Ausgabedatum des Gutscheins.'],
  GU006: [409, 'storniert', 'Dieser Gutschein wurde storniert und ist nicht mehr gültig.'],
  GU007: [409, 'schon_storniert', 'Diese Buchung wurde bereits storniert. Es wurde nichts geändert.'],
  GU008: [409, 'eingeloest', 'Dieser Gutschein wurde bereits eingelöst. Bitte zuerst alle Einlösungen einzeln stornieren, danach den Verkauf.'],
  GU010: [409, 'beleg', 'Mit diesem Kassenbeleg wurde dieser Gutschein schon einmal eingelöst. Bitte prüfe die Rechnungsnummer.'],
  GU012: [409, 'vergeben', 'Diese Gutscheinnummer ist bereits vergeben.'],
};
// Zwei gleichzeitige Anfragen kommen beide an der Prüfung vorbei – dann entscheidet der Eindeutigkeitsindex.
const DOPPELT = {
  gutschein_nummer_eindeutig: 'GU012', einloesung_beleg_eindeutig: 'GU010',
  storno_einloesung_einmal: 'GU007', storno_verkauf_einmal: 'GU007', gutschein_ersetzt_einmal: 'GU007', einloesung_ersetzt_einmal: 'GU007',
};

function uebersetze(f) {
  const bekannt = AUS_DB[f.code === '23505' ? DOPPELT[f.constraint] : f.code];
  return bekannt ? new Buchungsfehler(...bekannt) : f;
}

/** schon gespeicherte Buchung derselben Vorgangskennung: gleich → anzeigen, anders → klar ablehnen */
function wiederholung(alt, neu) {
  const passt = (a, n) => Object.keys(a).every(k => (k === 'nummer' ? norm(a.nummer) === norm(n.nummer)
    : a[k] && typeof a[k] === 'object' ? Boolean(n[k]) && passt(a[k], n[k]) : a[k] === n[k]));
  const gleich = passt(alt.daten, neu);
  if (gleich) return { ...alt.ergebnis, wiederholt: true };
  throw new Buchungsfehler(409, 'vorgang', 'Deine vorige Eingabe war bereits gespeichert. Die geänderte Eingabe wurde nicht gebucht.', { gespeichert: alt.ergebnis });
}

async function verkaufZu(p, vorgang) {
  const r = await p.query(`SELECT nummer, herkunft, to_char(ausgabedatum, 'YYYY-MM-DD') AS ausgabedatum, ausgangswert_cent AS "ausgangswertCent"
                           FROM gutscheine.gutschein WHERE vorgang = $1`, [vorgang]);
  return r.rows[0] ? { daten: r.rows[0], ergebnis: { art: 'verkauf', ...r.rows[0] } } : null;
}

async function einloesungZu(p, vorgang) {
  const r = await p.query(`SELECT g.nummer, to_char(e.einloesedatum, 'YYYY-MM-DD') AS einloesedatum, e.rechnungsnummer, e.betrag_cent AS "betragCent", e.restwert_nach_cent AS "restwertCent"
                           FROM gutscheine.einloesung e JOIN gutscheine.gutschein g ON g.id = e.gutschein_id WHERE e.vorgang = $1`, [vorgang]);
  if (!r.rows[0]) return null;
  const { restwertCent, ...daten } = r.rows[0];
  return { daten, ergebnis: { art: 'einloesung', ...daten, restwertCent } };
}

/** Storno samt Ersatzbuchung; beide tragen dieselbe Vorgangskennung */
async function stornoZu(p, vorgang) {
  const r = await p.query(`SELECT s.gutschein_id::int AS gutschein, s.einloesung_id::int AS einloesung, s.grund, g.nummer, e.rechnungsnummer,
                                  s.betrag_cent AS "betragCent", s.restwert_nach_cent AS "restwertCent"
                           FROM gutscheine.storno s JOIN gutscheine.gutschein g ON g.id = s.gutschein_id LEFT JOIN gutscheine.einloesung e ON e.id = s.einloesung_id
                           WHERE s.vorgang = $1`, [vorgang]);
  if (!r.rows[0]) return null;
  const { gutschein, einloesung, grund, nummer, rechnungsnummer, betragCent, restwertCent } = r.rows[0];
  const neu = await (einloesung ? einloesungZu : verkaufZu)(p, vorgang);
  return {
    daten: { gutschein, einloesung, grund, ersatz: neu?.daten ?? null },
    ergebnis: {
      art: 'storno', was: einloesung ? 'einloesung' : 'verkauf', nummer, rechnungsnummer, betragCent, grund,
      warVollstaendig: Boolean(einloesung) && restwertCent === betragCent,   // davor war der Restwert 0,00 €
      restwertCent: neu?.ergebnis.restwertCent ?? restwertCent, ersatz: neu?.ergebnis ?? null,
    },
  };
}

/** was wurde unter dieser Vorgangskennung gespeichert? (nach Neuladen mit offener Anfrage) */
export async function zuVorgang(vorgang) {
  const p = await db();
  return ((await stornoZu(p, vorgang)) || (await verkaufZu(p, vorgang)) || (await einloesungZu(p, vorgang)))?.ergebnis ?? null;
}

async function buche(d, suche, einfuegen) {
  const p = await db();
  const schon = await suche(p, d.vorgang);
  if (schon) return wiederholung(schon, d);
  try {
    await einfuegen(p);
  } catch (f) {
    // dieselbe Anfrage lief parallel und war schneller → deren Ergebnis zeigen
    const inzwischen = f.code ? await suche(p, d.vorgang) : null;
    if (inzwischen) return wiederholung(inzwischen, d);
    throw uebersetze(f);
  }
  return (await suche(p, d.vorgang)).ergebnis;
}

const neuerVerkauf = (p, d, rolle, ersetzt = null) => p.query(
  'INSERT INTO gutscheine.gutschein (nummer, herkunft, ausgabedatum, ausgangswert_cent, vorgang, erfasst_rolle, ersetzt_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
  [d.nummer, d.herkunft, d.ausgabedatum, d.ausgangswertCent, d.vorgang, rolle, ersetzt]);

export const verkaufe = (d, rolle) => buche(d, verkaufZu, p => neuerVerkauf(p, d, rolle));

export const loeseEin = (d, rolle) => buche(d, einloesungZu, async p => {
  const r = await p.query(
    `INSERT INTO gutscheine.einloesung (gutschein_id, einloesedatum, rechnungsnummer, betrag_cent, vorgang, erfasst_rolle)
     SELECT id, $2, $3, $4, $5, $6 FROM gutscheine.gutschein WHERE nummer_norm = $1 ORDER BY fassung DESC LIMIT 1`,
    [norm(d.nummer), d.einloesedatum, d.rechnungsnummer, d.betragCent, d.vorgang, rolle]);
  if (r.rowCount !== 1) throw new Buchungsfehler(404, 'unbekannt', 'Diese Gutscheinnummer ist nicht bekannt.');
});

/** Eine Korrektur muss zur stornierten Buchung gehören und etwas ändern */
async function pruefeErsatz(c, d) {
  const r = d.einloesung
    ? await c.query(`SELECT g.nummer, to_char(e.einloesedatum, 'YYYY-MM-DD') AS einloesedatum, e.betrag_cent AS "betragCent", e.rechnungsnummer
                     FROM gutscheine.einloesung e JOIN gutscheine.gutschein g ON g.id = e.gutschein_id WHERE e.id = $1 AND g.id = $2`, [d.einloesung, d.gutschein])
    : await c.query(`SELECT nummer, herkunft, to_char(ausgabedatum, 'YYYY-MM-DD') AS ausgabedatum, ausgangswert_cent AS "ausgangswertCent" FROM gutscheine.gutschein WHERE id = $1`, [d.gutschein]);
  const alt = r.rows[0];
  if (!alt) throw new Buchungsfehler(...AUS_DB.GU004);
  if (d.einloesung && norm(alt.nummer) !== norm(d.ersatz.nummer)) throw new Buchungsfehler(400, 'nummer', 'Die Korrektur gehört zu einem anderen Gutschein. Bitte hier nur stornieren und die Einlösung beim richtigen Gutschein neu eintragen.');
  if (Object.keys(alt).every(k => alt[k] === d.ersatz[k])) throw new Buchungsfehler(400, 'unveraendert', 'Die korrigierten Angaben sind mit der bisherigen Buchung identisch. Bitte ändere mindestens eine Angabe.');
}

/** Gegenbuchung zu einem Verkauf oder einer Einlösung, auf Wunsch mit der richtigen Buchung – zusammen oder gar nicht */
export const storniere = (d, rolle) => buche(d, stornoZu, async p => {
  const c = await p.connect();
  try {
    await c.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    if (d.ersatz) await pruefeErsatz(c, d);
    await c.query('INSERT INTO gutscheine.storno (gutschein_id, einloesung_id, grund, vorgang, erfasst_rolle) VALUES ($1, $2, $3, $4, $5)',
      [d.gutschein, d.einloesung, d.grund, d.vorgang, rolle]);
    if (d.ersatz && d.einloesung) {
      await c.query('INSERT INTO gutscheine.einloesung (gutschein_id, einloesedatum, rechnungsnummer, betrag_cent, vorgang, erfasst_rolle, ersetzt_id) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [d.gutschein, d.ersatz.einloesedatum, d.ersatz.rechnungsnummer, d.ersatz.betragCent, d.vorgang, rolle, d.einloesung]);
    } else if (d.ersatz) await neuerVerkauf(c, { ...d.ersatz, vorgang: d.vorgang }, rolle, d.gutschein);
    await c.query('COMMIT');
    c.release();
  } catch (f) {
    const sauber = await c.query('ROLLBACK').then(() => true, () => false);
    c.release(!sauber);   // gestörte Verbindung verwerfen
    throw f;
  }
});

/* --------------------------------------------------------- Datensicherung */

const ZEIT = spalte => `to_char(${spalte} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** vollständiger Abzug aller Buchungen mit Prüfsumme; zurückspielen: tools/gutscheine/wiederherstellen.mjs */
export async function abzug() {
  // buchungen in der ursprünglichen Reihenfolge; ersetzt/zu verweisen auf die Vorgangskennung bzw. laufende Nummer
  const { gutscheine, kennzahlen } = await aufEinemStand(async c => ({
    gutscheine: (await c.query(`
      SELECT g.nummer, g.fassung, g.herkunft, to_char(g.ausgabedatum, 'YYYY-MM-DD') AS ausgabedatum, g.ausgangswert_cent AS "ausgangswertCent",
             g.vorgang, g.erfasst_rolle AS "erfasstRolle", ${ZEIT('g.erfasst_am')} AS "erfasstAm",
             (SELECT a.vorgang FROM gutscheine.gutschein a WHERE a.id = g.ersetzt_id) AS ersetzt,
             coalesce((SELECT json_agg(b.buchung ORDER BY b.nr) FROM (
                 SELECT e.lfd_nr AS nr, json_build_object(
                          'art', 'einloesung', 'nr', e.lfd_nr, 'einloesedatum', to_char(e.einloesedatum, 'YYYY-MM-DD'), 'rechnungsnummer', e.rechnungsnummer,
                          'betragCent', e.betrag_cent, 'restwertCent', e.restwert_nach_cent, 'vorgang', e.vorgang,
                          'erfasstRolle', e.erfasst_rolle, 'erfasstAm', ${ZEIT('e.erfasst_am')},
                          'ersetztNr', (SELECT a.lfd_nr FROM gutscheine.einloesung a WHERE a.id = e.ersetzt_id)) AS buchung
                 FROM gutscheine.einloesung e WHERE e.gutschein_id = g.id
                 UNION ALL
                 SELECT s.lfd_nr, json_build_object(
                          'art', 'storno', 'nr', s.lfd_nr, 'zuNr', (SELECT a.lfd_nr FROM gutscheine.einloesung a WHERE a.id = s.einloesung_id),
                          'betragCent', s.betrag_cent, 'restwertCent', s.restwert_nach_cent, 'grund', s.grund, 'vorgang', s.vorgang,
                          'erfasstRolle', s.erfasst_rolle, 'erfasstAm', ${ZEIT('s.erfasst_am')})
                 FROM gutscheine.storno s WHERE s.gutschein_id = g.id) b), '[]'::json) AS buchungen
      FROM gutscheine.gutschein g ORDER BY g.id`)).rows,
    kennzahlen: (await c.query(KENNZAHLEN)).rows[0],
  }));
  return {
    format: 2, system: 'tjorven-gutscheine', umgebung: umgebung(), erstellt: new Date().toISOString(), kennzahlen,
    pruefsumme: crypto.createHash('sha256').update(JSON.stringify(gutscheine)).digest('hex'), gutscheine,
  };
}

/** letzte automatische Sicherung fehlt seit über 36 Stunden (leere Datenbank zählt nicht) */
export async function sicherungFehlt() {
  const r = await (await db()).query(`SELECT coalesce(coalesce((SELECT max(zeit) FROM gutscheine.sicherung), (SELECT min(erfasst_am) FROM gutscheine.gutschein))
                                                      < now() - interval '36 hours', false) AS fehlt`);
  return r.rows[0].fehlt;
}

export async function merkeSicherung(ziel, a) {
  await (await db()).query('INSERT INTO gutscheine.sicherung (ziel, gutscheine, pruefsumme) VALUES ($1, $2, $3)', [ziel, a.gutscheine.length, a.pruefsumme]);
}

/* --------------------------------------------------------- Anmeldeversuche */

const FENSTER = "interval '15 minutes'";
const ZAEHLT = `NOT erfolg AND zeit > now() - ${FENSTER}`;
const EIGENE = `geraet = $1 AND rolle = $2 AND ${ZAEHLT}
  AND id > coalesce((SELECT max(id) FROM gutscheine.anmeldeversuch WHERE geraet = $1 AND rolle = $2 AND erfolg), 0)`;

/**
 * Versuch zuerst eintragen, dann zählen – auch viele gleichzeitige Versuche rutschen so nicht durch.
 * Gezählt wird je Gerät und Rolle: Eine gelungene Mitarbeiter-Anmeldung setzt die Fehlversuche bei der Verwaltung nicht
 * zurück. In die Gesamtzahl geht jedes Gerät höchstens mit hoechstens ein, sonst könnte ein einzelnes alle aussperren.
 */
export async function merkeVersuch(geraet, rolle, hoechstens) {
  const p = await db();
  await p.query(`INSERT INTO gutscheine.anmeldeversuch (geraet, rolle, erfolg)
                 SELECT $1, $2, false WHERE (SELECT count(*) FROM gutscheine.anmeldeversuch WHERE ${EIGENE}) < 50`, [geraet, rolle]);   // Flut nicht mitschreiben
  const r = await p.query(`
    SELECT (SELECT count(*) FROM gutscheine.anmeldeversuch WHERE ${EIGENE})::int AS geraet,
           (SELECT coalesce(sum(least(n, $3::int)), 0) FROM (SELECT count(*) AS n FROM gutscheine.anmeldeversuch WHERE ${ZAEHLT} GROUP BY geraet, rolle) je)::int AS alle,
           EXISTS (SELECT 1 FROM gutscheine.anmeldeversuch WHERE geraet = $1 AND rolle = $2 AND erfolg) AS bekannt,
           greatest(1, ceil(extract(epoch FROM (SELECT min(zeit) FROM gutscheine.anmeldeversuch WHERE ${EIGENE}) + ${FENSTER} - now()) / 60))::int AS minuten`, [geraet, rolle, hoechstens]);
  return r.rows[0];
}

export async function merkeErfolg(geraet, rolle) {
  const p = await db();
  await p.query('INSERT INTO gutscheine.anmeldeversuch (geraet, rolle, erfolg) VALUES ($1, $2, true)', [geraet, rolle]);
  await p.query("DELETE FROM gutscheine.anmeldeversuch WHERE zeit < now() - CASE WHEN erfolg THEN interval '14 days' ELSE interval '24 hours' END");
}
