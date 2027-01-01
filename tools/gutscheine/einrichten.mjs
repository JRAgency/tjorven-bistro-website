// Gutscheinverwaltung – leere Datenbank einrichten: Rolle gutscheine_app, Schema, Kennzeichnung „test“ oder „echt“.
//
//   GUTSCHEINE_BESITZER_URL=postgres://… node tools/gutscheine/einrichten.mjs --umgebung test --ausgabe <datei>
//
// GUTSCHEINE_BESITZER_URL = Verbindung des Datenbank-Besitzers; sie gehört NICHT in das Vercel-Projekt.
// Bei Neon die Adresse mit „-pooler“ nehmen: Die Anwendung bekommt denselben Host und teilt sich so wenige Verbindungen.
// In <datei> (nur für dich lesbar) steht danach GUTSCHEINE_DATABASE_URL für die eingeschränkte Rolle der Anwendung.
// Ist das Schema schon da, bricht das Skript ab – vorhandene Gutscheine werden nie angefasst.

import crypto from 'node:crypto';
import fs from 'node:fs';
import pg from 'pg';

const arg = name => { const i = process.argv.indexOf('--' + name); return i > 0 ? process.argv[i + 1] : undefined; };
const umgebung = arg('umgebung'), ausgabe = arg('ausgabe'), besitzer = process.env.GUTSCHEINE_BESITZER_URL;
if (!['test', 'echt'].includes(umgebung) || !ausgabe || !besitzer) {
  console.error('Aufruf: GUTSCHEINE_BESITZER_URL=… node tools/gutscheine/einrichten.mjs --umgebung test|echt --ausgabe <datei>');
  process.exit(1);
}

const c = new pg.Client({ connectionString: besitzer });
await c.connect();
try {
  if ((await c.query("SELECT 1 FROM pg_namespace WHERE nspname = 'gutscheine'")).rowCount) throw new Error('In dieser Datenbank ist die Gutscheinverwaltung bereits eingerichtet – nichts geändert.');
  const passwort = crypto.randomBytes(30).toString('base64url');
  await c.query('BEGIN');
  const da = (await c.query("SELECT 1 FROM pg_roles WHERE rolname = 'gutscheine_app'")).rowCount;
  await c.query(`${da ? 'ALTER' : 'CREATE'} ROLE gutscheine_app LOGIN PASSWORD '${passwort}'`);
  await c.query("ALTER ROLE gutscheine_app SET statement_timeout = '10s'");
  await c.query("ALTER ROLE gutscheine_app SET lock_timeout = '5s'");
  await c.query(fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  await c.query("INSERT INTO gutscheine.meta (schluessel, wert) VALUES ('umgebung', $1)", [umgebung]);
  const url = new URL(besitzer);
  url.username = 'gutscheine_app'; url.password = passwort;
  if (url.searchParams.get('sslmode') === 'require') url.searchParams.set('sslmode', 'verify-full');   // Zertifikat immer prüfen
  fs.writeFileSync(ausgabe, url.href, { mode: 0o600, flag: 'wx' });
  await c.query('COMMIT');
  console.log(`Eingerichtet (${umgebung}). Verbindung der Anwendung: ${ausgabe}`);
} catch (f) {
  await c.query('ROLLBACK').catch(() => {});
  console.error(f.message); process.exitCode = 1;
} finally { await c.end(); }
