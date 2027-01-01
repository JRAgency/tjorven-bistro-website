<?php
// Gutscheinverwaltung (ALL-INKL) – gemeinsamer Anfang für Webseite und Werkzeuge: Ordner, Konfiguration, Fehlerprotokoll.
//
//   <Konto>/web                       → der freigegebene Stand, einziger öffentlich erreichbarer Ordner
//   <Konto>/intern/konfiguration.php  → Zugangsdaten, nur auf dem Webspace, wird von keiner Veröffentlichung berührt
//   <Konto>/intern/sicherungen/       → nächtliche Datensicherungen, werden nie automatisch gelöscht
//   <Konto>/intern/staende/<commit>/  → dieser Ordner (web, server, werkzeuge)

declare(strict_types=1);
namespace Gutscheine;

ini_set('display_errors', '0');
ini_set('log_errors', '1');
ini_set('zend.exception_ignore_args', '1');
ini_set('mysqlnd.net_read_timeout', '12');   // antwortet die Datenbank nicht, lieber eine klare Meldung als endloses Warten

define('Gutscheine\INTERN', dirname(__DIR__, 3));
ini_set('error_log', INTERN . '/protokoll.log');

require __DIR__ . '/antwort.php';
require __DIR__ . '/regeln.php';
require __DIR__ . '/datenbank.php';
require __DIR__ . '/sitzung.php';
require __DIR__ . '/sicherung.php';

/** Inhalt von konfiguration.php, ergänzt um leere Vorgaben */
function konfiguration(?string $datei = null): array
{
    $datei ??= INTERN . '/konfiguration.php';
    return (is_file($datei) ? require $datei : []) + [
        'umgebung' => 'test', 'datenbank' => null, 'passwort' => [], 'sitzungsschluessel' => '', 'sicherungsschluessel' => '',
        'sicherungen' => INTERN . '/sicherungen', 'kopie_an' => '', 'kopie_von' => '',
    ];
}
