<?php
// Gutscheinverwaltung (ALL-INKL) – HTTP-Hilfen. Gegenstück zu api/_lib/tagesabschluss/antwort.js.

declare(strict_types=1);
namespace Gutscheine;

const SICHERHEIT = [
    'Cache-Control' => 'no-store, max-age=0',
    'X-Content-Type-Options' => 'nosniff',
    'Referrer-Policy' => 'no-referrer',
    'X-Frame-Options' => 'DENY',
    'X-Robots-Tag' => 'noindex, nofollow',
];

/** gleiche Schreibweise wie JSON.stringify – davon hängt die Prüfsumme der Datensicherung ab */
function alsJson(mixed $daten): string
{
    return json_encode($daten, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES | JSON_UNESCAPED_LINE_TERMINATORS | JSON_THROW_ON_ERROR);
}

final class Antwort
{
    /** @param string[] $kekse fertige Set-Cookie-Werte */
    public function __construct(public int $status, public string $inhalt, public string $typ, public array $kopf = [], public array $kekse = []) {}

    public function sende(): void
    {
        http_response_code($this->status);
        header_remove('X-Powered-By');
        foreach (['Content-Type' => $this->typ] + $this->kopf + SICHERHEIT as $name => $wert) header("$name: $wert");
        header('X-Stand: ' . basename(dirname(__DIR__)));   // daran erkennt die Kontrolle, welcher Stand wirklich antwortet
        foreach ($this->kekse as $keks) header("Set-Cookie: $keks", false);
        echo $this->inhalt;
    }
}

/** fertige Antwort, die die Bearbeitung sofort beendet */
final class Abbruch extends \Exception
{
    public function __construct(public Antwort $antwort) { parent::__construct(); }
}

function json(array $daten, int $status = 200, array $kopf = [], array $kekse = []): Antwort
{
    return new Antwort($status, alsJson($daten), 'application/json; charset=utf-8', $kopf, $kekse);
}

/** Fehlerantwort mit verständlicher deutscher Meldung (nie technische Details) */
function fehler(int $status, string $meldung, array $extra = []): Antwort
{
    return json(['fehler' => $meldung] + $extra, $status);
}

/** Kopfzeile der Anfrage; Apache reicht „Authorization“ nur über die .htaccess weiter */
function kopf(string $name): string
{
    $n = 'HTTP_' . strtoupper(strtr($name, '-', '_'));
    return (string) ($_SERVER[$n] ?? $_SERVER["REDIRECT_$n"] ?? '');
}

/** nur diese Methode zulassen */
function nurMethode(string $erlaubt): void
{
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== $erlaubt) throw new Abbruch(json(['fehler' => 'Diese Anfrage ist nicht erlaubt.'], 405, ['Allow' => $erlaubt]));
}

/**
 * Schutz gegen Anfragen von fremden Seiten (CSRF): eigener Kopf „X-Tagesabschluss: 1“ (setzt nur unsere Seite) und –
 * falls vorhanden – Origin gleich dem eigenen Host. Zusätzlich SameSite=Strict am Cookie.
 */
function nurEigeneSeite(): void
{
    $herkunft = kopf('Origin');
    $eigener = strtolower((string) ($_SERVER['HTTP_HOST'] ?? ''));
    $host = strtolower(preg_replace('~^https?://~i', '', $herkunft));
    if (kopf('X-Tagesabschluss') !== '1' || ($herkunft !== '' && $host !== $eigener)) {
        throw new Abbruch(fehler(403, 'Diese Anfrage ist nicht erlaubt.', ['code' => 'herkunft']));
    }
}

/** JSON-Objekt aus dem Inhalt lesen, höchstens $maxBytes */
function leseJson(int $maxBytes): array
{
    $roh = (string) file_get_contents('php://input', false, null, 0, $maxBytes + 1);
    if (strlen($roh) > $maxBytes) throw new Abbruch(fehler(413, 'Die Datei ist zu groß.'));
    $daten = json_decode($roh, true, 16);
    if (!is_array($daten) || !str_starts_with(ltrim($roh), '{')) throw new Abbruch(fehler(400, 'Die Anfrage ist ungültig.'));
    return $daten;
}
