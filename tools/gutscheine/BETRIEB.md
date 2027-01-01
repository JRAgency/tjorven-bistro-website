# Gutscheinverwaltung – Betriebshandbuch

Für die Technik. Die Anleitung für das Bistro-Team ist ein eigenes Dokument (`anleitung.html` in diesem Ordner, als PDF drucken).

## Was wo liegt

| Teil | Ort |
|---|---|
| Seiten und Programm | Vercel-Projekt `tjorven-bistro-website`, Adresse `https://tjorven-bistro-website.vercel.app/gutscheine/` |
| Gutscheine und Buchungen | eigene Neon-Datenbank (Frankfurt), **nicht** Teil eines Deployments |
| Nächtliche Sicherung | privater Vercel-Blob-Speicher, `gutscheine/sicherungen/JJJJ-MM-TT.json`, wird nie automatisch gelöscht |
| Testversion | `https://tjorven-gutscheine-test.vercel.app/gutscheine/`, eigene Testdatenbank |

Test und Echtbetrieb sind doppelt getrennt: eigene Datenbank und ein Kennzeichen `test`/`echt` darin. Passt es nicht zum
Deployment, verweigert das Programm jede Buchung.

## Variablen in Vercel (Production)

| Name | Inhalt |
|---|---|
| `GUTSCHEINE_DATABASE_URL` | Verbindung der eingeschränkten Rolle `gutscheine_app` (nur lesen und anfügen) |
| `GUTSCHEINE_PASSWORT_MITARBEITER`, `GUTSCHEINE_PASSWORT_VERWALTUNG` | Hashes, gesetzt von `passwort.mjs --vercel echt` |
| `GUTSCHEINE_SESSION_SECRET` | 40 zufällige Bytes |
| `CRON_SECRET` | 24 zufällige Bytes; Vercel schickt es bei den nächtlichen Aufträgen mit |
| `GUTSCHEINE_WACHE_URL` | freiwillig: Ping-Adresse einer Überwachung wie Healthchecks.io |
| `BLOB_READ_WRITE_TOKEN` | schon vorhanden (Monitore, Tagesabschluss) |

Der Besitzer-Zugang der Datenbank gehört nie ins Vercel-Projekt. Die Neon-Datenbank deshalb **nicht** mit dem Projekt
verbinden („Connect Project“), sonst legt Vercel ihn dort als Variable ab.

## Veröffentlichen ist zweistufig

Seit 01.01.2027 ist in Vercel „Auto-assign Custom Production Domains“ **aus** (Settings → Environments → Production → Branch Tracking).
Die Monitor-Adresse wechselt deshalb nur noch durch eine ausdrückliche Freigabe. Ein Push auf `main` und jedes andere neue
Production-Deployment wartet („Staged“). In einem leeren Testprojekt geprüft: gilt auch für `<projekt>.vercel.app`, bleibt nach
`promote` und `rollback` über die CLI bestehen, Nachtaufträge laufen erst ab der Freigabe.

1. `npx vercel promote <vorschau>` – baut aus der Vorschau einen Production-Stand mit den echten Variablen. Die Monitore bleiben, wie sie sind.
2. Diesen Stand unter seiner eigenen Adresse prüfen.
3. `npx vercel promote <wartender Stand>` – schaltet die Monitor-Adresse in Sekunden um, ohne neuen Build.

Nicht davon geschützt: eine bewusste Freigabe, `vercel alias`, Umbenennen oder Löschen des Projekts. `<projekt>-<konto>.vercel.app`
zeigt immer den neuesten Production-Stand, auch einen wartenden; diese Adresse nirgends verwenden.

## Erste Inbetriebnahme

1. Neue, leere Neon-Datenbank in Frankfurt anlegen, nicht mit dem Projekt verbinden (Ordner ohne Vercel-Verknüpfung):
   `npx vercel integration add neon --name tjorven-gutscheine-echt -m region=fra1 -m auth=false --no-connect --no-env-pull`
   Danach in Neon den Verlauf für „Instant restore“ auf 7 Tage stellen (Vorgabe im Launch-Tarif: 1 Tag).
2. `GUTSCHEINE_BESITZER_URL=… node tools/gutscheine/einrichten.mjs --umgebung echt --ausgabe <datei>` – bricht ab, falls schon etwas darin ist.
3. `GUTSCHEINE_DATABASE_URL` (aus `<datei>`), `GUTSCHEINE_SESSION_SECRET` und `CRON_SECRET` für Production setzen, `<datei>` löschen.
4. `node tools/gutscheine/passwort.mjs --vercel echt` – gibt der Betreiber selbst ein. Muss **vor** Schritt 5 passieren.
5. Feature-Branch in den Betriebs-Branch übernehmen (reines Vorspulen), Vorschau prüfen, dann zweistufig veröffentlichen (siehe oben).
6. Am wartenden Stand, noch vor der Freigabe: Monitore, Bestellung, Monitorverwaltung und Tagesabschluss mit dem bisherigen Stand vergleichen,
   Schnittstellen ohne Anmeldung → 401, erste Sicherung auslösen:
   `curl -H "Authorization: Bearer $CRON_SECRET" <adresse>/api/gutscheine/sicherung/` → `{"ok":true,…}`.
   Diese Sicherung in eine leere Testdatenbank zurückspielen (siehe unten). Keine Probebuchung in der echten Datenbank, sie ließe sich nicht löschen.
7. Freigeben, alles erneut prüfen; Vercel → Settings → Cron Jobs zeigt zwei Aufträge. Bei einer Abweichung sofort `npx vercel rollback`.
8. Am nächsten Morgen: Datei der Nacht im Blob-Speicher vorhanden, kein Hinweis auf der Startseite.

## Nächtliche Sicherung

- Zwei Aufträge (2:30 und 4:30 Uhr UTC). Der zweite überschreibt dieselbe Tagesdatei und fängt auf, wenn der erste ausfällt:
  Vercel wiederholt gescheiterte Aufträge nicht und meldet sie nicht.
- Je Auftrag bis zu drei Versuche. Die Datei wird nach dem Ablegen zurückgelesen und verglichen, erst dann gilt sie als gesichert.
- Ausfall sichtbar: nach 36 Stunden auf der Startseite für alle und in der Verwaltung; mit `GUTSCHEINE_WACHE_URL` zusätzlich per E-Mail.
  Einstellung dort: erwartet täglich, Karenz 4 Stunden.
- Cron-Aufträge laufen nur auf dem Production-Deployment. Die Monitor-Adresse **ist** eines (auch wenn der Branch „preview“ heißt).

## Wiederherstellen

Vorhandene Buchungen werden dabei nie verändert; zurückgespielt wird immer in eine neue, leere Datenbank.

1. Neon: bei Fehlbedienung zuerst den Stand von vor dem Vorfall als neuen Branch wiederherstellen (Launch-Tarif: bis zu 7 Tage).
2. Sonst Sicherung: Datei aus dem Blob-Speicher oder die Datei aus „Datensicherung herunterladen“ nehmen, neue Datenbank mit
   `einrichten.mjs` anlegen, dann `GUTSCHEINE_BESITZER_URL=… node tools/gutscheine/wiederherstellen.mjs <datei>`.
   Jede Buchung wird durch dieselben Prüfungen neu gebucht; stimmt ein Wert nicht, bleibt die Datenbank leer.
3. `GUTSCHEINE_DATABASE_URL` auf die neue Datenbank stellen und neu veröffentlichen. Buchungen seit der Sicherung von den Papiergutscheinen
   und Kassenbelegen nacherfassen.

## Updates, Passwortwechsel und Rollback

- Die Buchungen liegen außerhalb der Deployments. Weder Update noch Rollback ändert sie (geprüft: neue und alte Version abwechselnd auf derselben Datenbank).
- **Passwort ändern:** `passwort.mjs --vercel echt`, dann `npx vercel redeploy <aktueller Stand> --target production` und den neuen Stand mit
  `npx vercel promote` freigeben. Erst dann gilt das neue Passwort und alle sind abgemeldet.
- **Rollback:** `npx vercel rollback`. Er bringt auch die **alten** Cron-Aufträge und Variablen zurück. Nach einem Rollback auf eine Version
  ohne Gutscheine fehlen Seiten und nächtliche Sicherung; nach einem Passwortwechsel gilt wieder das alte Passwort.
  Im Hobby-Tarif geht das nur auf den unmittelbar vorigen Stand.
- Nach jedem Rollback prüfen, ob „Auto-assign Custom Production Domains“ noch aus ist: Laut Vercel schaltet das Rückgängigmachen eines
  Rollbacks die Automatik wieder ein (über die CLI war das im Test nicht so).
- Production-Branch in Vercel ist weiterhin `main` (alter Stand ohne Monitore). Einen wartenden Stand von `main` nie freigeben.
- Datenbankänderungen nur ergänzend: erst Sicherung, dann neue Spalten oder Tabellen mit Vorgabewert, dann das neue Programm.
  Nichts umbenennen oder löschen, sonst läuft die vorige Version nach einem Rollback nicht mehr.

## Grenzen

- Liste und Sicherungs-Download sind auf 4,5 MB je Antwort begrenzt (Vercel). Gemessen: 5.000 Gutscheine mit je zwei Einlösungen = 2,7 bzw. 3,9 MB.
  Die nächtliche Sicherung ist davon nicht betroffen.
- Anmeldesperre: 10 Fehlversuche je Rolle und Internetadresse in 15 Minuten. Angemeldete Geräte arbeiten weiter.

## Prüfen

`node tools/gutscheine/pruefung.mjs <adresse>` – nur gegen eine Testumgebung; gegen den Echtbetrieb verweigert sich das Skript.
