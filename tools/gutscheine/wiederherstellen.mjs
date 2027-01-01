// Gutscheinverwaltung – Datensicherung in eine frisch eingerichtete, LEERE Datenbank zurückspielen.
//
//   GUTSCHEINE_BESITZER_URL=postgres://… node tools/gutscheine/wiederherstellen.mjs <sicherung.json>
//
// Jeder Gutschein wird mit allen Einlösungen und Stornos in der ursprünglichen Reihenfolge neu gebucht – durch
// dieselben Prüfungen wie im Betrieb. Alles läuft in einem Vorgang: Stimmt am Ende die Prüfsumme, ein Restwert oder eine Kennzahl nicht, bleibt die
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
  pruefe(a.system === 'tjorven-gutscheine' && a.format === 2 && Array.isArray(a.gutscheine), 'Das ist keine Gutschein-Sicherung.');
  pruefe(crypto.createHash('sha256').update(JSON.stringify(a.gutscheine)).digest('hex') === a.pruefsumme, 'Die Prüfsumme stimmt nicht – die Datei ist beschädigt oder verändert.');
  await c.query('BEGIN');
  await c.query('LOCK TABLE gutscheine.gutschein, gutscheine.einloesung, gutscheine.storno IN EXCLUSIVE MODE');
  const umgebung = (await c.query("SELECT wert FROM gutscheine.meta WHERE schluessel = 'umgebung'")).rows[0]?.wert;
  pruefe(umgebung === a.umgebung, `Die Sicherung stammt aus „${a.umgebung}“, die Datenbank ist „${umgebung}“.`);
  pruefe((await c.query('SELECT 1 FROM gutscheine.gutschein LIMIT 1')).rowCount === 0, 'Die Datenbank enthält bereits Gutscheine – nichts geändert.');
  const anzahl = { einloesung: 0, storno: 0 }, neueId = new Map();   // Vorgangskennung → neue id
  for (const g of a.gutscheine) {
    pruefe(!g.ersetzt || neueId.has(g.ersetzt), `Der Vorgänger von Gutschein ${g.nummer} fehlt.`);
    const { rows: [{ id, fassung }] } = await c.query(
      `INSERT INTO gutscheine.gutschein (nummer, herkunft, ausgabedatum, ausgangswert_cent, vorgang, erfasst_rolle, erfasst_am, ersetzt_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, fassung`,
      [g.nummer, g.herkunft, g.ausgabedatum, g.ausgangswertCent, g.vorgang, g.erfasstRolle, g.erfasstAm, g.ersetzt ? neueId.get(g.ersetzt) : null]);
    pruefe(fassung === g.fassung, `Die Reihenfolge bei Gutschein ${g.nummer} passt nicht.`);
    neueId.set(g.vorgang, id);
    const jeNr = new Map();   // laufende Nummer → neue id der Einlösung
    for (const b of g.buchungen) {
      const bezug = b.art === 'storno' ? b.zuNr : b.ersetztNr;
      pruefe(bezug === null || jeNr.has(bezug), `Ein Bezug bei Gutschein ${g.nummer} fehlt.`);
      const r = b.art === 'storno'
        ? await c.query(
          `INSERT INTO gutscheine.storno (gutschein_id, einloesung_id, grund, vorgang, erfasst_rolle, erfasst_am) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, lfd_nr, betrag_cent, restwert_nach_cent`,
          [id, jeNr.get(bezug) ?? null, b.grund, b.vorgang, b.erfasstRolle, b.erfasstAm])
        : await c.query(
          `INSERT INTO gutscheine.einloesung (gutschein_id, einloesedatum, rechnungsnummer, betrag_cent, vorgang, erfasst_rolle, erfasst_am, ersetzt_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id, lfd_nr, betrag_cent, restwert_nach_cent`,
          [id, b.einloesedatum, b.rechnungsnummer, b.betragCent, b.vorgang, b.erfasstRolle, b.erfasstAm, jeNr.get(bezug) ?? null]);
      const n = r.rows[0];
      pruefe(n.lfd_nr === b.nr && n.betrag_cent === b.betragCent && n.restwert_nach_cent === b.restwertCent, `Der Verlauf von Gutschein ${g.nummer} passt nicht.`);
      if (b.art !== 'storno') jeNr.set(b.nr, n.id);
      anzahl[b.art]++;
    }
  }
  const k = (await c.query('SELECT * FROM gutscheine.kennzahlen')).rows[0];
  pruefe(Object.keys(k).length === Object.keys(a.kennzahlen).length && Object.keys(k).every(n => k[n] === a.kennzahlen[n]), 'Die Kennzahlen passen nicht zur Sicherung.');
  await c.query('COMMIT');
  console.log(`Wiederhergestellt: ${a.gutscheine.length} Gutscheine, ${anzahl.einloesung} Einlösungen, ${anzahl.storno} Stornos.`);
} catch (f) {
  await c.query('ROLLBACK').catch(() => {});
  console.error(f.message); process.exitCode = 1;
} finally { await c.end(); }
