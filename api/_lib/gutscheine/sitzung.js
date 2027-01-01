// Gutscheinverwaltung – Anmeldung mit zwei Rollen.
//
//   mitarbeiter   verkaufen, einlösen, nachschlagen            Sitzung 12 Stunden
//   verwaltung    zusätzlich Liste, Kennzahlen, Datensicherung  Sitzung 60 Minuten
//
// Umgebungsvariablen (nie im Code, nie im Browser):
//   GUTSCHEINE_PASSWORT_MITARBEITER   scrypt-Hash des Mitarbeiter-Passworts  (tools/gutscheine/passwort.mjs)
//   GUTSCHEINE_PASSWORT_VERWALTUNG    scrypt-Hash des Verwaltungs-Passworts
//   GUTSCHEINE_SESSION_SECRET         zufälliger Schlüssel (mind. 32 Zeichen) zum Signieren der Sitzungen
//
// Bewusst getrennt vom Passwort des Tagesabschlusses: Wer nur Monitore oder Kassenbons pflegt, hat damit keinen
// Zugriff auf Guthaben. Zwei eigene Cookies, damit am Bistro-Tablet die Verwaltung gesperrt werden kann, ohne die
// Mitarbeiter abzumelden. Der Signaturschlüssel hängt vom Passwort-Hash ab: neues Passwort = alle abgemeldet.

import crypto from 'node:crypto';
import { promisify } from 'node:util';
import { fehler, kekse } from '../tagesabschluss/antwort.js';
import { merkeVersuch, merkeErfolg } from './datenbank.js';

const scrypt = promisify(crypto.scrypt);
const ROLLEN = {
  mitarbeiter: { keks: '__Host-gutscheine', hash: 'GUTSCHEINE_PASSWORT_MITARBEITER', sekunden: 12 * 60 * 60 },
  verwaltung: { keks: '__Host-gutscheine-verwaltung', hash: 'GUTSCHEINE_PASSWORT_VERWALTUNG', sekunden: 60 * 60 },
};
const MAX_JE_GERAET = 10;    // Fehlversuche je Rolle in 15 Minuten; das ganze Bistro teilt sich meist eine Internetadresse
const MAX_GESAMT = 200;      // über alle Geräte; gilt nicht für Geräte, die sich in den letzten 14 Tagen richtig angemeldet haben

const geheimnis = () => process.env.GUTSCHEINE_SESSION_SECRET || '';
export const istRolle = r => Object.hasOwn(ROLLEN, String(r));
export const istEingerichtet = () => geheimnis().length >= 32 && Object.values(ROLLEN).every(r => /^scrypt:/.test(process.env[r.hash] || ''));

const hmac = (schluessel, text) => crypto.createHmac('sha256', schluessel).update(text).digest();
const signierSchluessel = rolle => hmac(geheimnis(), `gutscheine-sitzung-v1|${rolle}|${process.env[ROLLEN[rolle].hash]}`);

/** Hash-Form: scrypt:N:r:p:salz:hash (base64url) – erzeugt tools/gutscheine/passwort.mjs */
export async function passwortStimmt(eingabe, hash) {
  const [art, N, r, p, salz, soll] = String(hash).split(':');
  if (art !== 'scrypt' || typeof eingabe !== 'string' || !eingabe || eingabe.length > 200) return false;
  const sollBytes = Buffer.from(soll, 'base64url');
  const ist = await scrypt(eingabe.normalize('NFC'), Buffer.from(salz, 'base64url'), sollBytes.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 128 * 1024 * 1024 });
  return crypto.timingSafeEqual(ist, sollBytes);
}

function neuerKeks(rolle) {
  const { keks, sekunden } = ROLLEN[rolle];
  const inhalt = `v1.${Math.floor(Date.now() / 1000) + sekunden}.${crypto.randomBytes(18).toString('base64url')}`;
  return `${keks}=${inhalt}.${hmac(signierSchluessel(rolle), inhalt).toString('base64url')}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${sekunden}`;
}

export const abmeldeKekse = nur => Object.entries(ROLLEN).filter(([rolle]) => !nur || rolle === nur)
  .map(([, r]) => `${r.keks}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`);

function sitzungGueltig(request, rolle) {
  const teile = (kekse(request)[ROLLEN[rolle].keks] || '').split('.');
  if (teile.length !== 4 || teile[0] !== 'v1') return false;
  const soll = hmac(signierSchluessel(rolle), teile.slice(0, 3).join('.'));
  const ist = Buffer.from(teile[3], 'base64url');
  if (ist.length !== soll.length || !crypto.timingSafeEqual(ist, soll)) return false;
  const ablauf = Number(teile[1]);
  return Number.isInteger(ablauf) && ablauf > Math.floor(Date.now() / 1000);
}

/** höchste gültige Rolle dieser Anfrage oder null; die Verwaltung darf alles, was Mitarbeiter dürfen */
export function rolleVon(request) {
  if (!istEingerichtet()) return null;
  return ['verwaltung', 'mitarbeiter'].find(r => sitzungGueltig(request, r)) ?? null;
}

/** null = erlaubt, sonst fertige Fehlerantwort */
export function verweigert(request, noetig) {
  const rolle = rolleVon(request);
  if (!rolle) return fehler(401, 'Bitte melde dich an.', { code: 'sitzung' });
  if (noetig === 'verwaltung' && rolle !== 'verwaltung') return fehler(403, 'Dafür ist das Passwort der Verwaltung nötig.', { code: 'rolle' });
  return null;
}

/** nicht umkehrbare Kennung des Geräts für die Zählung der Fehlversuche (Internetadresse wird nicht gespeichert) */
function geraet(request) {
  const ip = (request.headers.get('x-real-ip') || request.headers.get('x-forwarded-for') || '').split(',')[0].trim() || 'unbekannt';
  return hmac(geheimnis(), 'geraet|' + ip).toString('base64url').slice(0, 32);
}

/** → { keks } oder { fehler } */
export async function melde(request, rolle, passwort) {
  const g = geraet(request);
  const versuche = await merkeVersuch(g, rolle, MAX_JE_GERAET);
  if (versuche.geraet > MAX_JE_GERAET || (versuche.alle > MAX_GESAMT && !versuche.bekannt)) {
    const m = versuche.minuten;
    return { fehler: fehler(429, `Zu viele Fehlversuche. Bitte in ${m} ${m === 1 ? 'Minute' : 'Minuten'} erneut versuchen.`, { code: 'gesperrt' }) };
  }
  if (!await passwortStimmt(passwort, process.env[ROLLEN[rolle].hash])) return { fehler: fehler(401, 'Das Passwort ist falsch.', { code: 'passwort' }) };
  await merkeErfolg(g, rolle);
  return { keks: neuerKeks(rolle) };
}
