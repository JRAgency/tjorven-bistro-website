# Abnahme der Gutscheinverwaltung auf ALL-INKL

Jeder Punkt aus Antons Dokument. „Lokal“ = bestanden auf einer Nachbildung von ALL-INKL (Apache, PHP, MariaDB 10.6.28) am 01.01.2027.
Die Spalte „ALL-INKL“ wird auf dem echten Webspace ausgefüllt, zuerst mit der Testdatenbank.
Nachweis: **A** `tools/gutscheine/pruefung.mjs`, **S** `tools/allinkl/pruefe-server.php`, **B** Bedienung im Browser (Chrome und Safari-Technik).

| Punkt | Nachweis | Lokal | ALL-INKL |
|---|---|---|---|
| **Einstieg:** vier Bereiche – verkaufen, einlösen, nachschlagen, Verwaltung | B | ✓ | |
| **Verkauf:** Ausgabedatum, vorbelegt mit heute in deutscher Schreibweise | B | ✓ | |
| Ausgangswert in Euro, auf den Cent genau | A B | ✓ | |
| Rechnungsnummer Flatpay oder VR Smartguide = Gutscheinnummer, eindeutig, führende Nullen bleiben | A S B | ✓ | |
| ungültige, negative, leere Beträge verhindert | A S B | ✓ | |
| keine Mehrfachspeicherung (Doppeltipp, Wiederholung, Neuladen) | A B | ✓ | |
| Bestätigung mit Nummer und Wert, nie ein vorgetäuschter Erfolg | A B | ✓ | |
| **Einlösung:** Nummer, Datum (heute), Betrag, siebenstellige Flatpay-Nummer | A S B | ✓ | |
| Restwert vor dem Speichern sichtbar | B | ✓ | |
| Teil- und Volleinlösung, mehrfach | A B | ✓ | |
| „Restwert: xx,xx €“ | B | ✓ | |
| „Gutschein vollständig eingelöst: einbehalten und ablegen!“ | B | ✓ | |
| „Ungültiger Betrag!“ bei mehr als dem Restwert; Null und negativ verhindert | A S B | ✓ | |
| unbekannte und vollständig eingelöste Gutscheine erkannt | A B | ✓ | |
| jede Einlösung einzeln dokumentiert | A S | ✓ | |
| gleichzeitige Einlösung an zwei Geräten: nie mehr als der Restwert | A B | ✓ | |
| klare Meldung bei Störung (offline, Antwort verloren, Datenbank hängt oder fehlt) | B | ✓ | |
| **Nachschlagen:** Nummer, Ausgangswert, Datum, Rechnungsnummer, eingelöst, Restwert, Status, Verlauf; nur lesend | A B | ✓ | |
| **Verwaltung:** eigenes Passwort, auf dem Server geprüft | A B | ✓ | |
| schreibgeschützte Tabelle mit allen sieben Angaben und aufklappbarem Verlauf | B | ✓ | |
| Suche, Sortierung, Filter | B | ✓ | |
| sechs Kennzahlen, gegen eine unabhängige Mitrechnung geprüft | A S B | ✓ | |
| Storno und Korrektur als Gegenbuchung, mit Begründung, nur Verwaltung | A S B | ✓ | |
| **Daten:** zentral, auf allen Geräten gleich, nach Neuladen und Anmeldung vorhanden | A B | ✓ | |
| ohne Passwort keine Daten und keine Buchung, auf keiner Seite und an keiner Schnittstelle | A S B | ✓ | |
| nächtliche Sicherung, Ausfall sichtbar, Wiederherstellung in leere Datenbank | S | ✓ | |
| **Gestaltung:** Logo, Schrift, Farben, große Knöpfe; Handy, Tablet, Desktop | B | ✓ | |
| **Rechenbeispiel:** 50,00 − 15,50 = 34,50 − 10,00 = 24,50; 30,00 verhindert; − 24,50 = vollständig; danach gesperrt | A B | ✓ | |
| Monitore, Bestellsystem, Tagesabschluss und Website unverändert | Vergleich | ✓ | |

Zusätzlich auf ALL-INKL: Adresse in einem frischen, nirgends angemeldeten Browser (Handy über mobile Daten), Cronjob der ersten Nacht mit Datei und
ohne Fehlermeldung, Sicherung in eine zweite leere Datenbank zurückgespielt, Veröffentlichung und Rückweg je einmal mit der Testversion.
