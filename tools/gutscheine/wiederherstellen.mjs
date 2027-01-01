// Gutscheinverwaltung – Datensicherung in eine frisch eingerichtete, LEERE Datenbank zurückspielen.
//
//   GUTSCHEINE_BESITZER_URL=postgres://… node tools/gutscheine/wiederherstellen.mjs <sicherung.json>
//
// Alles läuft in einem Vorgang: Stimmt am Ende die Prüfsumme, ein Restwert oder eine Kennzahl nicht, bleibt die
// Datenbank leer. Eine Datenbank, in der schon Gutscheine stehen, wird nie verändert.

import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';

const [datei] = process.argv.slice(2), besitzer = process.env.GUTSCHEINE_BESITZER_URL;
if (!datei || !besitzer) { console.error('Aufruf: GUTSCHEINE_BESITZER_URL=… node tools/gutscheine/wiederherstellen.mjs <sicherung.json>'); process.exit(1); }

const a = JSON.parse(fs.readFileSync(datei, 'utf8'));
const pruefe = (ok, text) => { if (!ok) throw new Error(text); };
const c = new pg.Client({ connectionString: besitzer });
await c.connect();
try {
  pruefe(a.system === 'tjorven-gutscheine' && a.format === 1 && Array.isArray(a.gutscheine), 'Das ist keine Gutschein-Sicherung.');
  pruefe(crypto.createHash('sha256').update(JSON.stringify(a.gutscheine)).digest('hex') === a.pruefsumme, 'Die Prüfsumme stimmt nicht – die Datei ist beschädigt oder verändert.');
  await c.query('BEGIN');
  await c.query('LOCK TABLE gutscheine.gutschein, gutscheine.einloesung IN EXCLUSIVE MODE');
  const umgebung = (await c.query("SELECT wert FROM gutscheine.meta WHERE schluessel = 'umgebung'")).rows[0]?.wert;
  pruefe(umgebung === a.umgebung, `Die Sicherung stammt aus „${a.umgebung}“, die Datenbank ist „${umgebung}“.`);
  pruefe((await c.query('SELECT 1 FROM gutscheine.gutschein LIMIT 1')).rowCount === 0, 'Die Datenbank enthält bereits Gutscheine – nichts geändert.');
  let einloesungen = 0;
  for (const g of a.gutscheine) {
    const { rows: [{ id }] } = await c.query(
      `INSERT INTO gutscheine.gutschein (nummer, herkunft, ausgabedatum, ausgangswert_cent, vorgang, erfasst_rolle, erfasst_am) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [g.nummer, g.herkunft, g.ausgabedatum, g.ausgangswertCent, g.vorgang, g.erfasstRolle, g.erfasstAm]);
    for (const e of g.einloesungen) {
      const r = await c.query(
        `INSERT INTO gutscheine.einloesung (gutschein_id, einloesedatum, rechnungsnummer, betrag_cent, vorgang, erfasst_rolle, erfasst_am) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING restwert_nach_cent`,
        [id, e.einloesedatum, e.rechnungsnummer, e.betragCent, e.vorgang, e.erfasstRolle, e.erfasstAm]);
      pruefe(r.rows[0].restwert_nach_cent === e.restwertCent, `Restwert von Gutschein ${g.nummer} passt nicht.`);
      einloesungen++;
    }
  }
  const s = (await c.query(`SELECT (SELECT coalesce(sum(ausgangswert_cent), 0)::float8 FROM gutscheine.gutschein) AS aus, (SELECT coalesce(sum(betrag_cent), 0)::float8 FROM gutscheine.einloesung) AS ein`)).rows[0];
  pruefe(s.aus === a.kennzahlen.ausgegebenCent && s.ein === a.kennzahlen.eingeloestCent && a.gutscheine.length === a.kennzahlen.anzahl, 'Die Kennzahlen passen nicht zur Sicherung.');
  await c.query('COMMIT');
  console.log(`Wiederhergestellt: ${a.gutscheine.length} Gutscheine, ${einloesungen} Einlösungen.`);
} catch (f) {
  await c.query('ROLLBACK').catch(() => {});
  console.error(f.message); process.exitCode = 1;
} finally { await c.end(); }
