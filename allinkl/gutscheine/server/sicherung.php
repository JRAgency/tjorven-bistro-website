<?php
// Gutscheinverwaltung (ALL-INKL) – nächtliche Datensicherung.
//
// Jede Nacht ein vollständiger Abzug als Datei außerhalb der Webseite, lesbar ohne Datenbank. Er gilt erst als Sicherung, wenn
//   1. jeder Restwert aus dem Verlauf nachgerechnet stimmt,
//   2. jede Buchung der vorigen Sicherung unverändert enthalten ist (Buchungen dürfen nur dazukommen),
//   3. die Datei nach dem Ablegen zurückgelesen und gleich ist.
// Dateien werden nie gelöscht. Einmal je Woche geht eine Kopie per E-Mail außer Haus, wenn kopie_an gesetzt ist.

declare(strict_types=1);
namespace Gutscheine;

final class Sicherungsfehler extends \Exception {}

/** rechnet den Verlauf jedes Gutscheins nach → Nummern, bei denen etwas nicht stimmt */
function falscheVerlaeufe(array $gutscheine): array
{
    return array_values(array_map(fn($g) => $g['nummer'], array_filter($gutscheine, function (array $g): bool {
        $rest = $g['ausgangswertCent'];
        $offen = [];   // noch nicht stornierte Einlösungen: laufende Nummer → Betrag
        foreach ($g['buchungen'] as $i => $b) {
            if ($b['nr'] !== $i + 1 || $b['betragCent'] <= 0) return true;
            if ($b['art'] === 'einloesung') { $rest -= $b['betragCent']; $offen[$b['nr']] = $b['betragCent']; }
            elseif ($b['zuNr'] === null) { if ($offen || $b['betragCent'] !== $rest || $i !== count($g['buchungen']) - 1) return true; $rest = 0; }
            else { if (($offen[$b['zuNr']] ?? 0) !== $b['betragCent']) return true; $rest += $b['betragCent']; unset($offen[$b['zuNr']]); }
            if ($b['restwertCent'] !== $rest || $rest < 0) return true;
        }
        return false;
    })));
}

/** Gutscheine der vorigen Sicherung, die jetzt fehlen oder deren bisherige Buchungen anders lauten */
function veraenderteBuchungen(array $alt, array $neu): array
{
    $jetzt = array_column($neu, null, 'vorgang');
    return array_values(array_map(fn($g) => $g['nummer'], array_filter($alt, function (array $g) use ($jetzt): bool {
        $n = $jetzt[$g['vorgang']] ?? null;
        return !$n || ['buchungen' => array_slice($n['buchungen'], 0, count($g['buchungen']))] + $n !== ['buchungen' => $g['buchungen']] + $g;
    })));
}

/** Abzug lesen und Prüfsumme kontrollieren */
function leseSicherung(string $datei): array
{
    $a = json_decode((string) @file_get_contents($datei), true);
    if (!is_array($a) || ($a['system'] ?? '') !== 'tjorven-gutscheine' || ($a['format'] ?? 0) !== 2 || !is_array($a['gutscheine'] ?? null)) throw new Sicherungsfehler('Das ist keine Gutschein-Sicherung.');
    if (!hash_equals(hash('sha256', alsJson($a['gutscheine'])), (string) ($a['pruefsumme'] ?? ''))) throw new Sicherungsfehler('Die Prüfsumme stimmt nicht – die Datei ist beschädigt oder verändert.');
    return $a;
}

/** → Anzahl gesicherter Gutscheine; wirft Sicherungsfehler */
function sichere(Datenbank $db, array $konfig): int
{
    $ordner = $konfig['sicherungen'];
    if (!is_dir($ordner) && !mkdir($ordner, 0700, true)) throw new Sicherungsfehler('Ordner fehlt');
    $zusatz = $db->umgebung === 'test' ? '-TEST' : '';
    $a = $db->abzug();
    if (falscheVerlaeufe($a['gutscheine'])) throw new Sicherungsfehler('Restwerte stimmen nicht');

    $vorige = glob("$ordner/gutscheine-????-??-??$zusatz.json") ?: [];
    sort($vorige);
    if ($vorige && veraenderteBuchungen(leseSicherung(end($vorige))['gutscheine'], $a['gutscheine'])) throw new Sicherungsfehler('Gespeicherte Buchungen wurden verändert');

    $ziel = "$ordner/gutscheine-" . heuteInBerlin() . "$zusatz.json";
    $inhalt = alsJson($a);
    if (file_put_contents("$ziel.neu", $inhalt, LOCK_EX) !== strlen($inhalt)) throw new Sicherungsfehler('Datei nicht geschrieben');
    chmod("$ziel.neu", 0600);
    if (leseSicherung("$ziel.neu")['pruefsumme'] !== $a['pruefsumme'] || file_get_contents("$ziel.neu") !== $inhalt) throw new Sicherungsfehler('Datei nicht lesbar');
    if (!rename("$ziel.neu", $ziel)) throw new Sicherungsfehler('Datei nicht abgelegt');
    $db->merkeSicherung(basename($ziel), $a);
    schickeKopie($ziel, $inhalt, $konfig);
    return count($a['gutscheine']);
}

/** einmal je Kalenderwoche eine Kopie per E-Mail; scheitert sie, bleibt die Sicherung selbst gültig */
function schickeKopie(string $datei, string $inhalt, array $konfig): void
{
    if ($konfig['kopie_an'] === '') return;
    $merker = dirname($datei) . '/letzte-kopie.txt';
    $woche = (new \DateTimeImmutable('now', new \DateTimeZone('Europe/Berlin')))->format('o-\WW');
    if (@file_get_contents($merker) === $woche) return;
    $grenze = 'kopie-' . bin2hex(random_bytes(12));
    $text = "Wöchentliche Kopie der Gutschein-Datensicherung. Bitte aufbewahren, es ist nichts zu tun.\r\n";
    $ok = mail($konfig['kopie_an'], '=?UTF-8?B?' . base64_encode('Tjorven Bistro: Gutschein-Datensicherung ' . $woche) . '?=',
        "--$grenze\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\n" . chunk_split(base64_encode($text))
        . "--$grenze\r\nContent-Type: application/json\r\nContent-Transfer-Encoding: base64\r\nContent-Disposition: attachment; filename=\"" . basename($datei) . "\"\r\n\r\n"
        . chunk_split(base64_encode($inhalt)) . "--$grenze--\r\n",
        "From: {$konfig['kopie_von']}\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=\"$grenze\"");
    if ($ok) file_put_contents($merker, $woche); else error_log('[gutscheine] Kopie der Sicherung nicht verschickt');
}
