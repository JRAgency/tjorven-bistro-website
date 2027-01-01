<?php
// Gutscheinverwaltung (ALL-INKL) – Zugangsdaten eintragen und die leere Datenbank einrichten.
//
//   php werkzeuge/einrichten.php --umgebung test|echt [--konfiguration <datei>]
//
// Fragt Name und Passwort der Datenbank ab (Eingabe verdeckt), falls sie noch nicht eingetragen sind, erzeugt die Schlüssel für
// Sitzungen und Sicherung und legt die Tabellen an. Sind schon Tabellen da, bricht das Werkzeug ab – Gutscheine werden nie angefasst.

declare(strict_types=1);
namespace Gutscheine;

require __DIR__ . '/gemeinsam.php';

starte(function (): void {
    $umgebung = option('umgebung');
    if (!in_array($umgebung, ['test', 'echt'], true)) throw new \RuntimeException('Aufruf: php werkzeuge/einrichten.php --umgebung test|echt');
    $k = gespeicherteKonfiguration();
    if (isset($k['umgebung']) && $k['umgebung'] !== $umgebung) throw new \RuntimeException("Die Konfiguration gehört zu „{$k['umgebung']}“ – nichts geändert.");
    $k['umgebung'] = $umgebung;
    if (empty($k['datenbank'])) {
        $name = frage('Name der neuen, leeren Datenbank (im KAS, zum Beispiel d0123456): ');
        $k['datenbank'] = ['server' => 'localhost', 'name' => $name, 'benutzer' => $name, 'passwort' => frage('Passwort der Datenbank: ', true)];
    }
    $k += ['passwort' => []];
    foreach (['sitzungsschluessel' => 30, 'sicherungsschluessel' => 24] as $s => $bytes) if (empty($k[$s])) $k[$s] = base64url(random_bytes($bytes + 10));
    $p = (new Datenbank($k['datenbank'], $umgebung))->pdo(false);
    if ($p->query('SHOW TABLES')->fetch()) throw new \RuntimeException('In dieser Datenbank gibt es schon Tabellen – nichts geändert.');

    spieleEin($p, dirname(__DIR__) . '/schema.sql');
    try { spieleEin($p, dirname(__DIR__) . '/unveraenderlich.sql'); $fest = true; } catch (\PDOException) { $fest = false; }
    $p->prepare("INSERT INTO meta (schluessel, wert) VALUES ('umgebung', ?)")->execute([$umgebung]);   // erst jetzt nimmt das Programm die Datenbank an
    schreibeKonfiguration($k);
    echo "Eingerichtet ($umgebung).\n", $fest ? "Ändern und Löschen von Buchungen ist zusätzlich in der Datenbank gesperrt.\n"
        : "Der Server erlaubt keine Trigger. Geschützt sind Buchungen durch das Programm und die nächtliche Nachprüfung.\n";
    if (empty($k['passwort'])) echo "Als Nächstes: php werkzeuge/passwort.php\n";
});
