<?php
// Gutscheinverwaltung (ALL-INKL) – einen hochgeladenen Stand freigeben oder zum vorigen zurückkehren. Läuft auf dem Webspace,
// aufgerufen von tools/allinkl/gutscheine.mjs. Umgeschaltet wird nur die Verknüpfung „web“, in einem Schritt. Gelöscht wird nichts.
//
//   php werkzeuge/freigabe.php              diesen Stand (den Ordner, in dem die Datei liegt) freigeben
//   php werkzeuge/freigabe.php --zurueck    zum vorigen freigegebenen Stand
//   php werkzeuge/freigabe.php --verwerfen  ebenso; der jetzige Stand war fehlerhaft und gilt künftig nicht mehr als „voriger“
//   php werkzeuge/freigabe.php --stand      nur anzeigen

declare(strict_types=1);
namespace Gutscheine;

require __DIR__ . '/gemeinsam.php';

starte(function (): void {
    $konto = dirname(INTERN);
    $web = "$konto/web";
    $protokoll = INTERN . '/freigaben.log';
    $jetzt = is_link($web) && preg_match('~^intern/staende/([0-9a-z]+)/web$~', (string) readlink($web), $t) ? $t[1] : null;
    $frueher = [];   // freigegebene Stände, der letzte zuletzt; verworfene zählen nicht
    foreach (is_file($protokoll) ? file($protokoll, FILE_IGNORE_NEW_LINES) : [] as $zeile) {
        [, $c, $verworfen] = explode(' ', $zeile) + [null, '', null];
        unset($frueher[$c]);
        if (!$verworfen) $frueher[$c] = true;
    }
    unset($frueher[(string) $jetzt]);
    $vorher = array_key_last($frueher);
    $argument = $_SERVER['argv'][1] ?? '';
    if ($argument === '--stand') { echo alsJson(['jetzt' => $jetzt, 'vorher' => $vorher]), "\n"; return; }

    $neu = in_array($argument, ['--zurueck', '--verwerfen'], true) ? ($vorher ?? throw new \RuntimeException('Es gibt keinen früheren Stand.')) : basename(dirname(__DIR__));
    $ordner = INTERN . "/staende/$neu";
    $dateien = json_decode((string) @file_get_contents("$ordner/dateien.json"), true) ?: throw new \RuntimeException('Die Dateiliste fehlt.');
    foreach ($dateien as $pfad => $summe) if (!is_file("$ordner/$pfad") || hash_file('sha256', "$ordner/$pfad") !== $summe) throw new \RuntimeException("$pfad ist nicht vollständig angekommen.");
    $k = konfiguration();
    if (!$k['datenbank'] || !$k['passwort']) throw new \RuntimeException('Zuerst einrichten.php und passwort.php ausführen.');
    (new Datenbank($k['datenbank'], $k['umgebung']))->pdo();   // erreichbar und richtige Umgebung?

    if (!is_link($web) && file_exists($web) && !@rmdir($web)) throw new \RuntimeException('„web“ ist ein Ordner mit Inhalt – bitte zuerst ansehen, hier wird nichts überschrieben.');
    @unlink("$web.neu");
    if (!symlink("intern/staende/$neu/web", "$web.neu") || !rename("$web.neu", $web)) throw new \RuntimeException('Umschalten nicht möglich – der bisherige Stand bleibt.');
    if ($argument === '--verwerfen') file_put_contents($protokoll, gmdate('Y-m-d\TH:i:s\Z') . " $jetzt verworfen\n", FILE_APPEND | LOCK_EX);
    file_put_contents($protokoll, gmdate('Y-m-d\TH:i:s\Z') . " $neu\n", FILE_APPEND | LOCK_EX);
    echo alsJson(['jetzt' => $neu, 'vorher' => $jetzt]), "\n";
});
