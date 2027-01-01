// Gutscheinverwaltung – Prüflauf gegen eine laufende TESTVERSION (lokal oder Vorschau). Bucht erfundene Gutscheine
// und verweigert den Dienst, sobald die Gegenstelle nicht ausdrücklich „test“ meldet.
//
//   PW_M=… PW_V=… node tools/gutscheine/pruefung.mjs <adresse> [zweite Adresse]
//
// PW_M / PW_V = Testpasswörter Mitarbeiter / Verwaltung. ZUGANG = Cookie für geschützte Vorschauen (optional).

import assert from 'node:assert/strict';
import crypto from 'node:crypto';

const ZIELE = process.argv.slice(2).map(z => z.replace(/\/$/, ''));
if (!ZIELE.length) { console.error('Bitte die Adresse der Testversion angeben.'); process.exit(1); }
const [A, B = A] = ZIELE;
const { PW_M, PW_V, ZUGANG = '' } = process.env;

async function ruf(ziel, aktion, { methode = 'POST', keks = '', daten, kopf = {}, roh } = {}) {
  const r = await fetch(`${ziel}/api/gutscheine/${aktion}/`, {
    method: methode, redirect: 'manual',
    headers: { Cookie: [ZUGANG, keks].filter(Boolean).join('; '), ...(methode === 'POST' ? { 'X-Tagesabschluss': '1', 'Content-Type': 'application/json' } : {}), ...kopf },
    body: methode === 'POST' ? roh ?? JSON.stringify(daten ?? {}) : undefined,
  });
  const text = await r.text(); let d = null; try { d = JSON.parse(text); } catch { /* keine JSON-Antwort */ }
  return { status: r.status, d, kopf: r.headers, kekse: r.headers.getSetCookie().map(k => k.split(';')[0]), setCookie: r.headers.getSetCookie() };
}
const uuid = () => crypto.randomUUID(), warte = ms => new Promise(r => setTimeout(r, ms));
const heute = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Berlin' }).format(new Date());
const tage = n => new Date(Date.parse(heute + 'T12:00:00Z') + n * 864e5).toISOString().slice(0, 10);
const lauf = crypto.randomInt(0, 9000); let zaehler = 0;
const nummer = () => String(lauf * 1000 + ++zaehler).padStart(7, '0');   // Flatpay-Form, mit führenden Nullen
const beleg = () => String(9000000 + lauf * 100 + ++zaehler % 100 + crypto.randomInt(0, 90000)).slice(0, 7);

let gut = 0; const schlecht = [];
async function pruefe(name, f) { try { await f(); gut++; console.log('  ok  ', name); } catch (e) { schlecht.push(name); console.log('FEHLER', name, '\n       ', String(e.message).split('\n').slice(0, 6).join(' ')); } }

const s0 = await ruf(A, 'sitzung', { methode: 'GET' });
if (s0.d?.test !== true) { console.error('Abbruch: Diese Adresse ist keine Testversion.', s0.status); process.exit(1); }

let M = '', V = '';
const verkauf = (d, z = A, keks = M) => ruf(z, 'verkaufen', { keks, daten: { vorgang: uuid(), ausgabedatum: heute, ausgangswertCent: 5000, herkunft: 'flatpay', nummer: nummer(), ...d } });
const einloesung = (d, z = A, keks = M) => ruf(z, 'einloesen', { keks, daten: { vorgang: uuid(), einloesedatum: heute, rechnungsnummer: beleg(), ...d } });
const suche = async (n, z = A) => (await ruf(z, 'nachschlagen', { keks: M, daten: { nummer: n } })).d?.gutschein;
const liste = async (z = A) => (await ruf(z, 'uebersicht', { methode: 'GET', keks: V })).d.gutscheine;
const intern = async n => (await liste()).filter(g => g.nummer === n).sort((a, b) => b.fassung - a.fassung)[0];
const storno = (d, z = A, keks = V) => ruf(z, 'stornieren', { keks, daten: { vorgang: uuid(), grund: 'Testlauf: falsch eingegeben', ...d } });
/** Gutschein anlegen und der Reihe nach einlösen → Sicht der Verwaltung */
async function anlegen(wert, betraege = []) {
  const n = nummer(); assert.equal((await verkauf({ nummer: n, ausgangswertCent: wert })).status, 200); soll.aus += wert; soll.n++;
  for (const betragCent of betraege) { assert.equal((await einloesung({ nummer: n, betragCent })).status, 200); soll.ein += betragCent; }
  const g = await intern(n); if (g.restwertCent === 0) soll.voll++; return g;
}
const zahlen = async () => (await ruf(A, 'uebersicht', { methode: 'GET', keks: V })).d.kennzahlen;

console.log('Zugriffsschutz');
await pruefe('ohne Anmeldung: alle Anfragen 401, keine Daten', async () => {
  for (const [a, m] of [['verkaufen', 'POST'], ['einloesen', 'POST'], ['nachschlagen', 'POST'], ['vorgang', 'POST'], ['stornieren', 'POST'], ['uebersicht', 'GET'], ['datensicherung', 'GET'], ['sicherungsstand', 'GET'], ['sicherung', 'GET']]) {
    const r = await ruf(A, a, { methode: m, daten: { nummer: '0000001' } }); assert.equal(r.status, 401, a); assert.deepEqual(Object.keys(r.d).filter(k => !['fehler', 'code'].includes(k)), []);
  }
});
await pruefe('falsches Passwort 401, kein Cookie', async () => { const r = await ruf(A, 'anmelden', { daten: { rolle: 'mitarbeiter', passwort: 'falsch-falsch' } }); assert.equal(r.status, 401); assert.equal(r.kekse.length, 0); });
await pruefe('leeres Passwort / unbekannte Rolle abgelehnt', async () => {
  assert.equal((await ruf(A, 'anmelden', { daten: { rolle: 'mitarbeiter', passwort: '' } })).status, 401);
  assert.equal((await ruf(A, 'anmelden', { daten: { rolle: 'constructor', passwort: PW_V } })).status, 400);
});
await pruefe('Mitarbeiter-Passwort öffnet die Verwaltung nicht', async () => assert.equal((await ruf(A, 'anmelden', { daten: { rolle: 'verwaltung', passwort: PW_M } })).status, 401));
await pruefe('Anmeldung beider Rollen, Cookie HttpOnly/Secure/Strict', async () => {
  const m = await ruf(A, 'anmelden', { daten: { rolle: 'mitarbeiter', passwort: PW_M } }); assert.equal(m.status, 200); [M] = m.kekse;
  for (const t of ['HttpOnly', 'Secure', 'SameSite=Strict', 'Path=/']) assert.ok(m.setCookie[0].includes(t), t);
  const v = await ruf(A, 'anmelden', { daten: { rolle: 'verwaltung', passwort: PW_V } }); assert.equal(v.status, 200); [V] = v.kekse;
});
if (!M || !V) { console.error('Ohne Anmeldung kein weiterer Test.'); process.exit(1); }
await pruefe('Mitarbeiter: Liste, Datensicherung und Storno 403', async () => { for (const a of ['uebersicht', 'datensicherung']) assert.equal((await ruf(A, a, { methode: 'GET', keks: M })).status, 403); assert.equal((await ruf(A, 'stornieren', { keks: M, daten: { vorgang: uuid(), gutschein: 1, grund: 'Versuch ohne Recht' } })).status, 403); });
await pruefe('verfälschte, abgelaufene und vertauschte Cookies ungültig', async () => {
  const [name, wert] = [M.slice(0, M.indexOf('=')), M.slice(M.indexOf('=') + 1)]; const t = wert.split('.');
  for (const k of [`${name}=${t[0]}.${Number(t[1]) + 9999}.${t[2]}.${t[3]}`, `${name}=${t[0]}.1.${t[2]}.${t[3]}`, `${name}=`, `${name}=x.y.z.a`, `__Host-gutscheine-verwaltung=${wert}`])
    assert.equal((await ruf(A, 'uebersicht', { methode: 'GET', keks: k })).status, 401, k);
});
await pruefe('fremde Herkunft, fehlende Kennung, falsche Methode, kaputte Anfrage', async () => {
  const d = { keks: M, daten: { nummer: '0000001' } };
  assert.equal((await ruf(A, 'nachschlagen', { ...d, kopf: { Origin: 'https://boese.example' } })).status, 403);
  assert.equal((await ruf(A, 'nachschlagen', { ...d, kopf: { 'X-Tagesabschluss': '' } })).status, 403);
  assert.equal((await ruf(A, 'einloesen', { methode: 'GET', keks: M })).status, 405);
  assert.equal((await ruf(A, 'nachschlagen', { keks: M, roh: '{kaputt' })).status, 400);
  assert.equal((await ruf(A, 'loeschen', { keks: V })).status, 404);
});

const vorher = await zahlen(); const soll = { aus: 0, ein: 0, n: 0, voll: 0, sv: 0, svCent: 0, se: 0, seCent: 0 };
const seStorno = cent => { soll.ein -= cent; soll.se++; soll.seCent += cent; }, svStorno = cent => { soll.aus -= cent; soll.n--; soll.sv++; soll.svCent += cent; };

console.log('Beispiel aus der Anforderung (50,00 €)');
const G = nummer(); const b1 = beleg();
await pruefe('Gutschein 50,00 € mit führenden Nullen speichern', async () => { const r = await verkauf({ nummer: G }); assert.equal(r.status, 200); assert.equal(r.d.buchung.nummer, G); assert.equal(r.d.buchung.ausgangswertCent, 5000); soll.aus += 5000; soll.n++; });
await pruefe('15,50 € einlösen → Restwert 34,50 €', async () => { const r = await einloesung({ nummer: G, betragCent: 1550, rechnungsnummer: b1 }); assert.equal(r.status, 200); assert.equal(r.d.buchung.restwertCent, 3450); });
await pruefe('10,00 € einlösen → Restwert 24,50 €', async () => assert.equal((await einloesung({ nummer: G, betragCent: 1000 })).d.buchung.restwertCent, 2450));
await pruefe('30,00 € → „Ungültiger Betrag!“, nichts gebucht', async () => { const r = await einloesung({ nummer: G, betragCent: 3000 }); assert.equal(r.status, 409); assert.equal(r.d.fehler, 'Ungültiger Betrag!'); assert.equal(r.d.restwertCent, 2450); assert.equal((await suche(G)).restwertCent, 2450); });
await pruefe('24,50 € → Restwert 0,00 €, vollständig', async () => { assert.equal((await einloesung({ nummer: G, betragCent: 2450 })).d.buchung.restwertCent, 0); soll.ein += 5000; soll.voll++; });
await pruefe('weitere Einlösung verhindert', async () => { const r = await einloesung({ nummer: G, betragCent: 1 }); assert.equal(r.status, 409); assert.equal(r.d.code, 'vollstaendig'); });
await pruefe('Verlauf vollständig und richtig gerechnet', async () => {
  const g = await suche(G); assert.equal(g.status, 'vollstaendig'); assert.equal(g.eingeloestCent, 5000); assert.equal(g.ausgabedatum, heute);
  assert.deepEqual(g.einloesungen.map(e => [e.datum, e.betragCent, e.restwertCent]), [[heute, 1550, 3450], [heute, 1000, 2450], [heute, 2450, 0]]); assert.equal(g.einloesungen[0].rechnungsnummer, b1);
});

console.log('Eingaben');
await pruefe('Gutscheinnummer doppelt → abgelehnt, auch über VR Smartguide und in anderer Schreibweise', async () => {
  const r = await verkauf({ nummer: G, ausgangswertCent: 9900 }); assert.equal(r.status, 409); assert.equal(r.d.code, 'vergeben'); assert.equal(r.d.vorhanden.ausgangswertCent, 5000);
  assert.equal((await verkauf({ nummer: G, herkunft: 'vr-smartguide' })).status, 409);
  const teil = `${lauf}-${++zaehler}`, n = `RE-${teil}a`; assert.equal((await verkauf({ nummer: n, herkunft: 'vr-smartguide', ausgangswertCent: 100 })).status, 200); soll.aus += 100; soll.n++;
  assert.equal((await verkauf({ nummer: ` re-${teil} A`, herkunft: 'vr-smartguide' })).status, 409); assert.equal((await suche(n.toLowerCase())).nummer, n);
});
await pruefe('VR-Smartguide-Nummern: viele Schreibweisen möglich, jede nur einmal', async () => {
  const t = `${lauf}-${++zaehler}`;
  for (const n of [`${t}`, `RE-2027/${t}`, `RG_${t}.1`, `Nr. ${t}`, `2027:${t}`, `R#${t}`, `A+B*${t}`, `R&D (${t}), 2`, `${t}-`.padEnd(40, '7')]) {
    const r = await verkauf({ nummer: n, herkunft: 'vr-smartguide', ausgangswertCent: 100 }); assert.equal(r.status, 200, n); assert.equal(r.d.buchung.nummer, n); soll.aus += 100; soll.n++;
    for (const gleich of [n, n.toLowerCase(), ` ${n.replace(/-/g, '\u2013')} `, n.replace(/-/g, ' - ')]) { const d = await verkauf({ nummer: gleich, herkunft: 'vr-smartguide' }); assert.equal(d.status, gleich.trim().length > 40 ? 400 : 409, `${gleich} darf nicht noch einmal gehen`); if (d.status === 409) assert.equal(d.d.code, 'vergeben'); }
    assert.equal((await suche(n.toUpperCase())).nummer, n);
  }
  for (const n of ['x'.repeat(41), 'Ü-1', '=1+1', '-1', '#1', '()', '1;2', '1"2', '1\\2', '1%2', '1\u00002']) { const r = await verkauf({ nummer: n, herkunft: 'vr-smartguide' }); assert.equal(r.status, 400, n); assert.equal(r.d.feld, 'nummer'); }
});
await pruefe('führende Nullen: 0000012 und 12 sind verschieden', async () => { const ohne = G.replace(/^0+/, ''); if (ohne !== G) assert.equal((await ruf(A, 'nachschlagen', { keks: M, daten: { nummer: ohne } })).status, 404); });
await pruefe('unbekannte Nummer: nachschlagen und einlösen 404', async () => { assert.equal((await ruf(A, 'nachschlagen', { keks: M, daten: { nummer: 'GIBTESNICHT' } })).status, 404); assert.equal((await einloesung({ nummer: 'GIBTESNICHT', betragCent: 100 })).status, 404); });
await pruefe('ungültige Verkäufe abgelehnt', async () => {
  for (const d of [{ ausgangswertCent: 0 }, { ausgangswertCent: -5000 }, { ausgangswertCent: 10.5 }, { ausgangswertCent: '5000' }, { ausgangswertCent: null }, { ausgangswertCent: 500001 }, { ausgangswertCent: 1e21 }, { nummer: '' }, { nummer: '12345' }, { nummer: '12345678' }, { nummer: '12A4567' }, { nummer: 1234567 },
    { herkunft: 'vr-smartguide', nummer: '<b>1</b>' }, { herkunft: 'vr-smartguide', nummer: "1' OR '1'='1" }, { herkunft: 'andere' }, { ausgabedatum: tage(1) }, { ausgabedatum: '2026-02-30' }, { ausgabedatum: '' }, { ausgabedatum: '1999-01-01' }, { vorgang: 'x' }]) { const r = await verkauf(d); assert.equal(r.status, 400, JSON.stringify(d) + ' → ' + r.status); assert.ok(r.d.fehler); }
});
const H = nummer();
await pruefe('ungültige Einlösungen abgelehnt, Restwert unverändert', async () => {
  assert.equal((await verkauf({ nummer: H, ausgabedatum: tage(-3) })).status, 200); soll.aus += 5000; soll.n++;
  for (const d of [{ betragCent: 0 }, { betragCent: -100 }, { betragCent: 1.5 }, { betragCent: '100' }, {}, { betragCent: 100, rechnungsnummer: '123456' }, { betragCent: 100, rechnungsnummer: '' }, { betragCent: 100, rechnungsnummer: H }, { betragCent: 100, einloesedatum: tage(1) }, { betragCent: 100, einloesedatum: tage(-4) }]) assert.equal((await einloesung({ nummer: H, ...d })).status, 400, JSON.stringify(d));
  assert.equal((await suche(H)).restwertCent, 5000);
});

console.log('Doppelte und gleichzeitige Anfragen');
await pruefe('10× derselbe Verkauf gleichzeitig über beide Server → 1 Gutschein', async () => {
  const d = { vorgang: uuid(), nummer: nummer(), ausgangswertCent: 2000 }; const r = await Promise.all(Array.from({ length: 10 }, (_, i) => verkauf(d, i % 2 ? A : B)));
  assert.deepEqual([...new Set(r.map(x => x.status))], [200]); soll.aus += 2000; soll.n++; assert.equal((await verkauf(d)).d.buchung.wiederholt, true);
});
await pruefe('10× dieselbe Einlösung gleichzeitig → 1× gebucht', async () => {
  const d = { vorgang: uuid(), nummer: H, betragCent: 1000, rechnungsnummer: beleg() }; const r = await Promise.all(Array.from({ length: 10 }, (_, i) => einloesung(d, i % 2 ? A : B)));
  assert.deepEqual([...new Set(r.map(x => x.status))], [200]); assert.deepEqual([...new Set(r.map(x => x.d.buchung.restwertCent))], [4000]); soll.ein += 1000; const g = await suche(H); assert.equal(g.restwertCent, 4000); assert.equal(g.einloesungen.length, 1);
});
await pruefe('Wiederholung mit geändertem Betrag → nicht gebucht, alte Buchung wird gezeigt', async () => {
  const d = { vorgang: uuid(), nummer: H, betragCent: 500, rechnungsnummer: beleg() }; assert.equal((await einloesung(d)).status, 200); soll.ein += 500;
  const r = await einloesung({ ...d, betragCent: 700 }); assert.equal(r.status, 409); assert.equal(r.d.code, 'vorgang'); assert.equal(r.d.gespeichert.betragCent, 500); assert.equal((await suche(H)).restwertCent, 3500);
  const v = await ruf(A, 'vorgang', { keks: M, daten: { vorgang: d.vorgang } }); assert.equal(v.d.buchung.betragCent, 500); assert.equal((await ruf(A, 'vorgang', { keks: M, daten: { vorgang: uuid() } })).d.buchung, null);
});
await pruefe('derselbe Kassenbeleg zweimal auf einem Gutschein → abgelehnt', async () => { const rechnungsnummer = beleg(); assert.equal((await einloesung({ nummer: H, betragCent: 100, rechnungsnummer })).status, 200); soll.ein += 100; const r = await einloesung({ nummer: H, betragCent: 100, rechnungsnummer }); assert.equal(r.status, 409); assert.equal(r.d.code, 'beleg'); });
await pruefe('zwei Geräte lösen gleichzeitig je 30,00 € von 50,00 € ein → genau eine (20 Runden)', async () => {
  for (let i = 0; i < 20; i++) { const n = nummer(); await verkauf({ nummer: n }); const r = await Promise.all([einloesung({ nummer: n, betragCent: 3000 }, A), einloesung({ nummer: n, betragCent: 3000 }, B)]);
    assert.deepEqual(r.map(x => x.status).sort(), [200, 409]); const g = await suche(n); assert.equal(g.restwertCent, 2000); assert.equal(g.einloesungen.length, 1); soll.aus += 5000; soll.ein += 3000; soll.n++; }
});
await pruefe('20 gleichzeitige Einlösungen à 3,00 € auf 50,00 € → 16 gebucht, Rest 2,00 €, Kette lückenlos', async () => {
  const n = nummer(); await verkauf({ nummer: n }); const r = await Promise.all(Array.from({ length: 20 }, (_, i) => einloesung({ nummer: n, betragCent: 300, rechnungsnummer: String(8000000 + i) }, i % 2 ? A : B)));
  assert.equal(r.filter(x => x.status === 200).length, 16); const g = await suche(n); assert.equal(g.restwertCent, 200); g.einloesungen.forEach((e, i) => assert.equal(e.restwertCent, 5000 - 300 * (i + 1))); soll.aus += 5000; soll.ein += 4800; soll.n++;
});
await pruefe('dieselbe Gutscheinnummer gleichzeitig auf zwei Geräten verkauft → genau einer', async () => { const n = nummer(); const r = await Promise.all([verkauf({ nummer: n, ausgangswertCent: 1000 }, A), verkauf({ nummer: n, ausgangswertCent: 1000 }, B)]); assert.deepEqual(r.map(x => x.status).sort(), [200, 409]); soll.aus += 1000; soll.n++; });

console.log('Storno und Korrektur');
await pruefe('ohne brauchbare Begründung, mit ungültigen Kennungen: nichts gebucht', async () => {
  const g = await anlegen(5000, [1000]);
  for (const grund of [undefined, null, '', '    ', 'abc', '-----', '12345678', 'x'.repeat(301), 12345, {}]) { const r = await storno({ gutschein: g.id, einloesung: g.einloesungen[0].id, grund }); assert.equal(r.status, 400, String(grund)); assert.equal(r.d.feld, 'grund'); }
  for (const d of [{}, { gutschein: '1' }, { gutschein: -1 }, { gutschein: 1.5 }, { gutschein: g.id, einloesung: '1' }, { gutschein: g.id, einloesung: 0 }, { gutschein: g.id, vorgang: 'x' }, { gutschein: g.id, ersatz: 'x' }, { gutschein: g.id, ersatz: {} }]) assert.equal((await storno(d)).status, 400, JSON.stringify(d));
  const fremd = await anlegen(5000); for (const d of [{ gutschein: 2000000000 }, { gutschein: fremd.id, einloesung: g.einloesungen[0].id }, { gutschein: g.id, einloesung: 2000000000 }]) assert.equal((await storno(d)).status, 404, JSON.stringify(d));
  const n = await intern(g.nummer); assert.equal(n.restwertCent, 4000); assert.equal(n.stornos.length, 0);
});
await pruefe('Einlösung stornieren: Gegenbuchung, Original unverändert, Restwert stimmt; Mitarbeiter sehen das Storno ohne Begründung', async () => {
  const g = await anlegen(5000, [1550, 1000]), [e1, e2] = g.einloesungen; const r = await storno({ gutschein: g.id, einloesung: e1.id, grund: '  falscher   Tisch ' }); assert.equal(r.status, 200); seStorno(1550);
  assert.equal(r.d.buchung.restwertCent, 4000); assert.equal(r.d.buchung.warVollstaendig, false); const n = await intern(g.nummer);
  assert.deepEqual(n.einloesungen, [{ ...e1, storniert: true }, e2]); assert.deepEqual(n.stornos.map(s => [s.nr, s.zuNr, s.betragCent, s.restwertCent, s.grund, s.datum]), [[3, 1, 1550, 4000, 'falscher Tisch', heute]]); assert.equal(n.restwertCent, 4000); assert.equal(n.status, 'teilweise');
  const m = await suche(g.nummer); assert.equal(m.restwertCent, 4000); assert.equal(m.stornos.length, 1); assert.ok(!JSON.stringify(m).includes('falscher Tisch')); assert.ok(!('id' in m) && m.einloesungen.every(e => !('id' in e)));
  assert.equal((await einloesung({ nummer: g.nummer, betragCent: 4001 })).status, 409); assert.equal((await einloesung({ nummer: g.nummer, betragCent: 4000 })).d.buchung.restwertCent, 0); soll.ein += 4000; soll.voll++;
});
await pruefe('vollständig eingelöster Gutschein wird durch Storno wieder gültig, derselbe Kassenbeleg danach wieder verwendbar', async () => {
  const g = await anlegen(3000, [3000]); const e = g.einloesungen[0]; assert.equal(g.status, 'vollstaendig'); assert.equal((await einloesung({ nummer: g.nummer, betragCent: 1 })).d.code, 'vollstaendig');
  const r = await storno({ gutschein: g.id, einloesung: e.id }); assert.equal(r.d.buchung.warVollstaendig, true); assert.equal(r.d.buchung.restwertCent, 3000); seStorno(3000); soll.voll--; assert.equal((await suche(g.nummer)).status, 'offen');
  assert.equal((await einloesung({ nummer: g.nummer, betragCent: 1200, rechnungsnummer: e.rechnungsnummer })).status, 200); soll.ein += 1200; assert.equal((await einloesung({ nummer: g.nummer, betragCent: 100, rechnungsnummer: e.rechnungsnummer })).d.code, 'beleg');
});
await pruefe('doppeltes Storno: nacheinander, 10× dieselbe Anfrage und 10 verschiedene gleichzeitig → genau eine Gegenbuchung', async () => {
  const g = await anlegen(5000, [1000, 500]), [e1, e2] = g.einloesungen; const d = { vorgang: uuid(), gutschein: g.id, einloesung: e1.id, grund: 'doppelt getippt' };
  const r = await Promise.all(Array.from({ length: 10 }, (_, i) => storno(d, i % 2 ? A : B))); assert.deepEqual([...new Set(r.map(x => x.status))], [200]); assert.deepEqual([...new Set(r.map(x => x.d.buchung.restwertCent))], [4500]); seStorno(1000);
  assert.equal((await storno({ gutschein: g.id, einloesung: e1.id })).d.code, 'schon_storniert');
  const v = await Promise.all(Array.from({ length: 10 }, (_, i) => storno({ gutschein: g.id, einloesung: e2.id }, i % 2 ? A : B))); assert.equal(v.filter(x => x.status === 200).length, 1); assert.ok(v.filter(x => x.status !== 200).every(x => x.status === 409 && x.d.code === 'schon_storniert')); seStorno(500);
  const n = await intern(g.nummer); assert.equal(n.restwertCent, 5000); assert.equal(n.stornos.length, 2); assert.equal(n.status, 'offen');
  const a = await storno({ ...d, grund: 'ganz anderer Grund' }); assert.equal(a.status, 409); assert.equal(a.d.code, 'vorgang'); assert.equal(a.d.gespeichert.grund, 'doppelt getippt');
  const s = k => ruf(A, 'vorgang', { keks: k, daten: { vorgang: d.vorgang } }); assert.equal((await s(V)).d.buchung.art, 'storno'); assert.equal((await s(M)).status, 403);
});
await pruefe('Verkauf mit wirksamer Einlösung: Storno verweigert; erst nach Storno aller Einlösungen möglich, danach ungültig', async () => {
  const g = await anlegen(5000, [1000, 500]); for (const d of [{}, { ersatz: { herkunft: 'flatpay', nummer: g.nummer, ausgabedatum: heute, ausgangswertCent: 6000 } }]) { const r = await storno({ gutschein: g.id, ...d }); assert.equal(r.status, 409); assert.equal(r.d.code, 'eingeloest'); }
  assert.equal((await intern(g.nummer)).stornos.length, 0); await storno({ gutschein: g.id, einloesung: g.einloesungen[0].id }); seStorno(1000); assert.equal((await storno({ gutschein: g.id })).d.code, 'eingeloest'); await storno({ gutschein: g.id, einloesung: g.einloesungen[1].id }); seStorno(500);
  const r = await storno({ gutschein: g.id }); assert.equal(r.status, 200); assert.equal(r.d.buchung.restwertCent, 0); svStorno(5000); const n = await suche(g.nummer); assert.deepEqual([n.status, n.restwertCent, n.eingeloestCent, n.einloesungen.length, n.stornos.length], ['storniert', 0, 0, 2, 3]);
  const e = await einloesung({ nummer: g.nummer, betragCent: 100 }); assert.equal(e.status, 409); assert.equal(e.d.code, 'storniert'); assert.equal((await storno({ gutschein: g.id })).d.code, 'schon_storniert'); assert.equal((await storno({ gutschein: g.id, einloesung: g.einloesungen[0].id })).d.code, 'schon_storniert');
});
await pruefe('stornierte Nummer neu verkaufen: neuer Stand gilt, alter Eintrag bleibt sichtbar; dritte Erfassung ohne Storno verweigert', async () => {
  const g = await anlegen(5000); await storno({ gutschein: g.id }); svStorno(5000); assert.equal((await verkauf({ nummer: g.nummer, ausgangswertCent: 4000 })).status, 200); soll.aus += 4000; soll.n++; assert.equal((await verkauf({ nummer: g.nummer })).d.code, 'vergeben');
  const n = await suche(g.nummer); assert.deepEqual([n.fassung, n.restwertCent, n.status], [2, 4000, 'offen']); const alle = (await liste()).filter(x => x.nummer === g.nummer); assert.deepEqual(alle.map(x => [x.fassung, x.status]), [[2, 'offen'], [1, 'storniert']]); assert.equal((await einloesung({ nummer: g.nummer, betragCent: 4000 })).d.buchung.restwertCent, 0); soll.ein += 4000; soll.voll++;
});
await pruefe('Einlösung korrigieren: Storno und richtige Buchung zusammen; scheitert ein Teil, bleibt alles beim Alten', async () => {
  const g = await anlegen(5000, [2000, 1000]), [e, zwei] = g.einloesungen; const ersatz = { nummer: g.nummer, einloesedatum: heute, betragCent: 200, rechnungsnummer: e.rechnungsnummer }; const k = (x, y = {}) => storno({ gutschein: g.id, einloesung: e.id, ersatz: { ...ersatz, ...x }, ...y });
  for (const [x, status, code] of [[{ betragCent: 4001 }, 409, 'betrag'], [{ betragCent: 2000 }, 400, 'unveraendert'], [{ rechnungsnummer: zwei.rechnungsnummer }, 409, 'beleg'], [{ einloesedatum: tage(-1) }, 400, 'datum'], [{ einloesedatum: tage(1) }, 400, 'eingabe'], [{ nummer: G }, 400, 'nummer'], [{ betragCent: 0 }, 400, 'eingabe']]) { const r = await k(x); assert.equal(r.status, status, JSON.stringify(x)); assert.equal(r.d.code, code); }
  let n = await intern(g.nummer); assert.equal(n.restwertCent, 2000); assert.equal(n.stornos.length, 0); assert.equal(n.einloesungen.length, 2);
  const vorgang = uuid(), r = await Promise.all([k({}, { vorgang }), k({}, { vorgang })]); for (const x of r) { assert.equal(x.status, 200); assert.equal(x.d.buchung.restwertCent, 3800); assert.equal(x.d.buchung.ersatz.betragCent, 200); } seStorno(2000); soll.ein += 200;
  n = await intern(g.nummer); assert.deepEqual(n.einloesungen.map(x => [x.nr, x.betragCent, x.restwertCent, x.storniert, x.korrektur]), [[1, 2000, 3000, true, false], [2, 1000, 2000, false, false], [4, 200, 3800, false, true]]); assert.deepEqual(n.stornos.map(s => [s.nr, s.zuNr, s.restwertCent]), [[3, 1, 4000]]);
});
await pruefe('Verkauf korrigieren: Wert und Nummer; belegte Nummer verweigert und der alte Gutschein bleibt gültig', async () => {
  const g = await anlegen(5000), andere = await anlegen(1000); const ersatz = { herkunft: 'flatpay', nummer: g.nummer, ausgabedatum: heute, ausgangswertCent: 5000 };
  assert.equal((await storno({ gutschein: g.id, ersatz })).d.code, 'unveraendert'); assert.equal((await storno({ gutschein: g.id, ersatz: { ...ersatz, nummer: andere.nummer } })).d.code, 'vergeben'); assert.equal((await suche(g.nummer)).status, 'offen');
  const r = await storno({ gutschein: g.id, ersatz: { ...ersatz, ausgangswertCent: 500 } }); assert.equal(r.status, 200); assert.equal(r.d.buchung.ersatz.ausgangswertCent, 500); svStorno(5000); soll.aus += 500; soll.n++; const n = await intern(g.nummer); assert.deepEqual([n.fassung, n.restwertCent, n.ersetzt], [2, 500, g.nummer]);
  const neu = nummer(); assert.equal((await storno({ gutschein: n.id, ersatz: { ...ersatz, nummer: neu, ausgangswertCent: 500 } })).status, 200); svStorno(500); soll.aus += 500; soll.n++; const alt = await suche(g.nummer); assert.deepEqual([alt.status, alt.ersetztDurch], ['storniert', neu]); assert.equal((await suche(neu)).restwertCent, 500);
});
await pruefe('gleichzeitig: Verkauf stornieren und einlösen → nie beides (20 Runden)', async () => {
  const sieger = { storno: 0, einloesung: 0 }; for (let i = 0; i < 20; i++) { const n = nummer(); await verkauf({ nummer: n }); soll.aus += 5000; soll.n++; const g = { nummer: n, id: null }; g.id = (await intern(n)).id;
    const [s, e] = await Promise.all([warte(i % 5).then(() => storno({ gutschein: g.id }, A)), warte(i % 2 * 3).then(() => einloesung({ nummer: n, betragCent: 1000 }, B))]); assert.deepEqual([s.status, e.status].sort(), [200, 409]);
    const x = await suche(n); if (s.status === 200) { sieger.storno++; svStorno(5000); assert.equal(e.d.code, 'storniert'); assert.deepEqual([x.status, x.einloesungen.length], ['storniert', 0]); } else { sieger.einloesung++; soll.ein += 1000; assert.equal(s.d.code, 'eingeloest'); assert.deepEqual([x.restwertCent, x.stornos.length], [4000, 0]); } } console.log('         zuerst da:', JSON.stringify(sieger));
});
await pruefe('gleichzeitig: Einlösung stornieren, korrigieren und weiter einlösen → Kette lückenlos, nie über dem Wert (20 Runden)', async () => {
  for (let i = 0; i < 20; i++) { const g = await anlegen(5000, [3000]), e = g.einloesungen[0]; const r = await Promise.all([storno({ gutschein: g.id, einloesung: e.id }, A), storno({ gutschein: g.id, einloesung: e.id, ersatz: { nummer: g.nummer, einloesedatum: heute, betragCent: 2500, rechnungsnummer: e.rechnungsnummer } }, B), einloesung({ nummer: g.nummer, betragCent: 2000 }, A), einloesung({ nummer: g.nummer, betragCent: 2000 }, B), einloesung({ nummer: g.nummer, betragCent: 2000 }, A)]);
    assert.ok(r.every(x => x.status === 200 || x.status === 409), JSON.stringify(r.map(x => [x.status, x.d.code]))); assert.ok(r.slice(0, 2).filter(x => x.status === 200).length <= 1);
    const n = await intern(g.nummer); const ein = r.slice(2).filter(x => x.status === 200).length * 2000; if (r[0].status === 200 || r[1].status === 200) seStorno(3000); if (r[1].status === 200) soll.ein += 2500; soll.ein += ein; assert.equal(n.eingeloestCent, ein + (r[1].status === 200 ? 2500 : r[0].status === 200 ? 0 : 3000)); if (n.restwertCent === 0) soll.voll++; }
});
await pruefe('jeder Gutschein: laufende Nummern lückenlos, jeder Restwert aus dem Verlauf nachgerechnet', async () => {
  const l = await liste(); for (const g of l) { const b = [...g.einloesungen, ...g.stornos.map(s => ({ ...s, storno: true }))].sort((x, y) => x.nr - y.nr); let rest = g.ausgangswertCent; b.forEach((x, i) => { assert.equal(x.nr, i + 1); rest = x.storno ? (x.zuNr === null ? 0 : rest + x.betragCent) : rest - x.betragCent; assert.ok(rest >= 0 && rest <= g.ausgangswertCent); assert.equal(x.restwertCent, rest, g.nummer); }); assert.equal(g.restwertCent, rest); assert.ok(g.stornos.every(s => s.grund.length >= 5)); } console.log('         nachgerechnet:', l.length, 'Gutscheine');
});

console.log('Verwaltung');
await pruefe('alle sechs Kennzahlen stimmen mit der unabhängigen Mitrechnung', async () => {
  const k = await zahlen(); const plus = s => k[s] - vorher[s];
  assert.deepEqual({ aus: plus('ausgegebenCent'), ein: plus('eingeloestCent'), offen: plus('offenCent'), n: plus('anzahl'), mit: plus('mitRestwert'), voll: plus('vollstaendig'), sv: plus('stornierteVerkaeufe'), svCent: plus('stornierteVerkaeufeCent'), se: plus('stornierteEinloesungen'), seCent: plus('stornierteEinloesungenCent') },
    { ...soll, offen: soll.aus - soll.ein, mit: soll.n - soll.voll });
});
await pruefe('Liste und Kennzahlen passen zusammen; Datensicherung mit gültiger Prüfsumme', async () => {
  const { gutscheine: alle, kennzahlen: k } = (await ruf(B, 'uebersicht', { methode: 'GET', keks: V })).d; const l = alle.filter(g => g.status !== 'storniert'); const summe = f => l.reduce((s, g) => s + f(g), 0);
  assert.deepEqual([summe(g => g.ausgangswertCent), summe(g => g.eingeloestCent), summe(g => g.restwertCent), l.length, l.filter(g => g.restwertCent > 0).length, l.filter(g => g.status === 'vollstaendig').length, alle.length - l.length], [k.ausgegebenCent, k.eingeloestCent, k.offenCent, k.anzahl, k.mitRestwert, k.vollstaendig, k.stornierteVerkaeufe]);
  const s = (await ruf(A, 'datensicherung', { methode: 'GET', keks: V })).d; assert.equal(s.gutscheine.length, alle.length); assert.equal(crypto.createHash('sha256').update(JSON.stringify(s.gutscheine)).digest('hex'), s.pruefsumme);
});
await pruefe('Abmelden: beide Cookies gelöscht; „nur Verwaltung sperren“ lässt Mitarbeiter angemeldet', async () => { assert.equal((await ruf(A, 'abmelden', {})).setCookie.length, 2); const r = await ruf(A, 'abmelden', { daten: { nur: 'verwaltung' } }); assert.equal(r.setCookie.length, 1); assert.match(r.setCookie[0], /^__Host-gutscheine-verwaltung=;.*Max-Age=0/); });

console.log(`\n${gut} bestanden, ${schlecht.length} fehlgeschlagen${schlecht.length ? ': ' + schlecht.join(' | ') : ''}`);
process.exitCode = schlecht.length ? 1 : 0;
