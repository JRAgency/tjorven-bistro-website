// Gemeinsames der beiden Veröffentlichungswerkzeuge (gutscheine.mjs, website.mjs).

import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PROJEKT } from './paket.mjs';

/** Verbindungsdaten liegen nur auf diesem Rechner, nie im Projekt. In den Dateien stehen keine Passwörter. */
export const ORDNER = process.env.TJORVEN_ALLINKL || path.join(os.homedir(), '.config/tjorven-allinkl');

export function einstellungen(name) {
  const datei = path.join(ORDNER, name);
  if (!fs.existsSync(datei)) throw new Error(`Die Verbindung ist noch nicht eingerichtet (${datei}).`);
  return { github: true, ...JSON.parse(fs.readFileSync(datei, 'utf8')) };
}

export const summe = inhalt => crypto.createHash('sha256').update(inhalt).digest('hex');
export const warte = ms => new Promise(r => setTimeout(r, ms));

/** liegt der Commit auf GitHub, und sind dort alle Prüfungen bestanden? */
export function geprueft(commit) {
  const aus = execFileSync('gh', ['run', 'list', '--workflow', 'pruefungen.yml', '--commit', commit, '--limit', '1', '--json', 'status,conclusion,url'], { cwd: PROJEKT, encoding: 'utf8' });
  const [lauf] = JSON.parse(aus);
  if (!lauf) throw new Error('Zu diesem Commit gibt es auf GitHub noch keine Prüfung. Bitte zuerst pushen.');
  if (lauf.status !== 'completed' || lauf.conclusion !== 'success') throw new Error(`Die Prüfungen auf GitHub sind nicht bestanden (${lauf.conclusion || lauf.status}): ${lauf.url}`);
}

/** Abruf ohne Ausnahmen und unkomprimiert; nach zwei vergeblichen Versuchen Status 0. Wiederholt werden nur lesende Abrufe. */
export async function hole(adresse, { headers, ...optionen } = {}) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(adresse, { redirect: 'manual', cache: 'no-store', signal: AbortSignal.timeout(30000), headers: { 'Accept-Encoding': 'identity', ...headers }, ...optionen });
      return { status: r.status, kopf: r.headers, inhalt: Buffer.from(await r.arrayBuffer()) };
    } catch { if (i === 2 || optionen.method === 'POST') return { status: 0, kopf: new Headers(), inhalt: Buffer.alloc(0) }; }
  }
}

/** führt f für alle Einträge aus, höchstens n gleichzeitig */
export async function gleichzeitig(liste, n, f) {
  const offen = [...liste];
  await Promise.all(Array.from({ length: n }, async () => { while (offen.length) await f(offen.shift()); }));
}

export async function ausfuehren(befehle, aufruf) {
  const [was, ...rest] = process.argv.slice(2);
  try {
    if (!Object.hasOwn(befehle, was ?? '')) throw new Error(aufruf);
    await befehle[was](...rest);
  } catch (f) { console.error(f.message); process.exitCode = 1; }
}
