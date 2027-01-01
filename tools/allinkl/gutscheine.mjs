// Gutscheinverwaltung auf ALL-INKL veröffentlichen – zweistufig, ohne ZIP und ohne Handarbeit.
//
//   node tools/allinkl/gutscheine.mjs hochladen <commit>   Stand neben den laufenden legen; für Besucher ändert sich nichts
//   node tools/allinkl/gutscheine.mjs freigeben <commit>   umschalten, ausgelieferte Dateien prüfen, bei Abweichung sofort zurück
//   node tools/allinkl/gutscheine.mjs kontrolle            stimmt der laufende Stand Datei für Datei mit seinem Commit überein?
//   node tools/allinkl/gutscheine.mjs zurueck              voriger Stand
//   node tools/allinkl/gutscheine.mjs stand                was läuft gerade?
//   node tools/allinkl/gutscheine.mjs sicherungen          nächtliche Sicherungen über SSH auf diesen Rechner holen und prüfen
//
// Freigegeben wird nur ein Commit, der auf GitHub liegt und dessen Prüfungen dort bestanden sind.
//
// Verbindung: ~/.config/tjorven-allinkl/gutscheine.json (nur auf diesem Rechner, ohne Passwörter)
//   { "befehl": ["ssh", "-F", "…/config", "tjorven-gutscheine"], "konto": "/www/htdocs/w0…", "php": "php",
//     "adresse": "https://gutscheine.tjorven-bistro.de", "umgebung": "echt" }
// Das Werkzeug arbeitet nur in einem Konto-Ordner, in dem intern/KENNUNG „tjorven-gutscheine“ enthält. Es löscht nie etwas
// und berührt weder Zugangsdaten noch Datenbank noch Sicherungen.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ausfuehren, einstellungen, geprueft, gleichzeitig, hole, summe, warte } from './gemeinsam.mjs';
import { baue, commitVon } from './paket.mjs';

const AUFRUF = 'Aufruf: node tools/allinkl/gutscheine.mjs hochladen|freigeben <commit> | kontrolle | zurueck | stand | sicherungen';

function verbindung() {
  const v = { php: 'php', ...einstellungen('gutscheine.json') };
  if (!/^\/[\w./-]+$/.test(v.konto) || v.konto.includes('..') || !/^[\w./-]+$/.test(v.php) || !v.adresse.startsWith('https://')) throw new Error('Die Verbindungsdatei ist ungültig.');
  return v;
}

function entfernt(v, befehl, eingabe) {
  const [programm, ...a] = v.befehl;
  const voll = `set -e; cd '${v.konto}'; test "$(cat intern/KENNUNG 2>/dev/null)" = tjorven-gutscheine || { echo 'Falscher Ordner: intern/KENNUNG fehlt.' >&2; exit 9; }; ${befehl}`;
  const r = spawnSync(programm, [...a, voll], { input: eingabe, maxBuffer: 1 << 26 });
  if (r.status !== 0) throw new Error(`Auf dem Webspace nicht gelungen: ${r.stderr.toString().trim().split('\n').slice(-3).join(' ') || r.error?.message || r.status}`);
  return r.stdout.toString().trim();
}

function paket(commit) {
  const ordner = fs.mkdtempSync(path.join(os.tmpdir(), 'gutscheine-'));
  const p = baue(commit, ordner);
  fs.chmodSync(ordner, 0o755);   // der Webserver muss hineinsehen dürfen
  fs.writeFileSync(path.join(ordner, 'dateien.json'), JSON.stringify(p.dateien, null, 1));
  return { ...p, ordner };
}

/** jede öffentliche Datei abrufen und mit dem Commit vergleichen, dazu Programmstand und Zugriffsschutz */
async function abweichungen(v, { commit, dateien }) {
  const falsch = [];
  const oeffentlich = Object.entries(dateien).filter(([p]) => p.startsWith('web/') && !/\.(php|htaccess)$/.test(p));
  await gleichzeitig(oeffentlich, 6, async ([p, soll]) => {
    const r = await hole(v.adresse + p.slice(3));
    if (r.status !== 200 || summe(r.inhalt) !== soll) falsch.push(`${p.slice(3)} (${r.status})`);
  });
  const s = await hole(`${v.adresse}/api/gutscheine/sitzung/`);
  let d = {};
  try { d = JSON.parse(s.inhalt); } catch { /* keine gültige Antwort */ }
  if (s.status !== 200 || d.test !== (v.umgebung !== 'echt') || d.rolle !== null) falsch.push(`Schnittstelle (${s.status})`);
  if (s.status === 200 && s.kopf.get('x-stand') !== commit) falsch.push('Das Programm antwortet noch aus dem alten Stand');
  const gesperrt = async (a, o) => { const r = await hole(`${v.adresse}/api/gutscheine/${a}/`, o); if (r.status !== 401) falsch.push(`${a} ohne Passwort: ${r.status} statt 401`); };
  for (const a of ['uebersicht', 'datensicherung', 'sicherungsstand', 'sicherung']) await gesperrt(a);
  for (const a of ['verkaufen', 'einloesen', 'nachschlagen', 'vorgang', 'stornieren']) await gesperrt(a, { method: 'POST', headers: { 'X-Tagesabschluss': '1' }, body: '{}' });
  for (const p of ['/.htaccess', '/intern/konfiguration.php', '/server/start.php', '/schema.sql']) if ((await hole(v.adresse + p)).status < 400) falsch.push(`${p} ist öffentlich`);
  return { falsch, anzahl: oeffentlich.length };
}

/** kurz nach dem Umschalten liefert der Server vereinzelt noch Altes – deshalb bis zu viermal nachsehen */
async function kontrolle(v, paket, versuche = 4) {
  for (let i = 1; ; i++) {
    const e = await abweichungen(v, paket);
    if (!e.falsch.length || i >= versuche) return e;
    await warte(5000);
  }
}
const freigabe = (v, stand, argument = '') => JSON.parse(entfernt(v, `${v.php} intern/staende/${stand}/werkzeuge/freigabe.php ${argument}`).split('\n').pop());
const laufend = v => {
  const ziel = entfernt(v, 'readlink web || true');
  return /^intern\/staende\/([0-9a-f]{40})\/web$/.exec(ziel)?.[1] ?? null;
};

const ohneOrdner = commit => { const p = paket(commit); fs.rmSync(p.ordner, { recursive: true, force: true }); return p; };
const commitAus = name => { if (!name) throw new Error(AUFRUF); return commitVon(name); };

const BEFEHLE = {
  stand() {
    const v = verbindung(), jetzt = laufend(v);
    console.log(jetzt ? `Läuft: ${jetzt}\nDavor: ${freigabe(v, jetzt, '--stand').vorher ?? '–'}` : 'Es ist noch nichts freigegeben.');
  },
  hochladen(name) {
    const commit = commitAus(name), v = verbindung(), p = paket(commit);
    try {
      if (entfernt(v, `test -e intern/staende/${commit} && echo da || true`) === 'da') { console.log(`Der Stand ${commit.slice(0, 7)} liegt schon dort.`); return; }
      const tar = execFileSync('tar', ['--no-xattrs', '-cf', '-', '-C', p.ordner, '.'], { maxBuffer: 1 << 28, env: { ...process.env, COPYFILE_DISABLE: '1' } });
      // erst vollständig in einen Zwischenordner, dann umbenennen – ein abgebrochener Upload hinterlässt nie einen halben Stand
      entfernt(v, `n=intern/staende/${commit}.$$; mkdir -p "$n"; tar -xf - -C "$n"; mv "$n" intern/staende/${commit}`, tar);
      console.log(`Hochgeladen: ${Object.keys(p.dateien).length} Dateien, Stand ${commit.slice(0, 7)}. Noch nicht freigegeben.`);
    } finally { fs.rmSync(p.ordner, { recursive: true, force: true }); }
  },
  async freigeben(name) {
    const commit = commitAus(name), v = verbindung();
    if (v.github) geprueft(commit);
    const r = freigabe(v, commit);
    const e = await kontrolle(v, ohneOrdner(commit));
    if (!e.falsch.length) { console.log(`Freigegeben: ${commit.slice(0, 7)}. ${e.anzahl} Dateien online gleich dem Commit, Schnittstelle ohne Passwort gesperrt.`); return; }
    const zurueck = r.vorher && r.vorher !== commit;
    if (zurueck) freigabe(v, commit, '--verwerfen');
    throw new Error(`Abweichung nach dem Umschalten: ${e.falsch.join(', ')}. ${zurueck ? `Der vorige Stand ${r.vorher.slice(0, 7)} läuft wieder.` : 'Es gibt noch keinen früheren Stand.'}`);
  },
  async kontrolle() {
    const v = verbindung(), jetzt = laufend(v);
    if (!jetzt) throw new Error('Es ist noch nichts freigegeben.');
    const e = await kontrolle(v, ohneOrdner(jetzt), 2);
    if (e.falsch.length) throw new Error(`Abweichungen: ${e.falsch.join(', ')}`);
    console.log(`Online läuft genau ${jetzt.slice(0, 7)}: ${e.anzahl} Dateien gleich, Schnittstelle ohne Passwort gesperrt.`);
  },
  /** zweite Kopie außerhalb des Webspaces; vorhandene Dateien früherer Tage werden nie überschrieben */
  sicherungen() {
    const v = verbindung(), ziel = v.sicherungen || path.join(os.homedir(), 'Tjorven-Gutscheine-Sicherungen');
    fs.mkdirSync(ziel, { recursive: true, mode: 0o700 });
    const namen = entfernt(v, 'ls intern/sicherungen').split('\n').filter(n => /^gutscheine-\d{4}-\d\d-\d\d(-TEST)?\.json$/.test(n)).sort();
    if (!namen.length) throw new Error('Auf dem Webspace liegt noch keine Sicherung.');
    let neu = 0;
    for (const n of namen) {
      if (fs.existsSync(path.join(ziel, n)) && n !== namen.at(-1)) continue;   // die des letzten Tages kann sich noch ändern
      const text = entfernt(v, `cat intern/sicherungen/${n}`), a = JSON.parse(text);
      if (a.system !== 'tjorven-gutscheine' || summe(JSON.stringify(a.gutscheine)) !== a.pruefsumme) throw new Error(`${n} ist beschädigt und wurde nicht übernommen.`);
      fs.writeFileSync(path.join(ziel, `${n}.neu`), text, { mode: 0o600 });
      fs.renameSync(path.join(ziel, `${n}.neu`), path.join(ziel, n));
      neu++;
    }
    console.log(`${neu} Sicherung(en) geholt und geprüft, neueste: ${namen.at(-1)}. Ordner: ${ziel}`);
  },
  async zurueck() {
    const v = verbindung(), jetzt = laufend(v);
    if (!jetzt) throw new Error('Es ist noch nichts freigegeben.');
    const r = freigabe(v, jetzt, '--zurueck');
    console.log(`Zurück auf ${r.jetzt.slice(0, 7)} (vorher ${r.vorher.slice(0, 7)}).`);
    await BEFEHLE.kontrolle();
  },
};

await ausfuehren(BEFEHLE, AUFRUF);
