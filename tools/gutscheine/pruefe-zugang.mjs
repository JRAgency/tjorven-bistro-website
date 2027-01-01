// Öffnet alle Bistro-Adressen in völlig frischen Browsern (keine Cookies, keine Anmeldung bei Vercel oder GitHub). Liest nur.
//   node tools/gutscheine/pruefe-zugang.mjs [--gutscheine]     --gutscheine erst nach dem Livegang: prüft /gutscheine/ mit
// Braucht einmalig Playwright: npx playwright install webkit (Chrome wird vom Gerät genommen).
import { createRequire } from 'node:module';
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path';
const npx = path.join(os.homedir(), '.npm/_npx');
const pw = fs.readdirSync(npx).map(d => path.join(npx, d, 'node_modules/playwright-core')).find(d => fs.existsSync(d));
const { chromium, webkit } = createRequire(import.meta.url)(pw);
const V = 'https://tjorven-bistro-website.vercel.app', W = 'https://tjorven-bistro.de';
const mitGutscheinen = process.argv.includes('--gutscheine');
const frei = ['/abholmonitor/', '/abholmonitor/bedienung/', '/abholmonitor/intern/', '/monitor/speisen/', '/monitor/getraenke/', '/monitor/specials/'].map(p => [V + p, 'frei']);
const intern = ['/dashboard/', '/tagesabschluss/', '/monitor/admin/', ...(mitGutscheinen ? ['/gutscheine/', '/gutscheine/verkaufen/', '/gutscheine/einloesen/', '/gutscheine/nachschlagen/', '/gutscheine/verwaltung/'] : [])].map(p => [V + p, 'passwort']);
const web = ['/', '/speisekarte/', '/catering/', '/catering/planen/', '/catering/broschuere/', '/kindergeburtstag/', '/kindergeburtstag/planen/', '/ueber-uns/', '/kontakt/', '/datenschutz/', '/impressum/'].map(p => [W + p, 'frei']);
const api = [['GET', '/api/monitore/specials/', [200]], ['GET', '/api/monitore/verwaltung/', [401]], ['POST', '/api/monitore/verwaltung/', [401, 403]],
  ...['sitzung', 'eintraege', 'eintrag', 'export', 'foto'].map(a => ['GET', `/api/tagesabschluss/${a}/`, [401]]), ...['eintraege', 'analysieren'].map(a => ['POST', `/api/tagesabschluss/${a}/`, [401, 403]]),
  ...(mitGutscheinen ? [['GET', '/api/gutscheine/uebersicht/', [401]], ['GET', '/api/gutscheine/datensicherung/', [401]], ['GET', '/api/gutscheine/sicherungsstand/', [401]], ['GET', '/api/gutscheine/sicherung/', [401]],
    ...['verkaufen', 'einloesen', 'nachschlagen', 'vorgang', 'stornieren'].map(a => ['POST', `/api/gutscheine/${a}/`, [401, 403]])] : [])];
let gut = 0; const schlecht = [];
const pruefe = (ok, text) => { if (ok) gut++; else schlecht.push(text); };
async function lauf(name, typ, opt) {
  const b = await typ.launch({ headless: true, ...opt });
  try {
    const arbeit = [...frei, ...intern, ...web];
    await Promise.all([0, 1, 2].map(async () => {
      for (let z; (z = arbeit.shift());) {
        const [url, art] = z, k = await b.newContext({ locale: 'de-DE', viewport: { width: 1280, height: 800 } }), s = await k.newPage(), wege = [];
        s.on('request', r => { if (r.isNavigationRequest() && r.frame() === s.mainFrame()) wege.push(r.url()); });
        let status = 0;
        for (let n = 0; n < 4 && !status; n++) { try { status = (await s.goto(url, { waitUntil: 'load', timeout: 20000 })).status(); } catch { await new Promise(r => setTimeout(r, 2000)); } }
        const host = new URL(url).host;
        pruefe(status === 200, `${name} ${url}: Status ${status}`);
        pruefe(wege.every(w => new URL(w).host === host) && new URL(s.url()).host === host, `${name} ${url}: fremde Anmeldeseite? ${wege.join(' → ')}`);
        // Seiten füllen sich teils erst nach dem Laden: auf echten Inhalt warten, nicht die Anforderung senken
        let text = ''; for (let n = 0; n < 30 && text.length <= 20; n++) { text = (await s.evaluate(() => document.body.innerText)).trim(); if (text.length <= 20) await s.waitForTimeout(200); }
        pruefe(text.length > 20 && !/Log in to Vercel|Sign in to GitHub|Continue with GitHub|Authentication Required/i.test(text), `${name} ${url}: unerwarteter Inhalt „${text.slice(0, 60)}“`);
        if (art === 'passwort') {
          let da = false; for (let n = 0; n < 25 && !da; n++) { da = await s.locator('input[type=password]').first().isVisible().catch(() => false); if (!da) await s.waitForTimeout(200); }
          pruefe(da, `${name} ${url}: keine Passwortabfrage sichtbar`);
          pruefe(!/\d+,\d{2} ?€/.test(await s.evaluate(() => document.body.innerText)), `${name} ${url}: Beträge ohne Anmeldung sichtbar`);
        }
        await k.close();
      }
    }));
  } finally { await b.close(); }
}
await Promise.all([lauf('Chrome', chromium, { channel: 'chrome' }), lauf('Safari-Engine', webkit, {})]);
for (const [m, p, soll] of api) {
  let r; for (let n = 0; n < 4 && !r; n++) r = await fetch(V + p, { method: m, redirect: 'manual', ...(m === 'POST' && { body: '{}', headers: { 'content-type': 'application/json' } }) }).catch(() => new Promise(x => setTimeout(x, 2000)));
  pruefe(soll.includes(r?.status), `${m} ${p}: ${r?.status} statt ${soll}`);
}
console.log(`${gut} Prüfungen bestanden, ${schlecht.length} nicht`); for (const t of schlecht) console.log('  ✗', t);
process.exitCode = schlecht.length ? 1 : 0;
