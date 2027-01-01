// Gutscheinverwaltung – Passwort in einen Hash umwandeln (für die Umgebungsvariablen in Vercel).
//
//   node tools/gutscheine/passwort.mjs
//
// Fragt das Passwort verdeckt ab und gibt nur den Hash aus. Das Passwort selbst wird nirgends gespeichert.
// Den Hash in Vercel unter GUTSCHEINE_PASSWORT_MITARBEITER bzw. GUTSCHEINE_PASSWORT_VERWALTUNG eintragen (Typ „Sensitive“).

import crypto from 'node:crypto';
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

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  try {
    const eins = await frage(`Neues Passwort (mindestens ${MINDESTLAENGE} Zeichen): `);
    if (eins.length < MINDESTLAENGE) throw new Error(`Zu kurz – bitte mindestens ${MINDESTLAENGE} Zeichen.`);
    if (await frage('Passwort wiederholen: ') !== eins) throw new Error('Die beiden Eingaben sind verschieden.');
    console.log(hashe(eins));
  } catch (f) { console.error(f.message); process.exitCode = 1; }
}
