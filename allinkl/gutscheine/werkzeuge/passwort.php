<?php
// Gutscheinverwaltung (ALL-INKL) – Passwörter für Mitarbeiter und Verwaltung festlegen.
//
//   php werkzeuge/passwort.php
//
// Die Eingabe ist verdeckt. Gespeichert wird nur ein Hash, das Passwort selbst nirgends. Es gilt sofort; alle sind danach abgemeldet.

declare(strict_types=1);
namespace Gutscheine;

require __DIR__ . '/gemeinsam.php';
const MINDESTLAENGE = 10;

starte(function (): void {
    $k = gespeicherteKonfiguration();
    if (empty($k['datenbank'])) throw new \RuntimeException('Bitte zuerst werkzeuge/einrichten.php ausführen.');
    echo $k['umgebung'] === 'echt' ? "Passwörter für den ECHTEN Betrieb\n" : "Passwörter für die Testversion\n";
    $neu = function (string $wofuer, ?string $anderes = null): string {
        while (true) {
            $eins = frage("Neues Passwort für $wofuer (mindestens " . MINDESTLAENGE . ' Zeichen, Eingabe bleibt unsichtbar): ', true);
            $problem = mb_strlen($eins, 'UTF-8') < MINDESTLAENGE ? 'Zu kurz – bitte mindestens ' . MINDESTLAENGE . ' Zeichen.'
                : ($eins === $anderes ? 'Das ist das Passwort für Mitarbeiter. Die Verwaltung braucht ein eigenes.'
                    : (frage('Passwort wiederholen: ', true) !== $eins ? 'Die beiden Eingaben sind verschieden.' : ''));
            if ($problem === '') return $eins;
            fwrite(STDERR, "$problem\n");
        }
    };
    $m = $neu('Mitarbeiter');
    $v = $neu('die Verwaltung', $m);
    $k['passwort'] = ['mitarbeiter' => passwortHash($m), 'verwaltung' => passwortHash($v)];
    schreibeKonfiguration($k);
    echo "Fertig. Die neuen Passwörter gelten sofort.\n";
});
