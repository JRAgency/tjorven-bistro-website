<?php
// Gutscheinverwaltung (ALL-INKL) – Prüfung aller Eingaben auf dem Server. Gegenstück zu api/_lib/gutscheine/regeln.js.
// Beträge kommen immer als ganze Cent an. Die Datenbank prüft dieselben Regeln noch einmal (schema.sql).

declare(strict_types=1);
namespace Gutscheine;

const MAX_CENT = 500000;              // 5.000,00 € – Schutz vor Tippfehlern, gleiche Grenze wie in der Datenbank
const FRUEHESTES_DATUM = '2015-01-01';
const FLATPAY = '/^[0-9]{7}$/D';
// Bewusst weit gefasst, das Format von VR Smartguide steht nicht fest. Nur ASCII, damit Groß-/Kleinschreibung hier und in der
// Datenbank gleich verglichen wird; am Anfang kein Sonderzeichen. Gleiche Regel: gutschein_nummer_form in schema.sql.
const VR = '~^[A-Za-z0-9][A-Za-z0-9 ._/:#+*()&,-]{0,39}$~D';
const UUID = '/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/D';
const LEERRAUM = '[\s\x{00A0}\x{1680}\x{2000}-\x{200A}\x{2028}\x{2029}\x{202F}\x{205F}\x{3000}\x{FEFF}]';

/** Eingabefehler: wird als 400 mit feld + Meldung beantwortet, gespeichert wird nichts */
final class Eingabefehler extends \Exception
{
    public function __construct(public string $feld, string $meldung) { parent::__construct($meldung); }
}

function heuteInBerlin(string $jetzt = 'now'): string
{
    return (new \DateTimeImmutable($jetzt, new \DateTimeZone('UTC')))->setTimezone(new \DateTimeZone('Europe/Berlin'))->format('Y-m-d');
}

function einzeilig(string $text): string
{
    return trim(preg_replace('/' . LEERRAUM . '+/u', ' ', $text));
}

/** Nummer als Text: äußere Leerzeichen weg, innere zusammengefasst, typografische Striche aus Kopien → „-“. Führende Nullen bleiben. */
function saubereNummer(mixed $wert): string
{
    if (!is_string($wert)) return '';
    return einzeilig(preg_replace(['/\p{Cf}/u', '/[\x{2010}-\x{2015}\x{2212}]/u'], ['', '-'], $wert));
}

/** Vergleichsform wie nummer_norm in der Datenbank */
function norm(string $nummer): string
{
    return strtoupper(str_replace(' ', '', $nummer));
}

/** ganze Zahl über 0 oder null; Zeichenketten zählen nicht als Zahl */
function ganzzahl(mixed $wert): ?int
{
    if (is_float($wert) && floor($wert) === $wert && abs($wert) < 2 ** 53) $wert = (int) $wert;
    return is_int($wert) && $wert > 0 && $wert < 2 ** 53 ? $wert : null;
}

function datum(mixed $wert, string $feld): string
{
    $gueltig = is_string($wert) && preg_match('/^(\d{4})-(\d{2})-(\d{2})$/D', $wert, $t) && checkdate((int) $t[2], (int) $t[3], (int) $t[1]);
    if (!$gueltig || $wert < FRUEHESTES_DATUM) throw new Eingabefehler($feld, 'Bitte gib ein gültiges Datum ein.');
    if ($wert > heuteInBerlin()) throw new Eingabefehler($feld, 'Das Datum liegt in der Zukunft.');
    return $wert;
}

function cent(mixed $wert, string $feld): int
{
    return ganzzahl($wert) ?? throw new Eingabefehler($feld, 'Bitte gib einen gültigen Betrag über 0,00 € ein.');
}

function vorgang(mixed $wert): string
{
    if (!is_string($wert) || !preg_match(UUID, $wert)) throw new Eingabefehler('vorgang', 'Die Anfrage ist ungültig. Bitte lade die Seite neu.');
    return $wert;
}

function gutscheinnummer(mixed $wert): string
{
    $nummer = saubereNummer($wert);
    if ($nummer === '') throw new Eingabefehler('nummer', 'Bitte gib die Gutscheinnummer ein.');
    if (!preg_match(VR, $nummer)) throw new Eingabefehler('nummer', 'Diese Gutscheinnummer ist ungültig.');
    return $nummer;
}

function pruefeVerkauf(array $d): array
{
    $herkunft = $d['herkunft'] ?? null;
    if (!in_array($herkunft, ['flatpay', 'vr-smartguide'], true)) throw new Eingabefehler('herkunft', 'Bitte wähle, woher die Rechnungsnummer stammt.');
    $ausgabedatum = datum($d['ausgabedatum'] ?? null, 'ausgabedatum');
    $wert = cent($d['ausgangswertCent'] ?? null, 'ausgangswert');
    if ($wert > MAX_CENT) throw new Eingabefehler('ausgangswert', 'Ein Gutschein kann höchstens 5.000,00 € wert sein.');
    $nummer = saubereNummer($d['nummer'] ?? null);
    if ($nummer === '') throw new Eingabefehler('nummer', 'Bitte gib die Rechnungsnummer ein.');
    if ($herkunft === 'flatpay' && !preg_match(FLATPAY, $nummer)) throw new Eingabefehler('nummer', 'Die Flatpay-Rechnungsnummer hat genau sieben Ziffern – führende Nullen bitte mit eingeben.');
    if ($herkunft !== 'flatpay' && !preg_match(VR, $nummer)) {
        throw new Eingabefehler('nummer', mb_strlen($nummer, 'UTF-8') > 40 ? 'Die Rechnungsnummer ist zu lang (höchstens 40 Zeichen).'
            : 'Bitte nur Buchstaben ohne Umlaute, Ziffern, Leerzeichen und . - / _ : # + * & , ( ) verwenden. Das erste Zeichen muss ein Buchstabe oder eine Ziffer sein.');
    }
    return ['vorgang' => vorgang($d['vorgang'] ?? null), 'herkunft' => $herkunft, 'ausgabedatum' => $ausgabedatum, 'ausgangswertCent' => $wert, 'nummer' => $nummer];
}

function pruefeEinloesung(array $d): array
{
    $nummer = gutscheinnummer($d['nummer'] ?? null);
    $einloesedatum = datum($d['einloesedatum'] ?? null, 'einloesedatum');
    $betrag = cent($d['betragCent'] ?? null, 'betrag');
    $beleg = saubereNummer($d['rechnungsnummer'] ?? null);
    if (!preg_match(FLATPAY, $beleg)) throw new Eingabefehler('rechnungsnummer', 'Die Rechnungsnummer vom Flatpay-Kassenbeleg hat genau sieben Ziffern – führende Nullen bitte mit eingeben.');
    if (norm($nummer) === $beleg) throw new Eingabefehler('rechnungsnummer', 'Das ist die Gutscheinnummer. Bitte gib die Rechnungsnummer vom heutigen Kassenbeleg ein.');
    return ['vorgang' => vorgang($d['vorgang'] ?? null), 'nummer' => $nummer, 'einloesedatum' => $einloesedatum, 'betragCent' => $betrag, 'rechnungsnummer' => $beleg];
}

/** Storno eines Verkaufs (einloesung leer) oder einer Einlösung; ersatz = richtige Buchung, die an ihre Stelle tritt */
function pruefeStorno(array $d): array
{
    $grund = is_string($d['grund'] ?? null) ? einzeilig($d['grund']) : '';
    if (mb_strlen($grund, 'UTF-8') < 5 || !preg_match('/\p{L}{2}/u', $grund)) throw new Eingabefehler('grund', 'Bitte gib eine Begründung ein (mindestens 5 Zeichen).');
    if (mb_strlen($grund, 'UTF-8') > 300) throw new Eingabefehler('grund', 'Die Begründung ist zu lang (höchstens 300 Zeichen).');
    $kennung = fn(mixed $w): int => ganzzahl($w) ?? throw new Eingabefehler('gutschein', 'Diese Buchung gibt es nicht.');
    $gutschein = $kennung($d['gutschein'] ?? null);
    $einloesung = isset($d['einloesung']) ? $kennung($d['einloesung']) : null;
    $ersatz = null;
    if (isset($d['ersatz'])) {
        if (!is_array($d['ersatz'])) throw new Eingabefehler('ersatz', 'Die Anfrage ist ungültig.');
        // nummer: Bei einer Einlösung prüft der Server gegen die echte Gutscheinnummer (datenbank.php), hier nur die Form
        $roh = ['vorgang' => $d['vorgang'] ?? null] + $d['ersatz'];
        $ersatz = $einloesung ? pruefeEinloesung($roh) : pruefeVerkauf($roh);
        unset($ersatz['vorgang']);
    }
    return ['vorgang' => vorgang($d['vorgang'] ?? null), 'gutschein' => $gutschein, 'einloesung' => $einloesung, 'grund' => $grund, 'ersatz' => $ersatz];
}
