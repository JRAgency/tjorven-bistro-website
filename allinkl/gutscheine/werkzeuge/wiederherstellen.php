<?php
// Gutscheinverwaltung (ALL-INKL) – Datensicherung in eine frisch eingerichtete, LEERE Datenbank zurückspielen.
//
//   php werkzeuge/wiederherstellen.php <sicherung.json> [--konfiguration <datei>]
//
// Jeder Gutschein wird mit allen Einlösungen und Stornos in der ursprünglichen Reihenfolge neu gebucht – durch dieselben
// Prüfungen wie im Betrieb. Alles läuft in einem Vorgang: Stimmt am Ende Prüfsumme oder Kennzahl nicht, bleibt die Datenbank leer.
// Eine Datenbank, in der schon Gutscheine stehen, wird nie verändert. Nimmt auch Sicherungen der Vercel-Version.

declare(strict_types=1);
namespace Gutscheine;

require __DIR__ . '/gemeinsam.php';

starte(function (): void {
    $datei = $_SERVER['argv'][1] ?? throw new \RuntimeException('Aufruf: php werkzeuge/wiederherstellen.php <sicherung.json>');
    $a = leseSicherung($datei);
    $k = konfiguration(konfigDatei());
    if ($k['umgebung'] !== $a['umgebung']) throw new \RuntimeException("Die Sicherung stammt aus „{$a['umgebung']}“, die Datenbank ist „{$k['umgebung']}“.");
    $db = new Datenbank($k['datenbank'] ?? throw new \RuntimeException('Die Datenbank ist nicht eingetragen.'), $k['umgebung']);
    $pruefe = fn(bool $ok, string $text) => $ok ?: throw new \RuntimeException($text);
    set_time_limit(0);
    $db->pdo()->exec('SET SESSION max_statement_time = 0');

    $anzahl = $db->inVorgang(function () use ($db, $a, $pruefe): array {
        $pruefe(!$db->pdo()->query('SELECT 1 FROM gutschein LIMIT 1 FOR UPDATE')->fetch(), 'Die Datenbank enthält bereits Gutscheine – nichts geändert.');
        $anzahl = ['einloesung' => 0, 'storno' => 0];
        $neueId = [];   // Vorgangskennung → neue id
        foreach ($a['gutscheine'] as $g) {
            $pruefe($g['ersetzt'] === null || isset($neueId[$g['ersetzt']]), "Der Vorgänger von Gutschein {$g['nummer']} fehlt.");
            [$id, $fassung] = $db->schreibeVerkauf($g, $g['erfasstRolle'], $neueId[$g['ersetzt'] ?? ''] ?? null, $g['erfasstAm']);
            $pruefe($fassung === $g['fassung'], "Die Reihenfolge bei Gutschein {$g['nummer']} passt nicht.");
            $neueId[$g['vorgang']] = $id;
            $jeNr = [];     // laufende Nummer → neue id der Einlösung
            foreach ($g['buchungen'] as $b) {
                $bezug = $b['art'] === 'storno' ? $b['zuNr'] : $b['ersetztNr'];
                $pruefe($bezug === null || isset($jeNr[$bezug]), "Ein Bezug bei Gutschein {$g['nummer']} fehlt.");
                if ($b['art'] === 'storno') {
                    [$nr, $betrag, $rest] = $db->schreibeStorno($id, $jeNr[$bezug ?? 0] ?? null, $b['grund'], $b['vorgang'], $b['erfasstRolle'], $b['erfasstAm']);
                    $pruefe($betrag === $b['betragCent'], "Der Verlauf von Gutschein {$g['nummer']} passt nicht.");
                } else {
                    [$jeNr[$b['nr']], $nr, $rest] = $db->schreibeEinloesung($id, $b, $b['erfasstRolle'], $jeNr[$bezug ?? 0] ?? null, $b['erfasstAm']);
                }
                $pruefe($nr === $b['nr'] && $rest === $b['restwertCent'], "Der Verlauf von Gutschein {$g['nummer']} passt nicht.");
                $anzahl[$b['art']]++;
            }
        }
        $neu = $db->abzug();   // liest den eben gebuchten Bestand, noch vor dem Abschluss
        $pruefe($neu['kennzahlen'] === $a['kennzahlen'], 'Die Kennzahlen passen nicht zur Sicherung.');
        $pruefe($neu['pruefsumme'] === $a['pruefsumme'], 'Der neue Bestand stimmt nicht mit der Sicherung überein.');
        return $anzahl;
    });
    echo 'Wiederhergestellt: ', count($a['gutscheine']), " Gutscheine, {$anzahl['einloesung']} Einlösungen, {$anzahl['storno']} Stornos. Prüfsumme und Kennzahlen stimmen.\n";
});
