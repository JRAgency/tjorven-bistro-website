<?php
// Gemeinsames der Werkzeuge: nur auf der Kommandozeile, Optionen, verdeckte Eingabe, Konfiguration schreiben.

declare(strict_types=1);
namespace Gutscheine;

if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
require dirname(__DIR__) . '/server/start.php';
ini_set('error_log', '');   // Meldungen hier direkt anzeigen

function option(string $name): ?string
{
    $i = array_search("--$name", $_SERVER['argv'], true);
    return $i === false ? null : ($_SERVER['argv'][$i + 1] ?? '');
}

function konfigDatei(): string { return option('konfiguration') ?? INTERN . '/konfiguration.php'; }

/** Frage im Terminal; verdeckt = Eingabe bleibt unsichtbar */
function frage(string $text, bool $verdeckt = false): string
{
    if (!stream_isatty(STDIN)) throw new \RuntimeException('Bitte direkt in einem Terminal starten.');
    fwrite(STDERR, $text);
    if ($verdeckt) shell_exec('stty -echo < /dev/tty');
    try { $wert = rtrim((string) fgets(STDIN), "\r\n"); } finally { if ($verdeckt) { shell_exec('stty echo < /dev/tty'); fwrite(STDERR, "\n"); } }
    return $wert;
}

/** ganz oder gar nicht, nur für das eigene Konto lesbar */
function schreibeKonfiguration(array $konfig): void
{
    $datei = konfigDatei();
    $inhalt = "<?php\n// Zugangsdaten der Gutscheinverwaltung. Nur auf dem Webspace – nie ins Repository, nie weitergeben.\n// Geschrieben von werkzeuge/einrichten.php und werkzeuge/passwort.php.\nreturn " . var_export($konfig, true) . ";\n";
    $alt = umask(0077);
    try {
        if (file_put_contents("$datei.neu", $inhalt) !== strlen($inhalt) || !rename("$datei.neu", $datei)) throw new \RuntimeException('Die Konfiguration ließ sich nicht schreiben.');
    } finally { umask($alt); }
}

/** nur das, was in der Datei steht – ohne ergänzte Vorgaben */
function gespeicherteKonfiguration(): array { return is_file(konfigDatei()) ? require konfigDatei() : []; }

/** Anweisungen einer .sql-Datei einzeln ausführen; jede endet mit „;“ am Zeilenende */
function spieleEin(\PDO $p, string $datei): void
{
    $sql = preg_replace('/--.*$/m', '', (string) file_get_contents($datei));
    foreach (array_filter(array_map('trim', preg_split('/;\s*$/m', $sql))) as $anweisung) $p->exec($anweisung);
}

function starte(callable $f): void
{
    try { $f(); } catch (\Throwable $e) { fwrite(STDERR, $e->getMessage() . "\n"); exit(1); }
}
