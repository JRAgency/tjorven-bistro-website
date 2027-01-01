# ALL-INKL: Gutscheinverwaltung und Veröffentlichungen

Für die Technik. Aufteilung: Website und Gutscheinverwaltung auf ALL-INKL; Monitore, Bestellsystem, Monitorverwaltung und Tagesabschluss auf
Vercel. Die Gutschein-Testversion auf Vercel (`api/gutscheine/`, `tools/gutscheine/BETRIEB.md`) bleibt als Alternative erhalten.

## Gutscheinverwaltung: was wo liegt

Eigener KAS-Unteraccount mit eigener Subdomain. So kann dieser Zugang die übrigen Websites im Vertrag nicht erreichen.

    web                            Verknüpfung auf den freigegebenen Stand – einziger öffentlicher Ordner, Ziel der Subdomain
    intern/KENNUNG                 enthält „tjorven-gutscheine“; ohne diese Datei arbeitet kein Werkzeug in dem Ordner
    intern/konfiguration.php       Datenbankzugang, Passwort-Hashes, Schlüssel – nur hier, nie im Repository
    intern/sicherungen/            nächtliche Sicherungen, werden nie automatisch gelöscht
    intern/staende/<commit>/       hochgeladene Stände
    intern/protokoll.log           Fehler, ohne Gutscheindaten und Passwörter

Die Seiten sind dieselben Dateien wie in der Vercel-Version (`gutscheine/`). Nur der Server-Teil ist PHP (`allinkl/gutscheine/`).

## Erste Einrichtung

Im KAS (macht der Betreiber):

1. Im Hauptaccount unter „Accounts“ einen neuen Account für die **Subdomain** `gutscheine` unter `tjorven-bistro.de` anlegen: 3 Datenbanken,
   1 Cronjob, alles Übrige so klein wie möglich. Nie die ganze Domain verschieben, sonst zieht die Website mit um.
   Für die Subdomain PHP 8.4 wählen und SSL (Let's Encrypt) einschalten.
2. Drei leere Datenbanken anlegen: Test, Rückspielprobe, Echtbetrieb. Der jeweilige Zugang wird in Schritt 5 abgefragt und steht danach nur in `intern/konfiguration.php`.
3. Im Hauptaccount unter „Tools → SSH-Zugänge“ **beim neuen Account** SSH einschalten und den öffentlichen Schlüssel eintragen. Andere Zeilen nicht anfassen.

Auf dem Rechner und per SSH:

4. `~/.config/tjorven-allinkl/gutscheine.json` anlegen (Inhalt siehe Kopf von `gutscheine.mjs`, kein Passwort). Auf dem Webspace
   `intern/staende/` anlegen, dazu `intern/KENNUNG` und `intern/.htaccess` mit `Require all denied`.
5. `node tools/allinkl/gutscheine.mjs hochladen <commit>`, dann per SSH im Ordner des Standes:
   `php werkzeuge/voraussetzungen.php` (prüft den Server, ändert nichts Bleibendes) und `php werkzeuge/einrichten.php --umgebung test`.
   Mit Testdatenbank alles prüfen; erst danach mit einer neuen, leeren Datenbank `--umgebung echt`.
6. `php werkzeuge/passwort.php` – die Passwörter gibt der Betreiber selbst ein, verdeckt.
7. Subdomain im KAS auf `web` zeigen lassen, dann `node tools/allinkl/gutscheine.mjs freigeben <commit>`.
   Folgt der Server der Verknüpfung nicht, meldet das die Kontrolle sofort; dann erst klären, nichts buchen.
8. Cronjob im KAS: täglich nachts, Adresse `https://<subdomain>/api/gutscheine/sicherung/`, HTTP-Benutzer `sicherung`, Passwort =
   `sicherungsschluessel` aus der Konfiguration. Ausgabe per E-Mail, Filterwort `"ok":true` – dann kommt nur bei einem Ausfall Post.
9. Zugriff aus einem frischen Browser ohne jede Anmeldung prüfen. Adresse in `tools/gutscheine/anleitung.html` und im Dashboard anpassen.

Keine Probebuchung in der echten Datenbank: Sie ließe sich nicht löschen, nur stornieren.

## Veröffentlichen

    Code ändern → Commit und Push → Prüfungen auf GitHub → Freigabe durch den Betreiber → Veröffentlichen → Kontrolle

Die Prüfungen laufen bei jedem Push von selbst (`.github/workflows/pruefungen.yml`) und kennen keine Zugangsdaten. Veröffentlicht wird danach
mit einem Befehl von diesem Rechner. Beide Werkzeuge verweigern einen Commit, dessen Prüfungen nicht bestanden sind.

| Gutscheinverwaltung | |
|---|---|
| `gutscheine.mjs hochladen <commit>` | legt den Stand neben den laufenden; für Besucher ändert sich nichts |
| `gutscheine.mjs freigeben <commit>` | schaltet in einem Schritt um und vergleicht jede Datei; bei Abweichung sofort zurück |
| `gutscheine.mjs kontrolle` / `zurueck` / `stand` | prüfen / voriger Stand / was läuft |

| Website | |
|---|---|
| `website.mjs plan <commit>` | zeigt die Änderungen, überträgt nichts |
| `website.mjs kontrolle` | vergleicht die öffentliche Website mit dem Commit; nur lesend, ohne Zugangsdaten |
| `website.mjs veroeffentlichen <commit>` | sichert, überträgt, schaltet um, prüft; bei Abweichung sofort zurück |
| `website.mjs zurueck` | Dateien der letzten Veröffentlichung wieder auf den Stand davor |

Für die Website ein eigener FTP-Benutzer im KAS, der **nur** den Ordner der Website sieht, Übertragung nur mit TLS. Passwort in den Schlüsselbund, die
Eingabe ist verdeckt: `security add-generic-password -s tjorven-allinkl-website -a <ftp-benutzer> -w`

Was die Werkzeuge nie tun: etwas löschen; `inc/config.php`, `inc/abholmonitor-*.php`, `.htaccess` oder `abholmonitor/` der Website anfassen;
Zugangsdaten, Datenbank oder Sicherungen der Gutscheinverwaltung verändern. Hat jemand eine Datei auf dem Webspace von Hand geändert,
bricht die Veröffentlichung ab, bevor etwas übertragen ist. Im Projekt entfernte Dateien bleiben auf dem Webspace liegen und werden nur gemeldet.

Kosten: GitHub Actions ist für öffentliche Repositories kostenlos. Wird das Repository privat, gilt das monatliche Freikontingent (rund
2.000 Linux-Minuten); ein Lauf braucht etwa 4 davon. Ohne hinterlegte Zahlungsart wird danach gesperrt, nicht berechnet.

## Sicherung

- Jede Nacht eine Datei mit Prüfsumme. Vorher rechnet das Programm jeden Restwert nach und vergleicht mit der vorigen Sicherung: Fehlt eine
  Buchung oder wurde eine verändert, schlägt die Sicherung an und die gute Datei bleibt.
- Ausfall sichtbar: E-Mail des Cronjobs, nach 36 Stunden zusätzlich ein Hinweis auf der Startseite.
- Zweite Kopie außerhalb des Webspaces: `node tools/allinkl/gutscheine.mjs sicherungen` holt fehlende Dateien verschlüsselt über SSH auf diesen
  Rechner, prüft jede Prüfsumme und legt sie in `~/Tjorven-Gutscheine-Sicherungen` ab (nicht in OneDrive, Festplatte mit FileVault verschlüsselt).
  Per E-Mail wird nie eine Sicherung verschickt.
- ALL-INKL sichert Datenbank und Webspace zusätzlich, laut eigener Angabe freiwillig und ohne Zusage.

## Wiederherstellen

Immer in eine neue, leere Datenbank; vorhandene Buchungen werden nie verändert.

1. Neue Datenbank im KAS, zweite Konfigurationsdatei mit deren Zugang: `php werkzeuge/einrichten.php --umgebung echt --konfiguration <datei>`
2. `php werkzeuge/wiederherstellen.php <sicherung.json> --konfiguration <datei>` – bucht alles durch dieselben Prüfungen neu und vergleicht Prüfsumme
   und Kennzahlen. Stimmt etwas nicht, bleibt die Datenbank leer. Liest auch Sicherungen der Vercel-Version.
3. Datenbankzugang in `intern/konfiguration.php` auf die neue Datenbank stellen. Spätere Buchungen von Gutscheinen und Kassenbelegen nacherfassen.

## Unterschiede zur Vercel-Version

- PostgreSQL gibt es bei ALL-INKL nicht, deshalb MariaDB. Die Buchungsregeln stehen in der Datenbank (Prüfbedingungen, Eindeutigkeit,
  Fremdschlüssel) und im Programm, das je Gutschein eine Buchung nach der anderen zulässt.
- Ein zusätzlicher Datenbankbenutzer ohne Änderungsrechte ist dort nicht vorgesehen. Wer den Datenbankzugang hat, könnte also von Hand Werte
  ändern. Das Programm selbst hat keinen Befehl dafür; aufdecken würde es die nächste nächtliche Sicherung. Erlaubt der Server Trigger, verhindern
  sie es zusätzlich (`einrichten.php` erkennt das selbst).
- Ein neues Passwort gilt sofort, ohne neue Veröffentlichung.
- Programm-Updates ändern die Datenbank nicht. Muss sie einmal erweitert werden: erst sichern, dann nur ergänzen, nie umbenennen oder löschen.

## Prüfen

- Testversion: `node tools/gutscheine/pruefung.mjs <adresse>`; gegen den Echtbetrieb verweigert sich das Skript.
- Auf dem Testserver: `php tools/allinkl/pruefe-server.php …` (Datenbankschutz, Sicherung, Wiederherstellung, Webserver).
- ALL-INKL meldete am 21.10.2026 zwei kritische PHP-Lücken, inzwischen in allen Versionen geschlossen, und rät zur Suche nach unbekannten Dateien.
