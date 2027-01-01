// Gutscheinverwaltung – baut aus einem Commit genau die Dateien, die auf ALL-INKL gehören.
//
//   node tools/allinkl/paket.mjs <commit> <leerer Ordner>      für Veröffentlichungen: nur, was wirklich im Commit steht
//   node tools/allinkl/paket.mjs --arbeitsstand <Ordner>       für lokale Tests: die Dateien, wie sie gerade im Ordner liegen
//
// Ergebnis: web/ (öffentlich), server/, werkzeuge/, *.sql. Die Seiten sind dieselben Dateien wie in der Vercel-Version.

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PROJEKT = fileURLToPath(new URL('../../', import.meta.url));
const PROGRAMM = 'allinkl/gutscheine';
/** was die Seiten außerhalb ihres eigenen Ordners brauchen */
const SEITEN = ['gutscheine', 'fonts/nunito-400-normal-latin.woff2', 'fonts/nunito-600-normal-latin.woff2', 'images/tjorven-logo-gruen.png', 'favicon.ico'];

const git = (...a) => execFileSync('git', a, { cwd: PROJEKT, maxBuffer: 1 << 28 });
export const commitVon = name => git('rev-parse', '--verify', `${name}^{commit}`).toString().trim();

export function dateienIn(ordner, unter = '') {
  return fs.readdirSync(path.join(ordner, unter), { withFileTypes: true }).flatMap(d => {
    const p = path.posix.join(unter, d.name);
    return d.isDirectory() ? dateienIn(ordner, p) : [p];
  }).filter(p => path.basename(p) !== '.DS_Store').sort();
}

/** → { commit, dateien: { pfad: sha256 } } */
export function baue(quelle, ziel) {
  if (fs.existsSync(ziel) && fs.readdirSync(ziel).length) throw new Error(`Der Ordner ${ziel} ist nicht leer.`);
  const arbeitsstand = quelle === '--arbeitsstand';
  const commit = arbeitsstand ? 'arbeitsstand' : commitVon(quelle);
  const wurzel = p => (p.startsWith(PROGRAMM + '/') ? p.slice(PROGRAMM.length + 1) : 'web/' + p);
  const schreibe = (p, inhalt) => { const z = path.join(ziel, wurzel(p)); fs.mkdirSync(path.dirname(z), { recursive: true }); fs.writeFileSync(z, inhalt); };

  if (arbeitsstand) {
    for (const p of [PROGRAMM, ...SEITEN]) {
      const voll = path.join(PROJEKT, p);
      for (const d of fs.statSync(voll).isDirectory() ? dateienIn(PROJEKT, p) : [p]) schreibe(d, fs.readFileSync(path.join(PROJEKT, d)));
    }
  } else {
    const liste = git('ls-tree', '-r', '-z', '--name-only', commit, '--', PROGRAMM, ...SEITEN).toString().split('\0').filter(Boolean);
    for (const p of SEITEN) if (!liste.some(d => d === p || d.startsWith(p + '/'))) throw new Error(`Im Commit fehlt ${p}.`);
    for (const d of liste) schreibe(d, git('show', `${commit}:${d}`));
  }
  fs.writeFileSync(path.join(ziel, 'web/gutscheine/version.json'), JSON.stringify({ commit }) + '\n');
  const dateien = Object.fromEntries(dateienIn(ziel).map(p => [p, crypto.createHash('sha256').update(fs.readFileSync(path.join(ziel, p))).digest('hex')]));
  return { commit, dateien };
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
  const [quelle, ziel] = process.argv.slice(2);
  if (!quelle || !ziel) { console.error('Aufruf: node tools/allinkl/paket.mjs <commit>|--arbeitsstand <leerer Ordner>'); process.exit(1); }
  const { commit, dateien } = baue(quelle, path.resolve(ziel));
  console.log(`${Object.keys(dateien).length} Dateien aus ${commit} nach ${ziel}`);
}
