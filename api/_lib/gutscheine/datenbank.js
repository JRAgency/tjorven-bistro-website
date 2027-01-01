// Gutscheinverwaltung – Zugriff auf die Postgres-Datenbank (nur serverseitig).
//
//   GUTSCHEINE_DATABASE_URL   Verbindung der eingeschränkten Rolle gutscheine_app (darf nur lesen und anfügen)
//
// Die Rechenregeln stehen in der Datenbank selbst (tools/gutscheine/schema.sql): Jede Einlösung ist EIN Befehl,
// der den Gutschein sperrt, den Restwert prüft und bucht – ganz oder gar nicht.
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
  SELECT g.nummer, g.herkunft, to_char(g.ausgabedatum, 'YYYY-MM-DD') AS ausgabedatum, g.ausgangswert_cent,
         coalesce((SELECT json_agg(json_build_object(
                     'datum', to_char(e.einloesedatum, 'YYYY-MM-DD'), 'rechnungsnummer', e.rechnungsnummer,
                     'betragCent', e.betrag_cent, 'restwertCent', e.restwert_nach_cent) ORDER BY e.lfd_nr)
                   FROM gutscheine.einloesung e WHERE e.gutschein_id = g.id), '[]'::json) AS einloesungen
  FROM gutscheine.gutschein g`;

function alsGutschein(z) {
  const eingeloestCent = z.einloesungen.reduce((s, e) => s + e.betragCent, 0);
  const restwertCent = z.ausgangswert_cent - eingeloestCent;
  return {
    nummer: z.nummer, herkunft: z.herkunft, ausgabedatum: z.ausgabedatum, ausgangswertCent: z.ausgangswert_cent,
    eingeloestCent, restwertCent,
    status: restwertCent === 0 ? 'vollstaendig' : eingeloestCent > 0 ? 'teilweise' : 'offen',
    einloesungen: z.einloesungen,
  };
}

/** Gutschein samt Verlauf oder null */
export async function finde(nummer) {
  const r = await (await db()).query(`${AUSWAHL} WHERE g.nummer_norm = $1`, [norm(nummer)]);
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

const KENNZAHLEN = `
  WITH stand AS (
    SELECT g.ausgangswert_cent AS wert, coalesce(sum(e.betrag_cent), 0) AS eingeloest
    FROM gutscheine.gutschein g LEFT JOIN gutscheine.einloesung e ON e.gutschein_id = g.id GROUP BY g.id)
  SELECT coalesce(sum(wert), 0)::float8 AS ausgegeben, coalesce(sum(eingeloest), 0)::float8 AS eingeloest,
         coalesce(sum(wert - eingeloest), 0)::float8 AS offen, count(*)::int AS anzahl,
         count(*) FILTER (WHERE wert > eingeloest)::int AS mit_restwert, count(*) FILTER (WHERE wert = eingeloest)::int AS vollstaendig
  FROM stand`;

const alsKennzahlen = k => ({
  ausgegebenCent: k.ausgegeben, eingeloestCent: k.eingeloest, offenCent: k.offen,
  anzahl: k.anzahl, mitRestwert: k.mit_restwert, vollstaendig: k.vollstaendig,
});

export async function uebersicht() {
  return aufEinemStand(async c => {
    const liste = await c.query(`${AUSWAHL} ORDER BY g.id DESC`);
    const zahlen = await c.query(KENNZAHLEN);
    const sicherung = await c.query('SELECT zeit, gutscheine FROM gutscheine.sicherung ORDER BY id DESC LIMIT 1');
    return { gutscheine: liste.rows.map(alsGutschein), kennzahlen: alsKennzahlen(zahlen.rows[0]), letzteSicherung: sicherung.rows[0]?.zeit ?? null };
  });
}

/* ----------------------------------------------------------------- Buchen */

const AUS_DB = {
  GU001: [409, 'betrag', 'Ungültiger Betrag!'],
  GU002: [409, 'vollstaendig', 'Dieser Gutschein ist bereits vollständig eingelöst.'],
  GU003: [400, 'datum', 'Das Datum liegt in der Zukunft.'],
  GU005: [400, 'datum', 'Das Einlösedatum liegt vor dem Ausgabedatum des Gutscheins.'],
};

function uebersetze(f) {
  if (AUS_DB[f.code]) return new Buchungsfehler(...AUS_DB[f.code]);
  if (f.code === '23505' && f.constraint === 'gutschein_nummer_eindeutig') return new Buchungsfehler(409, 'vergeben', 'Diese Gutscheinnummer ist bereits vergeben.');
  if (f.code === '23505' && f.constraint === 'einloesung_beleg_eindeutig') return new Buchungsfehler(409, 'beleg', 'Mit diesem Kassenbeleg wurde dieser Gutschein schon einmal eingelöst. Bitte prüfe die Rechnungsnummer.');
  return f;
}

/** schon gespeicherte Buchung derselben Vorgangskennung: gleich → anzeigen, anders → klar ablehnen */
function wiederholung(alt, neu) {
  const gleich = Object.keys(alt.daten).every(k => (k === 'nummer' ? norm(alt.daten.nummer) === norm(neu.nummer) : alt.daten[k] === neu[k]));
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

/** was wurde unter dieser Vorgangskennung gespeichert? (nach Neuladen mit offener Anfrage) */
export async function zuVorgang(vorgang) {
  const p = await db();
  return ((await verkaufZu(p, vorgang)) || (await einloesungZu(p, vorgang)))?.ergebnis ?? null;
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

export const verkaufe = (d, rolle) => buche(d, verkaufZu, p => p.query(
  'INSERT INTO gutscheine.gutschein (nummer, herkunft, ausgabedatum, ausgangswert_cent, vorgang, erfasst_rolle) VALUES ($1, $2, $3, $4, $5, $6)',
  [d.nummer, d.herkunft, d.ausgabedatum, d.ausgangswertCent, d.vorgang, rolle]));

export const loeseEin = (d, rolle) => buche(d, einloesungZu, async p => {
  const r = await p.query(
    `INSERT INTO gutscheine.einloesung (gutschein_id, einloesedatum, rechnungsnummer, betrag_cent, vorgang, erfasst_rolle)
     SELECT id, $2, $3, $4, $5, $6 FROM gutscheine.gutschein WHERE nummer_norm = $1`,
    [norm(d.nummer), d.einloesedatum, d.rechnungsnummer, d.betragCent, d.vorgang, rolle]);
  if (r.rowCount !== 1) throw new Buchungsfehler(404, 'unbekannt', 'Diese Gutscheinnummer ist nicht bekannt.');
});

/* --------------------------------------------------------- Datensicherung */

const ZEIT = spalte => `to_char(${spalte} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`;

/** vollständiger Abzug aller Buchungen mit Prüfsumme; zurückspielen: tools/gutscheine/wiederherstellen.mjs */
export async function abzug() {
  const { gutscheine, kennzahlen } = await aufEinemStand(async c => ({
    gutscheine: (await c.query(`
      SELECT g.nummer, g.herkunft, to_char(g.ausgabedatum, 'YYYY-MM-DD') AS ausgabedatum, g.ausgangswert_cent AS "ausgangswertCent",
             g.vorgang, g.erfasst_rolle AS "erfasstRolle", ${ZEIT('g.erfasst_am')} AS "erfasstAm",
             coalesce((SELECT json_agg(json_build_object(
                         'einloesedatum', to_char(e.einloesedatum, 'YYYY-MM-DD'), 'rechnungsnummer', e.rechnungsnummer,
                         'betragCent', e.betrag_cent, 'restwertCent', e.restwert_nach_cent, 'vorgang', e.vorgang,
                         'erfasstRolle', e.erfasst_rolle, 'erfasstAm', ${ZEIT('e.erfasst_am')}) ORDER BY e.lfd_nr)
                       FROM gutscheine.einloesung e WHERE e.gutschein_id = g.id), '[]'::json) AS einloesungen
      FROM gutscheine.gutschein g ORDER BY g.id`)).rows,
    kennzahlen: alsKennzahlen((await c.query(KENNZAHLEN)).rows[0]),
  }));
  return {
    format: 1, system: 'tjorven-gutscheine', umgebung: umgebung(), erstellt: new Date().toISOString(), kennzahlen,
    pruefsumme: crypto.createHash('sha256').update(JSON.stringify(gutscheine)).digest('hex'), gutscheine,
  };
}

export async function merkeSicherung(ziel, a) {
  await (await db()).query('INSERT INTO gutscheine.sicherung (ziel, gutscheine, pruefsumme) VALUES ($1, $2, $3)', [ziel, a.gutscheine.length, a.pruefsumme]);
}

/* --------------------------------------------------------- Anmeldeversuche */

const FENSTER = "interval '15 minutes'";

/** Versuch zuerst eintragen, dann zählen – auch viele gleichzeitige Versuche rutschen so nicht durch */
export async function merkeVersuch(geraet, rolle) {
  const p = await db();
  await p.query(`INSERT INTO gutscheine.anmeldeversuch (geraet, rolle, erfolg)
                 SELECT $1, $2, false WHERE (SELECT count(*) FROM gutscheine.anmeldeversuch WHERE zeit > now() - ${FENSTER}) < 1000`, [geraet, rolle]);   // Flut nicht mitschreiben
  const r = await p.query(`
    SELECT count(*) FILTER (WHERE geraet = $1 AND id > coalesce((SELECT max(id) FROM gutscheine.anmeldeversuch WHERE geraet = $1 AND erfolg), 0))::int AS geraet,
           count(*)::int AS alle,
           greatest(1, ceil(extract(epoch FROM min(zeit) FILTER (WHERE geraet = $1) + ${FENSTER} - now()) / 60))::int AS minuten
    FROM gutscheine.anmeldeversuch WHERE NOT erfolg AND zeit > now() - ${FENSTER}`, [geraet]);
  return r.rows[0];
}

export async function merkeErfolg(geraet, rolle) {
  const p = await db();
  await p.query('INSERT INTO gutscheine.anmeldeversuch (geraet, rolle, erfolg) VALUES ($1, $2, true)', [geraet, rolle]);
  await p.query("DELETE FROM gutscheine.anmeldeversuch WHERE zeit < now() - interval '24 hours'");
}
