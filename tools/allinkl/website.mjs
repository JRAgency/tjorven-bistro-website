// Website tjorven-bistro.de auf ALL-INKL aktualisieren – ohne ZIP. Überträgt nur, was sich seit dem Stand geändert hat, der live ist.
//
//   node tools/allinkl/website.mjs plan <commit>               zeigen, was sich ändern würde; überträgt nichts
//   node tools/allinkl/website.mjs kontrolle [commit]          ist online wirklich dieser Stand? nur lesend, ohne Zugangsdaten
//   node tools/allinkl/website.mjs veroeffentlichen <commit>   nach Freigabe: sichern, übertragen, umschalten, prüfen, sonst zurück
//   node tools/allinkl/website.mjs zurueck                     Dateien der letzten Veröffentlichung wieder auf den Stand davor
//
// Verbindung: ~/.config/tjorven-allinkl/website.json (nur auf diesem Rechner, ohne Passwort)
//   { "server": "w0….kasserver.com", "benutzer": "<FTP-Benutzer, der nur den Website-Ordner sieht>",
//     "adresse": "https://tjorven-bistro.de", "live": "<commit, der gerade online ist>" }
// Das Passwort liegt im Schlüsselbund von macOS. Übertragen wird nur verschlüsselt (FTP über TLS).
// Gelöscht wird nie etwas. Was nicht ausdrücklich unten als Website-Datei gilt, kann dieses Werkzeug nicht anfassen.

import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ORDNER, ausfuehren, einstellungen, geprueft, gleichzeitig, hole, summe, warte } from './gemeinsam.mjs';
import { PROJEKT, commitVon } from './paket.mjs';

const AUFRUF = 'Aufruf: node tools/allinkl/website.mjs plan|veroeffentlichen <commit> | kontrolle [commit] | zurueck';
const ZWISCHEN = '.veroeffentlichung';   // Ordner auf dem Webspace, in den zuerst übertragen wird

/** Nur diese Dateien. Die vier privaten inc/-Dateien, .htaccess und abholmonitor/ gehören bewusst nicht dazu. */
const istWebsite = p => /^[\w-]+\.html$/.test(p)
  || ['form-handler.php', 'robots.txt', 'sitemap.xml', 'favicon.ico', 'inc/catering-preise.php', 'inc/kindergeburtstag-preise.php', 'inc/mail-inhalt.php', 'inc/mailer.php'].includes(p)
  || (/^(css|js|data|fonts|downloads|images)\/./.test(p) && !/^images\/(abholmonitor|monitore)\//.test(p) && !/\.(php\d?|phtml|phar|htaccess)$/i.test(p));
/** gehört zu Vercel oder nur ins Projekt; der Rest wird im Plan genannt */
const nichtGemeint = p => /^(api|allinkl|daten|dashboard|gutscheine|intern|monitor|startseite-vorschau|tagesabschluss|tools|images\/(abholmonitor|monitore)|\.github)\/|^(package\.json|vercel\.json|\.vercelignore|\.gitignore|\.gitattributes)$/.test(p);

const git = (...a) => execFileSync('git', a, { cwd: PROJEKT, maxBuffer: 1 << 28 });
const inhalt = (commit, p) => git('show', `${commit}:${p}`);
const verbindung = () => ({ passwort_befehl: null, ...einstellungen('website.json') });
const standDatei = path.join(ORDNER, 'website-stand');
const live = v => commitVon(fs.existsSync(standDatei) ? fs.readFileSync(standDatei, 'utf8').trim() : v.live);

function unterschiede(von, nach) {
  const zeilen = git('diff', '--no-renames', '--name-status', '-z', von, nach).toString().split('\0').filter(Boolean);
  const e = { dateien: [], entfallen: [], ausgelassen: [] };
  for (let i = 0; i < zeilen.length; i += 2) {
    const [art, p] = [zeilen[i], zeilen[i + 1]];
    if (!istWebsite(p)) { if (!nichtGemeint(p)) e.ausgelassen.push(p); }
    else if (art === 'D') e.entfallen.push(p);
    else e.dateien.push({ p, neu: art === 'A' });
  }
  // Seiten zuletzt: Was sie brauchen, ist dann schon da
  e.dateien.sort((a, b) => /\.html$/.test(a.p) - /\.html$/.test(b.p) || a.p.localeCompare(b.p));
  return e;
}

// ---- FTP über TLS mit dem curl von macOS. Alles, auch das Passwort, geht über die Standardeingabe, nie über die Befehlszeile. ----

const q = t => `"${String(t).replace(/[\\"]/g, '\\$&')}"`;
function curl(v, aufgaben) {
  const passwort = execFileSync(...(v.passwort_befehl ? [v.passwort_befehl[0], v.passwort_befehl.slice(1)] : ['security', ['find-generic-password', '-s', 'tjorven-allinkl-website', '-a', v.benutzer, '-w']]), { encoding: 'utf8' }).replace(/\n$/, '');
  const fest = [`user = ${q(`${v.benutzer}:${passwort}`)}`, 'ssl-reqd', 'silent', 'show-error', 'connect-timeout = 20', 'speed-limit = 1', 'speed-time = 60', ...(v.zertifikat ? [`cacert = ${q(v.zertifikat)}`] : [])];
  const text = aufgaben.map(a => [...fest, ...a].join('\n')).join('\nnext\n');
  const r = spawnSync('curl', ['--fail-early', '--config', '-'], { input: text + '\n', maxBuffer: 1 << 28 });
  return { ok: r.status === 0, status: r.status, meldung: r.stderr.toString().trim().split('\n').pop() };
}
const url = (v, p) => `url = ${q(`ftp://${v.server}/${p.split('/').map(encodeURIComponent).join('/')}`)}`;

/** holt eine Datei vom Webspace → Inhalt oder null, wenn es sie dort nicht gibt */
function lade(v, p, ordner) {
  const ziel = path.join(ordner, 'abruf');
  fs.rmSync(ziel, { force: true });
  const r = curl(v, [[url(v, p), `output = ${q(ziel)}`]]);
  if (r.ok) return fs.existsSync(ziel) ? fs.readFileSync(ziel) : Buffer.alloc(0);
  if (r.status === 78 || (r.status === 9 && p.includes('/'))) return null;   // Datei oder Ordner gibt es nicht
  throw new Error(`Webspace nicht erreichbar: ${r.meldung}`);
}

/** überträgt alles in den Zwischenordner, prüft es dort und benennt erst dann um */
function uebertrage(v, liste, ordner) {
  const lokal = liste.map(({ daten }, i) => { const d = path.join(ordner, `neu-${i}`); fs.writeFileSync(d, daten); return d; });
  let r = curl(v, lokal.map((d, i) => [url(v, `${ZWISCHEN}/${i}`), `upload-file = ${q(d)}`, 'ftp-create-dirs']));
  if (!r.ok) throw new Error(`Übertragung abgebrochen, online ist nichts verändert: ${r.meldung}`);
  liste.forEach(({ p, daten }, i) => { const da = lade(v, `${ZWISCHEN}/${i}`, ordner); if (!da || summe(da) !== summe(daten)) throw new Error(`${p} kam nicht unversehrt an, online ist nichts verändert.`); });
  const ordnerNeu = [...new Set(liste.flatMap(({ p }) => p.split('/').slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join('/'))))];
  r = curl(v, [[url(v, `${ZWISCHEN}/`), 'list-only', 'output = "/dev/null"', ...ordnerNeu.map(o => `quote = ${q(`*MKD ${o}`)}`), ...liste.flatMap(({ p }, i) => [`quote = ${q(`RNFR ${ZWISCHEN}/${i}`)}`, `quote = ${q(`RNTO ${p}`)}`])]]);
  if (!r.ok) throw Object.assign(new Error(`Umschalten abgebrochen: ${r.meldung}`), { angefangen: true });
}

// ---- Kontrolle über die öffentliche Adresse ----

/** PHP-Dateien sind nicht vergleichbar; form-handler.php antwortet auf einen bloßen Aufruf mit 405, wenn inc/config.php in Ordnung ist */
async function abweichungen(adresse, commit, dateien) {
  const falsch = [];
  await gleichzeitig(dateien.filter(p => !p.endsWith('.php')), 6, async p => {
    const daten = inhalt(commit, p), pfad = `${adresse}/${p === 'index.html' ? '' : p.split('/').map(encodeURIComponent).join('/')}`;
    if (/\.(html|css|js|json|txt|xml)$/.test(p)) { const r = await hole(pfad, { redirect: 'follow' }); if (r.status !== 200 || summe(r.inhalt) !== summe(daten)) falsch.push(`${p} (${r.status})`); }
    else { const r = await hole(pfad, { method: 'HEAD' }); if (r.status === 301) return; /* alte Adresse, von .htaccess umgeleitet */ if (r.status !== 200 || (r.kopf.has('content-length') && Number(r.kopf.get('content-length')) !== daten.length)) falsch.push(`${p} (${r.status})`); }
  });
  const f = await hole(`${adresse}/form-handler.php`);
  if (f.status !== 405) falsch.push(`Formular (${f.status} statt 405)`);
  return falsch;
}
const websiteDateien = commit => git('ls-tree', '-r', '-z', '--name-only', commit).toString().split('\0').filter(istWebsite);
async function pruefeOnline(adresse, commit, dateien, versuche) {
  for (let i = 1; ; i++) { const f = await abweichungen(adresse, commit, dateien); if (!f.length || i >= versuche) return f; await warte(5000); }
}

function zeige(von, nach, u) {
  console.log(`Online: ${von.slice(0, 7)} → neu: ${nach.slice(0, 7)}`);
  for (const d of u.dateien) console.log(`  ${d.neu ? 'neu     ' : 'geändert'} ${d.p}`);
  for (const p of u.entfallen) console.log(`  bleibt liegen (im Projekt entfernt) ${p}`);
  for (const p of u.ausgelassen) console.log(`  nicht über diesen Weg ${p}`);
  if (!u.dateien.length) console.log('  Keine Website-Datei hat sich geändert.');
}

const mitOrdner = async f => { const o = fs.mkdtempSync(path.join(os.tmpdir(), 'website-')); try { return await f(o); } finally { fs.rmSync(o, { recursive: true, force: true }); } };

const BEFEHLE = {
  plan(name) {
    if (!name) throw new Error(AUFRUF);
    const von = live(verbindung()), nach = commitVon(name);
    zeige(von, nach, unterschiede(von, nach));
  },
  async kontrolle(name) {
    const v = verbindung(), commit = name ? commitVon(name) : live(v), dateien = websiteDateien(commit);
    const falsch = await pruefeOnline(v.adresse, commit, dateien, 1);
    if (falsch.length) throw new Error(`Abweichungen von ${commit.slice(0, 7)}: ${falsch.join(', ')}`);
    console.log(`Online ist genau ${commit.slice(0, 7)}: ${dateien.length} Website-Dateien verglichen, Formular bereit.`);
  },
  async veroeffentlichen(name) {
    if (!name) throw new Error(AUFRUF);
    const v = verbindung(), von = live(v), nach = commitVon(name), u = unterschiede(von, nach);
    zeige(von, nach, u);
    if (!u.dateien.length) return;
    if (v.github) geprueft(nach);
    await mitOrdner(async o => {
      // Ist es der richtige Ordner, und liegt dort wirklich der erwartete Stand? Sonst hat jemand von Hand etwas geändert.
      const alt = [{ p: 'index.html', neu: false }, ...u.dateien].map(({ p, neu }) => {
        const da = lade(v, p, o);
        if (neu ? da && summe(da) !== summe(inhalt(nach, p)) : !da || summe(da) !== summe(inhalt(von, p))) throw new Error(`${p} auf dem Webspace entspricht nicht dem Stand ${von.slice(0, 7)}. Nichts übertragen.`);
        return { p, daten: neu ? null : da };
      }).slice(1);
      const sicherung = path.join(ORDNER, 'website-sicherungen', `${new Date().toISOString().replace(/[:.]/g, '-')}-${nach.slice(0, 7)}`);
      for (const { p, daten } of alt) if (daten) { fs.mkdirSync(path.dirname(path.join(sicherung, 'dateien', p)), { recursive: true }); fs.writeFileSync(path.join(sicherung, 'dateien', p), daten); }
      fs.mkdirSync(sicherung, { recursive: true });
      fs.writeFileSync(path.join(sicherung, 'stand.json'), JSON.stringify({ von, nach, dateien: u.dateien.map(d => d.p) }, null, 1));
      const zurueck = () => { const l = alt.filter(d => d.daten); if (l.length) uebertrage(v, l, o); };
      try {
        uebertrage(v, u.dateien.map(({ p }) => ({ p, daten: inhalt(nach, p) })), o);
      } catch (f) {
        if (f.angefangen) { zurueck(); f.message += '. Die vorigen Dateien sind wieder online.'; }
        throw f;
      }
      // PHP merkt sich Programme einige Sekunden – sofort geprüft, antwortete noch das alte Formular
      if (u.dateien.some(d => d.p.endsWith('.php'))) await warte(15000);
      const falsch = await pruefeOnline(v.adresse, nach, u.dateien.map(d => d.p), 4);
      if (falsch.length) { zurueck(); throw new Error(`Abweichung nach der Veröffentlichung: ${falsch.join(', ')}. Die vorigen Dateien sind wieder online.`); }
      fs.writeFileSync(standDatei, nach + '\n');
      console.log(`Veröffentlicht: ${u.dateien.length} Dateien, online geprüft. Sicherung der vorigen Dateien: ${sicherung}`);
    });
  },
  async zurueck() {
    const v = verbindung(), jetzt = live(v), wurzel = path.join(ORDNER, 'website-sicherungen');
    const letzte = (fs.existsSync(wurzel) ? fs.readdirSync(wurzel) : []).sort().reverse().map(n => ({ n, ...JSON.parse(fs.readFileSync(path.join(wurzel, n, 'stand.json'), 'utf8')) })).find(s => s.nach === jetzt);
    if (!letzte) throw new Error('Zum laufenden Stand gibt es keine Sicherung.');
    const alt = letzte.dateien.filter(p => fs.existsSync(path.join(wurzel, letzte.n, 'dateien', p))).map(p => ({ p, daten: fs.readFileSync(path.join(wurzel, letzte.n, 'dateien', p)) }));
    await mitOrdner(async o => { if (alt.length) uebertrage(v, alt, o); });
    const falsch = await pruefeOnline(v.adresse, letzte.von, alt.map(d => d.p), 4);
    if (falsch.length) throw new Error(`Abweichungen nach dem Zurücksetzen: ${falsch.join(', ')}`);
    fs.writeFileSync(standDatei, letzte.von + '\n');
    console.log(`Zurück auf ${letzte.von.slice(0, 7)}: ${alt.length} Dateien. Neu hinzugekommene Dateien bleiben liegen.`);
  },
};

await ausfuehren(BEFEHLE, AUFRUF);
