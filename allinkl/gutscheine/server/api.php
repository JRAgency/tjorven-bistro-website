<?php
// /api/gutscheine/<aktion>/ auf ALL-INKL – alle Anfragen der Gutscheinverwaltung. Gleiche Adressen, Eingaben und Antworten wie
// api/gutscheine/[aktion].js auf Vercel; die Seiten unter /gutscheine/ sind in beiden Versionen dieselben Dateien.
//
//   GET  sitzung          angemeldet? (ohne Daten)                             offen
//   POST anmelden         { rolle, passwort }                                  offen, mit Sperre gegen Durchprobieren
//   POST abmelden         { nur?: 'verwaltung' }                               offen
//   POST verkaufen, einloesen, nachschlagen, vorgang                           mitarbeiter
//   GET  sicherungsstand                                                       mitarbeiter
//   POST stornieren, GET uebersicht, GET datensicherung                        verwaltung
//   GET  sicherung        automatische Sicherung (KAS-Cronjob, HTTP-Benutzer „sicherung“ mit eigenem Schlüssel)
//
// Es gibt absichtlich keine Anfrage zum Ändern oder Löschen von Buchungen. Fehler werden gegengebucht (stornieren).

declare(strict_types=1);
namespace Gutscheine;

require __DIR__ . '/start.php';

const METHODEN = [
    'sitzung' => 'GET', 'anmelden' => 'POST', 'abmelden' => 'POST', 'verkaufen' => 'POST', 'einloesen' => 'POST', 'nachschlagen' => 'POST',
    'vorgang' => 'POST', 'stornieren' => 'POST', 'sicherungsstand' => 'GET', 'uebersicht' => 'GET', 'datensicherung' => 'GET', 'sicherung' => 'GET',
];
const ROLLE_FUER = [
    'verkaufen' => 'mitarbeiter', 'einloesen' => 'mitarbeiter', 'nachschlagen' => 'mitarbeiter', 'vorgang' => 'mitarbeiter', 'sicherungsstand' => 'mitarbeiter',
    'stornieren' => 'verwaltung', 'uebersicht' => 'verwaltung', 'datensicherung' => 'verwaltung',
];
const BUCHT = ['verkaufen', 'einloesen', 'stornieren'];

function verkaufen(Datenbank $db, array $daten, string $rolle): Antwort
{
    $d = pruefeVerkauf($daten);
    try {
        return json(['buchung' => $db->verkaufe($d, $rolle)]);
    } catch (Buchungsfehler $f) {
        if ($f->kennwort !== 'vergeben') throw $f;
        $g = $db->finde($d['nummer']);   // zeigen, welcher Gutschein die Nummer schon trägt
        return fehler(409, $f->getMessage(), ['code' => 'vergeben', 'feld' => 'nummer',
            'vorhanden' => $g ? array_intersect_key($g, ['nummer' => 1, 'ausgabedatum' => 1, 'ausgangswertCent' => 1]) : null]);
    }
}

function einloesen(Datenbank $db, array $daten, string $rolle): Antwort
{
    $d = pruefeEinloesung($daten);
    try {
        return json(['buchung' => $db->loeseEin($d, $rolle)]);
    } catch (Buchungsfehler $f) {
        if ($f->kennwort !== 'betrag') throw $f;
        return fehler(409, $f->getMessage(), ['code' => 'betrag', 'feld' => 'betrag', 'restwertCent' => $db->finde($d['nummer'])['restwertCent'] ?? null]);
    }
}

function wasWurdeGespeichert(Datenbank $db, array $daten, string $rolle): Antwort
{
    $buchung = $db->zuVorgang(vorgang($daten['vorgang'] ?? null));
    if (($buchung['art'] ?? '') === 'storno' && $rolle !== 'verwaltung') return fehler(403, 'Dafür ist das Passwort der Verwaltung nötig.', ['code' => 'rolle']);
    return json(['buchung' => $buchung]);
}

function abmelden(array $daten): Antwort
{
    return json(['ok' => true], kekse: Sitzung::abmeldeKekse(($daten['nur'] ?? null) === 'verwaltung' ? 'verwaltung' : null));
}

function datensicherung(Datenbank $db): Antwort
{
    $name = 'gutscheine-sicherung-' . heuteInBerlin() . ($db->umgebung === 'test' ? '-TEST' : '') . '.json';
    return new Antwort(200, alsJson($db->abzug()), 'application/json; charset=utf-8', ['Content-Disposition' => "attachment; filename=\"$name\""]);
}

/** KAS-Cronjob: HTTP-Benutzer „sicherung“, Passwort = sicherungsschluessel. Kein Schlüssel in der Adresse, sie stünde im Zugriffsprotokoll. */
function automatischeSicherung(Datenbank $db, array $konfig): Antwort
{
    $soll = $konfig['sicherungsschluessel'];
    if (strlen($soll) < 16 || !hash_equals('Basic ' . base64_encode("sicherung:$soll"), kopf('Authorization'))) return fehler(401, 'Diese Anfrage ist nicht erlaubt.');
    set_time_limit(180);
    for ($versuch = 1; ; $versuch++) {
        try {
            return json(['ok' => true, 'gutscheine' => sichere($db, $konfig)]);
        } catch (\Throwable $f) {
            $grund = $f instanceof Sicherungsfehler ? $f->getMessage() : $f::class . ' ' . $f->getCode();
            error_log("[gutscheine] sicherung, Versuch $versuch: $grund");
            if ($versuch >= 3 || $f instanceof Sicherungsfehler) return fehler(503, "Die Sicherung ist fehlgeschlagen: $grund");   // Wortlaut geht per Cronjob-E-Mail an die Technik
            sleep(4);
        }
    }
}

function bearbeite(): Antwort
{
    $konfig = konfiguration();
    $db = new Datenbank($konfig['datenbank'] ?? [], $konfig['umgebung']);
    $sitzung = new Sitzung($konfig['passwort'], $konfig['sitzungsschluessel'], $db);
    $teile = array_values(array_filter(explode('/', (string) parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH)), 'strlen'));
    $aktion = $teile[2] ?? '';
    try {
        if (!$konfig['datenbank'] || !$sitzung->istEingerichtet()) return fehler(503, 'Die Gutscheinverwaltung ist noch nicht eingerichtet.', ['code' => 'nicht_eingerichtet']);
        if (!isset(METHODEN[$aktion])) return fehler(404, 'Diese Anfrage gibt es nicht.');
        nurMethode(METHODEN[$aktion]);
        $lesen = METHODEN[$aktion] === 'GET';
        if (!$lesen) nurEigeneSeite();
        $rolle = isset(ROLLE_FUER[$aktion]) ? $sitzung->verlange(ROLLE_FUER[$aktion]) : '';
        $daten = $lesen ? [] : leseJson(4000);
        return match ($aktion) {
            'sitzung' => json(['rolle' => $sitzung->rolle(), 'test' => $konfig['umgebung'] === 'test', 'heute' => heuteInBerlin()]),
            'anmelden' => is_string($daten['rolle'] ?? null) && isset(ROLLEN[$daten['rolle']])
                ? json(['ok' => true], kekse: [$sitzung->melde($daten['rolle'], $daten['passwort'] ?? null)]) : fehler(400, 'Die Anfrage ist ungültig.'),
            'abmelden' => abmelden($daten),
            'verkaufen' => verkaufen($db, $daten, $rolle),
            'einloesen' => einloesen($db, $daten, $rolle),
            'nachschlagen' => ($g = $db->finde(gutscheinnummer($daten['nummer'] ?? null))) ? json(['gutschein' => $g]) : fehler(404, 'Diese Gutscheinnummer ist nicht bekannt.', ['code' => 'unbekannt']),
            'vorgang' => wasWurdeGespeichert($db, $daten, $rolle),
            'stornieren' => json(['buchung' => $db->storniere(pruefeStorno($daten), $rolle)]),
            'sicherungsstand' => json(['fehlt' => $konfig['umgebung'] === 'echt' && $db->sicherungFehlt()]),
            'uebersicht' => json($db->uebersicht()),
            'datensicherung' => datensicherung($db),
            'sicherung' => automatischeSicherung($db, $konfig),
        };
    } catch (Abbruch $a) {
        return $a->antwort;
    } catch (Eingabefehler $f) {
        return fehler(400, $f->getMessage(), ['code' => 'eingabe', 'feld' => $f->feld]);
    } catch (Buchungsfehler $f) {
        return fehler($f->status, $f->getMessage(), ['code' => $f->kennwort] + $f->extra);
    } catch (\Throwable $f) {
        error_log("[gutscheine] $aktion: " . $f::class . ' ' . $f->getCode() . ' ' . basename($f->getFile()) . ':' . $f->getLine());   // nie Nummern oder Beträge
        return in_array($aktion, BUCHT, true)
            ? fehler(503, 'Die Buchung konnte nicht bestätigt werden. Bitte tippe auf „Erneut versuchen“ – sie wird höchstens einmal gespeichert.', ['code' => 'unklar'])
            : fehler(503, 'Die Gutscheindaten sind gerade nicht erreichbar. Bitte erneut versuchen.', ['code' => 'stoerung']);
    }
}

bearbeite()->sende();
