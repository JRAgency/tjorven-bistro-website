// /api/gutscheine/<aktion>/ – alle Anfragen der Gutscheinverwaltung in einer Function.
//
//   GET  sitzung          angemeldet? (ohne Daten)                             offen
//   POST anmelden         { rolle, passwort }                                  offen, mit Sperre gegen Durchprobieren
//   POST abmelden         { nur?: 'verwaltung' }                               offen
//   POST verkaufen        { vorgang, ausgabedatum, ausgangswertCent, herkunft, nummer }               mitarbeiter
//   POST einloesen        { vorgang, nummer, einloesedatum, betragCent, rechnungsnummer }              mitarbeiter
//   POST nachschlagen     { nummer }   – nur lesen; POST, damit keine Nummer in Adressen und Protokollen steht
//   POST vorgang          { vorgang }  – wurde diese Buchung gespeichert?                              mitarbeiter
//   POST stornieren       { vorgang, gutschein, einloesung?, grund, ersatz? } – Gegenbuchung, auf Wunsch mit Korrektur    verwaltung
//   GET  uebersicht       alle Gutscheine und Kennzahlen                                               verwaltung
//   GET  datensicherung   vollständiger Abzug als Datei                                                verwaltung
//   GET  sicherungsstand  { fehlt } – Hinweis auf der Startseite, wenn die nächtliche Sicherung ausbleibt   mitarbeiter
//   GET  sicherung        automatische Sicherung, zweimal je Nacht (Vercel Cron, Bearer CRON_SECRET)
//
// Es gibt absichtlich keine Anfrage zum Ändern oder Löschen von Buchungen. Fehler werden gegengebucht (stornieren).

import crypto from 'node:crypto';
import { get, put } from '@vercel/blob';
import { json, fehler, nurMethoden, vonEigenerSeite, fremdeSeite, leseJson, datei } from '../_lib/tagesabschluss/antwort.js';
import * as db from '../_lib/gutscheine/datenbank.js';
import * as sitzung from '../_lib/gutscheine/sitzung.js';
import * as regeln from '../_lib/gutscheine/regeln.js';

const nichtGefunden = () => fehler(404, 'Diese Gutscheinnummer ist nicht bekannt.', { code: 'unbekannt' });

const AKTIONEN = {
  anmelden: {
    async los({ request, daten }) {
      if (!sitzung.istRolle(daten.rolle)) return fehler(400, 'Die Anfrage ist ungültig.');
      const e = await sitzung.melde(request, daten.rolle, daten.passwort);
      return e.fehler || json({ ok: true }, 200, { 'Set-Cookie': e.keks });
    },
  },
  verkaufen: {
    rolle: 'mitarbeiter', bucht: true,
    async los({ daten, rolle }) {
      const d = regeln.verkauf(daten);
      try {
        return json({ buchung: await db.verkaufe(d, rolle) });
      } catch (f) {
        if (f.code !== 'vergeben') throw f;
        const g = await db.finde(d.nummer);   // zeigen, welcher Gutschein die Nummer schon trägt
        return fehler(409, f.message, { code: 'vergeben', feld: 'nummer', vorhanden: g && { nummer: g.nummer, ausgabedatum: g.ausgabedatum, ausgangswertCent: g.ausgangswertCent } });
      }
    },
  },
  einloesen: {
    rolle: 'mitarbeiter', bucht: true,
    async los({ daten, rolle }) {
      const d = regeln.einloesung(daten);
      try {
        return json({ buchung: await db.loeseEin(d, rolle) });
      } catch (f) {
        if (f.code !== 'betrag') throw f;
        const g = await db.finde(d.nummer);
        return fehler(409, f.message, { code: 'betrag', feld: 'betrag', restwertCent: g?.restwertCent });
      }
    },
  },
  nachschlagen: {
    rolle: 'mitarbeiter',
    async los({ daten }) {
      const g = await db.finde(regeln.gutscheinnummer(daten.nummer));
      return g ? json({ gutschein: g }) : nichtGefunden();
    },
  },
  vorgang: {
    rolle: 'mitarbeiter',
    async los({ daten, rolle }) {
      const buchung = await db.zuVorgang(regeln.vorgang(daten.vorgang));
      if (buchung?.art === 'storno' && rolle !== 'verwaltung') return fehler(403, 'Dafür ist das Passwort der Verwaltung nötig.', { code: 'rolle' });
      return json({ buchung });
    },
  },
  stornieren: {
    rolle: 'verwaltung', bucht: true,
    los: async ({ daten, rolle }) => json({ buchung: await db.storniere(regeln.storno(daten), rolle) }),
  },
  sicherungsstand: { rolle: 'mitarbeiter', lesen: true, los: async () => json({ fehlt: db.umgebung() === 'echt' && await db.sicherungFehlt() }) },
  uebersicht: { rolle: 'verwaltung', lesen: true, los: async () => json(await db.uebersicht()) },
  datensicherung: {
    rolle: 'verwaltung', lesen: true,
    async los() {
      const a = await db.abzug();
      return datei(JSON.stringify(a), 'application/json; charset=utf-8', { 'Content-Disposition': `attachment; filename="gutscheine-sicherung-${regeln.heuteInBerlin()}${a.umgebung === 'test' ? '-TEST' : ''}.json"` });
    },
  },
};

/** Abzug in den privaten Blob-Speicher – bewusst bei einem anderen Anbieter als die Datenbank. Gilt erst nach dem Rücklesen. */
async function sichere() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) throw Object.assign(new Error(), { name: 'Speicher fehlt' });
  const a = await db.abzug(), inhalt = JSON.stringify(a);
  const ziel = `gutscheine/sicherungen/${regeln.heuteInBerlin()}.json`;
  await put(ziel, inhalt, { access: 'private', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true, cacheControlMaxAge: 60 });
  const r = await get(ziel, { access: 'private', useCache: false });
  if (!r?.stream || await new Response(r.stream).text() !== inhalt) throw Object.assign(new Error(), { name: 'Sicherung nicht lesbar' });
  await db.merkeSicherung(ziel, a);
  return a.gutscheine.length;
}

/**
 * Außenstehende Überwachung (GUTSCHEINE_WACHE_URL, freiwillig): Sie erwartet jede Nacht ein Lebenszeichen und schreibt
 * eine E-Mail, wenn es ausbleibt – also auch dann, wenn Vercel den Auftrag gar nicht startet. Übertragen werden keine Daten.
 */
async function lebenszeichen(ende = '') {
  const url = process.env.GUTSCHEINE_WACHE_URL;
  if (url) await fetch(url + ende, { signal: AbortSignal.timeout(8000) }).catch(() => console.error('[gutscheine] Überwachung nicht erreichbar'));
}

async function automatischeSicherung(request) {
  const soll = process.env.CRON_SECRET || '';
  const hash = t => crypto.createHash('sha256').update(t).digest();
  if (soll.length < 16 || !crypto.timingSafeEqual(hash(request.headers.get('authorization') || ''), hash(`Bearer ${soll}`))) return fehler(401, 'Diese Anfrage ist nicht erlaubt.');
  for (let versuch = 1; ; versuch++) {   // Vercel wiederholt einen gescheiterten Auftrag nicht
    try {
      const gutscheine = await sichere();
      await lebenszeichen();
      return json({ ok: true, gutscheine });
    } catch (f) {
      console.error(`[gutscheine] sicherung, Versuch ${versuch}: ${f?.name || 'Fehler'} ${f?.code || ''}`);
      if (versuch < 3) { await new Promise(r => setTimeout(r, 4000)); continue; }
      await lebenszeichen('/fail');
      return fehler(503, 'Die Sicherung ist fehlgeschlagen.');
    }
  }
}

/** Störung: nur ein Kennwort ins Protokoll, nie Nummern oder Beträge */
function stoerung(f, aktion, bucht) {
  console.error(`[gutscheine] ${aktion}: ${f?.name || 'Fehler'} ${f?.code || ''}`);
  return bucht
    ? fehler(503, 'Die Buchung konnte nicht bestätigt werden. Bitte tippe auf „Erneut versuchen“ – sie wird höchstens einmal gespeichert.', { code: 'unklar' })
    : fehler(503, 'Die Gutscheindaten sind gerade nicht erreichbar. Bitte erneut versuchen.', { code: 'stoerung' });
}

export default {
  async fetch(request) {
    const aktion = new URL(request.url).pathname.split('/').filter(Boolean)[2] || '';
    try {
      if (!sitzung.istEingerichtet() || !db.istEingerichtet()) return fehler(503, 'Die Gutscheinverwaltung ist noch nicht eingerichtet.', { code: 'nicht_eingerichtet' });
      if (aktion === 'sitzung') return request.method === 'GET' ? json({ rolle: sitzung.rolleVon(request), test: db.umgebung() === 'test', heute: regeln.heuteInBerlin() }) : nurMethoden('GET');
      if (aktion === 'sicherung') return request.method === 'GET' ? await automatischeSicherung(request) : nurMethoden('GET');

      if (aktion === 'abmelden') {
        if (request.method !== 'POST') return nurMethoden('POST');
        if (!vonEigenerSeite(request)) return fremdeSeite();
        const daten = await leseJson(request, 2000);
        const antwort = json({ ok: true });
        for (const k of sitzung.abmeldeKekse(daten.nur === 'verwaltung' ? 'verwaltung' : null)) antwort.headers.append('Set-Cookie', k);
        return antwort;
      }

      const a = Object.hasOwn(AKTIONEN, aktion) ? AKTIONEN[aktion] : null;
      if (!a) return fehler(404, 'Diese Anfrage gibt es nicht.');
      const methode = a.lesen ? 'GET' : 'POST';
      if (request.method !== methode) return nurMethoden(methode);
      if (!a.lesen && !vonEigenerSeite(request)) return fremdeSeite();
      if (a.rolle) {
        const nein = sitzung.verweigert(request, a.rolle);
        if (nein) return nein;
      }
      const daten = a.lesen ? null : await leseJson(request, 4000);
      return await a.los({ request, daten, rolle: sitzung.rolleVon(request) });
    } catch (f) {
      if (f instanceof regeln.Eingabefehler) return fehler(400, f.message, { code: 'eingabe', feld: f.feld });
      if (f instanceof db.Buchungsfehler) return fehler(f.status, f.message, { code: f.code, ...f.extra });
      if (f?.status && f.meldung) return fehler(f.status, f.meldung);   // aus leseJson
      return stoerung(f, aktion, AKTIONEN[aktion]?.bucht);
    }
  },
};
