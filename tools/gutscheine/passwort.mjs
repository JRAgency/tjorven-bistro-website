// Gutscheinverwaltung – Passwörter für Mitarbeiter und Verwaltung festlegen.
//
//   node tools/gutscheine/passwort.mjs --vercel echt    beide Passwörter abfragen und für den echten Betrieb hinterlegen
//   node tools/gutscheine/passwort.mjs --vercel test    dasselbe für die Testversion
//   node tools/gutscheine/passwort.mjs                  nur den Hash eines Passworts ausgeben
//
// Die Eingabe ist verdeckt. Zu Vercel geht nur ein Hash (Typ „Sensitive“, dort nicht mehr auslesbar); das Passwort selbst
// wird nirgends gespeichert oder angezeigt. Wirksam wird es mit der nächsten Veröffentlichung – dann sind alle abgemeldet.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

export const MINDESTLAENGE = 10;

export function hashe(passwort) {
  const N = 32768, r = 8, p = 1, salz = crypto.randomBytes(16);
  const hash = crypto.scryptSync(passwort.normalize('NFC'), salz, 32, { N, r, p, maxmem: 128 * 1024 * 1024 });
  return ['scrypt', N, r, p, salz.toString('base64url'), hash.toString('base64url')].join(':');
}

function frage(text) {
  return new Promise((fertig, abbruch) => {
    const ein = process.stdin;
    if (!ein.isTTY) return abbruch(new Error('Bitte direkt in einem Terminal starten.'));
    process.stderr.write(text);
    let wert = '';
    ein.setRawMode(true); ein.resume(); ein.setEncoding('utf8');
    const lies = stueck => {
      for (const z of stueck) {
        if (z === '\r' || z === '\n') { ein.setRawMode(false); ein.pause(); ein.off('data', lies); process.stderr.write('\n'); return fertig(wert); }
        if (z === '\u0003') { process.stderr.write('\n'); process.exit(1); }
        wert = z === '\u007f' ? wert.slice(0, -1) : wert + z;
      }
    };
    ein.on('data', lies);
  });
}

async function neuesPasswort(wofuer, anderes) {
  for (;;) {
    const eins = await frage(`Neues Passwort${wofuer} (mindestens ${MINDESTLAENGE} Zeichen, Eingabe bleibt unsichtbar): `);
    const problem = eins.length < MINDESTLAENGE ? `Zu kurz – bitte mindestens ${MINDESTLAENGE} Zeichen.`
      : eins === anderes ? 'Das ist das Passwort für Mitarbeiter. Die Verwaltung braucht ein eigenes.'
        : await frage('Passwort wiederholen: ') !== eins ? 'Die beiden Eingaben sind verschieden.' : '';
    if (!problem) return eins;
    console.error(problem);
  }
}

const PROJEKT = '/v10/projects/prj_rHf0BxWyIskXlKQsY6VyfFy7cBOG/env?upsert=true&teamId=team_gNoKAlmo3habAKHr1if7vURf';
const ZIELE = { echt: { target: ['production'] }, test: { target: ['preview'], gitBranch: 'feature/gutscheinverwaltung' } };

/** über die angemeldete Vercel-CLI; der Hash geht über eine nur für dich lesbare Datei, nicht über die Befehlszeile */
function hinterlege(variablen, ziel) {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'gutscheine-')), datei = path.join(ordner, 'variable.json');
  try {
    for (const [key, value] of Object.entries(variablen)) {
      fs.writeFileSync(datei, JSON.stringify({ key, value, type: 'sensitive', ...ZIELE[ziel] }), { mode: 0o600 });
      const r = spawnSync('npx', ['--yes', 'vercel@58.4.4', 'api', PROJEKT, '--method', 'POST', '--input', datei], { encoding: 'utf8' });
      let antwort = {};
      try { antwort = JSON.parse(r.stdout); } catch { /* keine lesbare Antwort */ }
      if (r.status !== 0 || antwort.created?.key !== key || antwort.failed?.length) throw new Error(`${key} wurde nicht hinterlegt. Bitte prüfen, ob „npx vercel login“ angemeldet ist, und noch einmal starten.`);
      console.log(`✓ ${key} hinterlegt`);
    }
  } finally { fs.rmSync(ordner, { recursive: true, force: true }); }
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const i = process.argv.indexOf('--vercel'), ziel = process.argv[i + 1];
    if (i < 0) console.log(hashe(await neuesPasswort('')));
    else {
      if (!Object.hasOwn(ZIELE, ziel)) throw new Error('Aufruf: node tools/gutscheine/passwort.mjs --vercel echt|test');
      console.log(ziel === 'echt' ? 'Passwörter für den ECHTEN Betrieb' : 'Passwörter für die Testversion');
      const mitarbeiter = await neuesPasswort(' für Mitarbeiter'), verwaltung = await neuesPasswort(' für die Verwaltung', mitarbeiter);
      hinterlege({ GUTSCHEINE_PASSWORT_MITARBEITER: hashe(mitarbeiter), GUTSCHEINE_PASSWORT_VERWALTUNG: hashe(verwaltung) }, ziel);
      console.log('Fertig. Die Passwörter gelten ab der nächsten Veröffentlichung.');
    }
  } catch (f) { console.error(f.message); process.exitCode = 1; }
}
