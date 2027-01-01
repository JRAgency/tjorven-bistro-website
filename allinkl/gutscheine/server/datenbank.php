<?php
// Gutscheinverwaltung (ALL-INKL) – Zugriff auf die MariaDB-Datenbank. Gegenstück zu api/_lib/gutscheine/datenbank.js.
//
// Jede Buchung läuft in EINEM Vorgang (Transaktion): Gutschein sperren, Restwert aus dem Verlauf berechnen, prüfen,
// schreiben – ganz oder gar nicht. Ein zweites Gerät wartet an der Sperre und rechnet danach mit dem neuen Stand.
//
// Fehler werden nie überschrieben: Ein Storno ist eine eigene Gegenbuchung mit Begründung. Eine Korrektur ist ein
// Storno plus die richtige Buchung im selben Vorgang. In dieser Datei gibt es kein Ändern oder Löschen von Buchungen.
//
// Wiederholte Anfragen: Jede Buchung trägt eine Vorgangskennung (UUID) der Seite. Kommt dieselbe Kennung noch
// einmal (Doppelklick, Funkloch, „Erneut versuchen“), wird nichts gebucht, sondern die gespeicherte Buchung gezeigt.

declare(strict_types=1);
namespace Gutscheine;

use PDO;
use PDOException;

/** Fachlicher Fehler mit HTTP-Status und Kennwort; alles andere gilt als Störung */
final class Buchungsfehler extends \Exception
{
    public function __construct(public int $status, public string $kennwort, string $meldung, public array $extra = []) { parent::__construct($meldung); }

    private const TEXTE = [
        'betrag' => [409, 'Ungültiger Betrag!'],
        'vollstaendig' => [409, 'Dieser Gutschein ist bereits vollständig eingelöst.'],
        'datum_zukunft' => [400, 'Das Datum liegt in der Zukunft.'],
        'datum_ausgabe' => [400, 'Das Einlösedatum liegt vor dem Ausgabedatum des Gutscheins.'],
        'fehlt' => [404, 'Diese Buchung gibt es nicht.'],
        'unbekannt' => [404, 'Diese Gutscheinnummer ist nicht bekannt.'],
        'storniert' => [409, 'Dieser Gutschein wurde storniert und ist nicht mehr gültig.'],
        'schon_storniert' => [409, 'Diese Buchung wurde bereits storniert. Es wurde nichts geändert.'],
        'eingeloest' => [409, 'Dieser Gutschein wurde bereits eingelöst. Bitte zuerst alle Einlösungen einzeln stornieren, danach den Verkauf.'],
        'beleg' => [409, 'Mit diesem Kassenbeleg wurde dieser Gutschein schon einmal eingelöst. Bitte prüfe die Rechnungsnummer.'],
        'vergeben' => [409, 'Diese Gutscheinnummer ist bereits vergeben.'],
        'nummer' => [400, 'Die Korrektur gehört zu einem anderen Gutschein. Bitte hier nur stornieren und die Einlösung beim richtigen Gutschein neu eintragen.'],
        'unveraendert' => [400, 'Die korrigierten Angaben sind mit der bisherigen Buchung identisch. Bitte ändere mindestens eine Angabe.'],
        'umgebung' => [503, 'Die Gutscheinverwaltung ist falsch verbunden. Bitte nichts buchen und Bescheid geben.'],
    ];

    public static function zu(string $art): self
    {
        $kennwort = ['datum_zukunft' => 'datum', 'datum_ausgabe' => 'datum', 'fehlt' => 'unbekannt'][$art] ?? $art;
        return new self(self::TEXTE[$art][0], $kennwort, self::TEXTE[$art][1]);
    }
}

// Zwei gleichzeitige Anfragen können beide an der Prüfung vorbeikommen – dann entscheidet der Eindeutigkeitsindex.
const DOPPELT = [
    'gutschein_nummer_eindeutig' => 'vergeben', 'einloesung_beleg_eindeutig' => 'beleg',
    'storno_einloesung_einmal' => 'schon_storniert', 'storno_verkauf_einmal' => 'schon_storniert',
    'gutschein_ersetzt_einmal' => 'schon_storniert', 'einloesung_ersetzt_einmal' => 'schon_storniert',
];

const ZEIT = "DATE_FORMAT(%s, '%%Y-%%m-%%dT%%H:%%i:%%s.%%fZ')";

// stornierte Buchungen zählen in keiner Kennzahl mit
const KENNZAHLEN = "
  SELECT COALESCE(SUM(IF(storniert, 0, wert)), 0) AS ausgegebenCent, COALESCE(SUM(IF(storniert, 0, eingeloest)), 0) AS eingeloestCent,
         COALESCE(SUM(IF(storniert, 0, wert - eingeloest)), 0) AS offenCent, COALESCE(SUM(NOT storniert), 0) AS anzahl,
         COALESCE(SUM(NOT storniert AND wert > eingeloest), 0) AS mitRestwert, COALESCE(SUM(NOT storniert AND wert = eingeloest), 0) AS vollstaendig,
         COALESCE(SUM(storniert), 0) AS stornierteVerkaeufe, COALESCE(SUM(IF(storniert, wert, 0)), 0) AS stornierteVerkaeufeCent,
         (SELECT COUNT(*) FROM storno WHERE einloesung_id IS NOT NULL) AS stornierteEinloesungen,
         (SELECT COALESCE(SUM(betrag_cent), 0) FROM storno WHERE einloesung_id IS NOT NULL) AS stornierteEinloesungenCent
  FROM (SELECT g.ausgangswert_cent AS wert, v.id IS NOT NULL AS storniert, COALESCE(w.summe, 0) AS eingeloest
        FROM gutschein g
        LEFT JOIN storno v ON v.verkauf_id = g.id
        LEFT JOIN (SELECT e.gutschein_id, SUM(e.betrag_cent) AS summe FROM einloesung e LEFT JOIN storno s ON s.einloesung_id = e.id
                   WHERE s.id IS NULL GROUP BY e.gutschein_id) w ON w.gutschein_id = g.id) stand";

final class Datenbank
{
    private ?PDO $pdo = null;

    /** @param array{server:string,name:string,benutzer:string,passwort:string,port?:int} $zugang */
    public function __construct(#[\SensitiveParameter] private array $zugang, public readonly string $umgebung) {}

    /** Verbindung; $pruefen = Datenbank der falschen Umgebung nie benutzen (Testbuchungen nie im Echtbestand und umgekehrt) */
    public function pdo(bool $pruefen = true): PDO
    {
        if (!$this->pdo) {
            $z = $this->zugang;
            $p = new PDO("mysql:host={$z['server']};dbname={$z['name']};charset=utf8mb4" . (isset($z['port']) ? ";port={$z['port']}" : ''), $z['benutzer'], $z['passwort'],
                [PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION, PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC, PDO::ATTR_EMULATE_PREPARES => false, PDO::ATTR_TIMEOUT => 10]);
            $p->exec("SET SESSION sql_mode = 'STRICT_ALL_TABLES,NO_ZERO_DATE,NO_ZERO_IN_DATE,ERROR_FOR_DIVISION_BY_ZERO,NO_ENGINE_SUBSTITUTION',
                      time_zone = '+00:00', innodb_lock_wait_timeout = 5, max_statement_time = 10");
            // nach dem Warten auf eine Sperre immer den neuesten Stand lesen
            $p->exec('SET SESSION TRANSACTION ISOLATION LEVEL READ COMMITTED');
            if ($pruefen && $p->query("SELECT wert FROM meta WHERE schluessel = 'umgebung'")->fetchColumn() !== $this->umgebung) throw Buchungsfehler::zu('umgebung');
            $this->pdo = $p;
        }
        return $this->pdo;
    }

    private function frage(string $sql, array $werte = []): array
    {
        $s = $this->pdo()->prepare($sql);
        $s->execute($werte);
        return $s->fetchAll();
    }

    /** fügt eine Zeile an → neue id */
    private function fuegeAn(string $tabelle, array $zeile): int
    {
        $s = $this->pdo()->prepare("INSERT INTO $tabelle (" . implode(', ', array_keys($zeile)) . ') VALUES (' . implode(', ', array_fill(0, count($zeile), '?')) . ')');
        $s->execute(array_values($zeile));
        return (int) $this->pdo()->lastInsertId();
    }

    /** alles oder nichts; bei einer gegenseitigen Blockade (Deadlock) bricht die Datenbank ab – dann noch einmal von vorn */
    public function inVorgang(callable $f): mixed
    {
        $p = $this->pdo();
        for ($versuch = 1; ; $versuch++) {
            $p->beginTransaction();
            try {
                $ergebnis = $f();
                $p->commit();
                return $ergebnis;
            } catch (\Throwable $e) {
                try { if ($p->inTransaction()) $p->rollBack(); } catch (PDOException) { /* Verbindung verloren: Die Datenbank verwirft den Vorgang selbst */ }
                if ($e instanceof PDOException && ($e->errorInfo[1] ?? 0) === 1213 && $versuch < 4) { usleep(random_int(5000, 40000)); continue; }
                throw $e;
            }
        }
    }

    /** mehrere Abfragen auf EINEM unveränderlichen Stand (Liste und Kennzahlen passen immer zusammen) */
    private function aufEinemStand(callable $lesen): mixed
    {
        $p = $this->pdo();
        if ($p->inTransaction()) return $lesen();   // beim Zurückspielen: im selben Vorgang bleiben
        $p->exec('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
        $p->exec('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
        try { return $lesen(); } finally { $p->exec('ROLLBACK'); }
    }

    /* -------------------------------------------------------------- Lesen */

    /** Gutscheine samt Einlösungen und Stornos, zusammengesetzt aus drei Abfragen */
    private function lade(string $wo = '', array $werte = [], string $ordnung = 'g.id'): array
    {
        $gutscheine = $this->frage('SELECT g.*, ' . sprintf(ZEIT, 'g.erfasst_am') . " AS zeit, a.nummer AS ersetzt, a.vorgang AS ersetzt_vorgang, n.nummer AS ersetzt_durch
            FROM gutschein g LEFT JOIN gutschein a ON a.id = g.ersetzt_id LEFT JOIN gutschein n ON n.ersetzt_id = g.id $wo ORDER BY $ordnung", $werte);
        if (!$gutscheine) return [];
        [$filter, $ids] = count($gutscheine) === 1 ? ['WHERE x.gutschein_id = ?', [$gutscheine[0]['id']]] : ['', []];
        $je = [];
        foreach ($this->frage('SELECT x.*, ' . sprintf(ZEIT, 'x.erfasst_am') . " AS zeit, s.id IS NOT NULL AS storniert, a.lfd_nr AS ersetzt_nr
            FROM einloesung x LEFT JOIN storno s ON s.einloesung_id = x.id LEFT JOIN einloesung a ON a.id = x.ersetzt_id $filter ORDER BY x.gutschein_id, x.lfd_nr", $ids) as $z) $je[$z['gutschein_id']]['e'][] = $z;
        foreach ($this->frage('SELECT x.*, ' . sprintf(ZEIT, 'x.erfasst_am') . " AS zeit, e.lfd_nr AS zu_nr, e.rechnungsnummer
            FROM storno x LEFT JOIN einloesung e ON e.id = x.einloesung_id $filter ORDER BY x.gutschein_id, x.lfd_nr", $ids) as $z) $je[$z['gutschein_id']]['s'][] = $z;
        foreach ($gutscheine as &$g) $g += ['einloesungen' => $je[$g['id']]['e'] ?? [], 'stornos' => $je[$g['id']]['s'] ?? []];
        return $gutscheine;
    }

    /** intern = Verwaltung: mit Buchungskennungen und Begründungen der Stornos */
    private static function alsGutschein(array $g, bool $intern = false): array
    {
        $storniert = (bool) array_filter($g['stornos'], fn($s) => $s['einloesung_id'] === null);
        $eingeloest = array_sum(array_map(fn($e) => $e['storniert'] ? 0 : $e['betrag_cent'], $g['einloesungen']));
        $rest = $storniert ? 0 : $g['ausgangswert_cent'] - $eingeloest;
        $berlin = fn(string $utc): string => (new \DateTimeImmutable($utc))->setTimezone(new \DateTimeZone('Europe/Berlin'))->format('Y-m-d');
        return ($intern ? ['id' => $g['id']] : []) + [
            'nummer' => $g['nummer'], 'fassung' => $g['fassung'], 'herkunft' => $g['herkunft'], 'ausgabedatum' => $g['ausgabedatum'], 'ausgangswertCent' => $g['ausgangswert_cent'],
            'eingeloestCent' => $eingeloest, 'restwertCent' => $rest,
            'status' => $storniert ? 'storniert' : ($rest === 0 ? 'vollstaendig' : ($eingeloest > 0 ? 'teilweise' : 'offen')),
            'ersetzt' => $g['ersetzt'], 'ersetztDurch' => $g['ersetzt_durch'],
            'einloesungen' => array_map(fn($e) => ($intern ? ['id' => $e['id']] : []) + [
                'nr' => $e['lfd_nr'], 'datum' => $e['einloesedatum'], 'rechnungsnummer' => $e['rechnungsnummer'], 'betragCent' => $e['betrag_cent'],
                'restwertCent' => $e['restwert_nach_cent'], 'korrektur' => $e['ersetzt_id'] !== null, 'storniert' => (bool) $e['storniert']], $g['einloesungen']),
            'stornos' => array_map(fn($s) => [
                'nr' => $s['lfd_nr'], 'zuNr' => $s['zu_nr'], 'rechnungsnummer' => $s['rechnungsnummer'], 'datum' => $berlin($s['zeit']),
                'betragCent' => $s['betrag_cent'], 'restwertCent' => $s['restwert_nach_cent']] + ($intern ? ['grund' => $s['grund']] : []), $g['stornos']),
        ];
    }

    /** Gutschein samt Verlauf oder null; nach Storno und Neuerfassung derselben Nummer zählt die neueste Fassung */
    public function finde(string $nummer): ?array
    {
        $g = $this->aufEinemStand(fn() => $this->lade('WHERE g.nummer_norm = ?', [norm($nummer)], 'g.fassung DESC LIMIT 1'));
        return $g ? self::alsGutschein($g[0]) : null;
    }

    public function kennzahlen(): array
    {
        return array_map('intval', $this->frage(KENNZAHLEN)[0]);
    }

    public function uebersicht(): array
    {
        return $this->aufEinemStand(fn() => [
            'gutscheine' => array_map(fn($g) => self::alsGutschein($g, true), $this->lade(ordnung: 'g.id DESC')),
            'kennzahlen' => $this->kennzahlen(),
            'letzteSicherung' => $this->frage('SELECT ' . sprintf(ZEIT, 'zeit') . ' AS zeit FROM sicherung ORDER BY id DESC LIMIT 1')[0]['zeit'] ?? null,
        ]);
    }

    /* ------------------------------------------------------------- Buchen */

    /** sperrt den Gutschein bis zum Ende des Vorgangs und liest danach seinen aktuellen Stand */
    private function sperre(int $id): array
    {
        $g = $this->frage('SELECT id, nummer, ausgabedatum, ausgangswert_cent FROM gutschein WHERE id = ? FOR UPDATE', [$id])[0] ?? throw Buchungsfehler::zu('fehlt');
        $v = $this->frage('SELECT (SELECT COUNT(*) FROM storno WHERE verkauf_id = ?) AS storniert,
                                  (SELECT COALESCE(SUM(e.betrag_cent), 0) FROM einloesung e LEFT JOIN storno s ON s.einloesung_id = e.id WHERE e.gutschein_id = ? AND s.id IS NULL) AS eingeloest,
                                  (SELECT COUNT(*) FROM einloesung WHERE gutschein_id = ?) + (SELECT COUNT(*) FROM storno WHERE gutschein_id = ?) AS buchungen', [$id, $id, $id, $id])[0];
        return $g + ['storniert' => $v['storniert'] > 0, 'eingeloest' => (int) $v['eingeloest'], 'naechste' => $v['buchungen'] + 1];
    }

    private static function nichtInZukunft(string $datum): void
    {
        if ($datum > heuteInBerlin()) throw Buchungsfehler::zu('datum_zukunft');
    }

    /** erfasstAm nur beim Zurückspielen einer Sicherung, sonst setzt die Datenbank die Zeit */
    private static function zeit(?string $erfasstAm): array
    {
        return $erfasstAm === null ? [] : ['erfasst_am' => rtrim(strtr($erfasstAm, 'T', ' '), 'Z')];
    }

    /** nur innerhalb von inVorgang() → [id, fassung] */
    public function schreibeVerkauf(array $d, string $rolle, ?int $ersetzt = null, ?string $erfasstAm = null): array
    {
        self::nichtInZukunft($d['ausgabedatum']);
        $frueher = $this->frage('SELECT g.id, v.id AS storno FROM gutschein g LEFT JOIN storno v ON v.verkauf_id = g.id WHERE g.nummer_norm = ? FOR UPDATE', [norm($d['nummer'])]);
        foreach ($frueher as $g) if ($g['storno'] === null) throw Buchungsfehler::zu('vergeben');
        $id = $this->fuegeAn('gutschein', [
            'nummer' => $d['nummer'], 'fassung' => count($frueher) + 1,   // zwei gleichzeitige Verkäufe bekommen dieselbe Zahl: einer scheitert am Index
            'herkunft' => $d['herkunft'], 'ausgabedatum' => $d['ausgabedatum'], 'ausgangswert_cent' => $d['ausgangswertCent'],
            'vorgang' => $d['vorgang'], 'erfasst_rolle' => $rolle, 'ersetzt_id' => $ersetzt] + self::zeit($erfasstAm));
        return [$id, count($frueher) + 1];
    }

    /** nur innerhalb von inVorgang() → [id, laufende Nummer, Restwert] */
    public function schreibeEinloesung(int $gutschein, array $d, string $rolle, ?int $ersetzt = null, ?string $erfasstAm = null): array
    {
        $g = $this->sperre($gutschein);
        if ($g['storniert']) throw Buchungsfehler::zu('storniert');
        $rest = $g['ausgangswert_cent'] - $g['eingeloest'];
        if ($rest <= 0) throw Buchungsfehler::zu('vollstaendig');
        if ($d['betragCent'] <= 0 || $d['betragCent'] > $rest) throw Buchungsfehler::zu('betrag');
        self::nichtInZukunft($d['einloesedatum']);
        if ($d['einloesedatum'] < $g['ausgabedatum']) throw Buchungsfehler::zu('datum_ausgabe');
        $beleg = $this->frage('SELECT COUNT(*) AS frueher, COUNT(*) - COUNT(s.id) AS aktiv FROM einloesung e LEFT JOIN storno s ON s.einloesung_id = e.id
                               WHERE e.gutschein_id = ? AND e.rechnungsnummer = ?', [$gutschein, $d['rechnungsnummer']])[0];
        if ($beleg['aktiv'] > 0) throw Buchungsfehler::zu('beleg');
        $id = $this->fuegeAn('einloesung', [
            'gutschein_id' => $gutschein, 'lfd_nr' => $g['naechste'], 'einloesedatum' => $d['einloesedatum'], 'rechnungsnummer' => $d['rechnungsnummer'],
            'betrag_cent' => $d['betragCent'], 'restwert_nach_cent' => $rest - $d['betragCent'], 'vorgang' => $d['vorgang'], 'erfasst_rolle' => $rolle,
            'beleg_fassung' => $beleg['frueher'] + 1, 'ersetzt_id' => $ersetzt] + self::zeit($erfasstAm));
        return [$id, $g['naechste'], $rest - $d['betragCent']];
    }

    /** nur innerhalb von inVorgang(); $einloesung leer = der Verkauf → [laufende Nummer, Betrag, Restwert] */
    public function schreibeStorno(int $gutschein, ?int $einloesung, string $grund, string $vorgang, string $rolle, ?string $erfasstAm = null): array
    {
        $g = $this->sperre($gutschein);
        if ($g['storniert']) throw Buchungsfehler::zu('schon_storniert');
        if ($einloesung === null) {
            if ($g['eingeloest'] > 0) throw Buchungsfehler::zu('eingeloest');
            [$betrag, $rest] = [$g['ausgangswert_cent'], 0];
        } else {
            $e = $this->frage('SELECT e.betrag_cent, s.id AS storno FROM einloesung e LEFT JOIN storno s ON s.einloesung_id = e.id WHERE e.id = ? AND e.gutschein_id = ?', [$einloesung, $gutschein])[0]
                ?? throw Buchungsfehler::zu('fehlt');
            if ($e['storno'] !== null) throw Buchungsfehler::zu('schon_storniert');
            [$betrag, $rest] = [$e['betrag_cent'], $g['ausgangswert_cent'] - $g['eingeloest'] + $e['betrag_cent']];
        }
        $this->fuegeAn('storno', [
            'gutschein_id' => $gutschein, 'einloesung_id' => $einloesung, 'lfd_nr' => $g['naechste'], 'betrag_cent' => $betrag, 'restwert_nach_cent' => $rest,
            'grund' => $grund, 'vorgang' => $vorgang, 'erfasst_rolle' => $rolle] + self::zeit($erfasstAm));
        return [$g['naechste'], $betrag, $rest];
    }

    /** schon gespeicherte Buchung derselben Vorgangskennung: gleich → anzeigen, anders → klar ablehnen */
    private static function wiederholung(array $alt, array $neu): array
    {
        $passt = function (array $a, array $n) use (&$passt): bool {
            foreach ($a as $k => $w) {
                $gleich = match (true) {
                    $k === 'nummer' => norm($w) === norm($n[$k]),
                    is_array($w) => is_array($n[$k] ?? null) && $passt($w, $n[$k]),
                    default => $w === ($n[$k] ?? null),
                };
                if (!$gleich) return false;
            }
            return true;
        };
        if ($passt($alt['daten'], $neu)) return $alt['ergebnis'] + ['wiederholt' => true];
        throw new Buchungsfehler(409, 'vorgang', 'Deine vorige Eingabe war bereits gespeichert. Die geänderte Eingabe wurde nicht gebucht.', ['gespeichert' => $alt['ergebnis']]);
    }

    private const VERKAUF = 'nummer, herkunft, ausgabedatum, ausgangswert_cent AS ausgangswertCent';
    private const EINLOESUNG = 'g.nummer, e.einloesedatum, e.rechnungsnummer, e.betrag_cent AS betragCent';

    private function verkaufZu(string $vorgang): ?array
    {
        $z = $this->frage('SELECT ' . self::VERKAUF . ' FROM gutschein WHERE vorgang = ?', [$vorgang])[0] ?? null;
        return $z ? ['daten' => $z, 'ergebnis' => ['art' => 'verkauf'] + $z] : null;
    }

    private function einloesungZu(string $vorgang): ?array
    {
        $z = $this->frage('SELECT ' . self::EINLOESUNG . ', e.restwert_nach_cent AS restwertCent FROM einloesung e JOIN gutschein g ON g.id = e.gutschein_id WHERE e.vorgang = ?', [$vorgang])[0] ?? null;
        return $z ? ['daten' => array_diff_key($z, ['restwertCent' => 0]), 'ergebnis' => ['art' => 'einloesung'] + $z] : null;
    }

    /** Storno samt Ersatzbuchung; beide tragen dieselbe Vorgangskennung */
    private function stornoZu(string $vorgang): ?array
    {
        $z = $this->frage('SELECT s.gutschein_id, s.einloesung_id, s.grund, g.nummer, e.rechnungsnummer, s.betrag_cent, s.restwert_nach_cent
                           FROM storno s JOIN gutschein g ON g.id = s.gutschein_id LEFT JOIN einloesung e ON e.id = s.einloesung_id WHERE s.vorgang = ?', [$vorgang])[0] ?? null;
        if (!$z) return null;
        $neu = $z['einloesung_id'] ? $this->einloesungZu($vorgang) : $this->verkaufZu($vorgang);
        return [
            'daten' => ['gutschein' => $z['gutschein_id'], 'einloesung' => $z['einloesung_id'], 'grund' => $z['grund'], 'ersatz' => $neu['daten'] ?? null],
            'ergebnis' => [
                'art' => 'storno', 'was' => $z['einloesung_id'] ? 'einloesung' : 'verkauf', 'nummer' => $z['nummer'], 'rechnungsnummer' => $z['rechnungsnummer'],
                'betragCent' => $z['betrag_cent'], 'grund' => $z['grund'],
                'warVollstaendig' => $z['einloesung_id'] && $z['restwert_nach_cent'] === $z['betrag_cent'],   // davor war der Restwert 0,00 €
                'restwertCent' => $neu['ergebnis']['restwertCent'] ?? $z['restwert_nach_cent'], 'ersatz' => $neu['ergebnis'] ?? null,
            ],
        ];
    }

    /** was wurde unter dieser Vorgangskennung gespeichert? (nach Neuladen mit offener Anfrage) */
    public function zuVorgang(string $vorgang): ?array
    {
        return ($this->stornoZu($vorgang) ?? $this->verkaufZu($vorgang) ?? $this->einloesungZu($vorgang))['ergebnis'] ?? null;
    }

    private function buche(array $d, callable $suche, callable $schreibe): array
    {
        if ($schon = $suche($d['vorgang'])) return self::wiederholung($schon, $d);
        try {
            $this->inVorgang($schreibe);
        } catch (Buchungsfehler | PDOException $f) {
            // dieselbe Anfrage lief parallel und war schneller → deren Ergebnis zeigen
            if ($inzwischen = $suche($d['vorgang'])) return self::wiederholung($inzwischen, $d);
            if ($f instanceof PDOException && ($f->errorInfo[1] ?? 0) === 1062 && preg_match("/for key '([^']+)'/", $f->getMessage(), $t) && isset(DOPPELT[$t[1]])) throw Buchungsfehler::zu(DOPPELT[$t[1]]);
            throw $f;
        }
        return $suche($d['vorgang'])['ergebnis'];
    }

    public function verkaufe(array $d, string $rolle): array
    {
        return $this->buche($d, $this->verkaufZu(...), fn() => $this->schreibeVerkauf($d, $rolle));
    }

    public function loeseEin(array $d, string $rolle): array
    {
        return $this->buche($d, $this->einloesungZu(...), function () use ($d, $rolle) {
            $g = $this->frage('SELECT id FROM gutschein WHERE nummer_norm = ? ORDER BY fassung DESC LIMIT 1', [norm($d['nummer'])])[0] ?? throw Buchungsfehler::zu('unbekannt');
            $this->schreibeEinloesung($g['id'], $d, $rolle);
        });
    }

    /** Gegenbuchung zu einem Verkauf oder einer Einlösung, auf Wunsch mit der richtigen Buchung – zusammen oder gar nicht */
    public function storniere(array $d, string $rolle): array
    {
        return $this->buche($d, $this->stornoZu(...), function () use ($d, $rolle) {
            if ($d['ersatz']) $this->pruefeErsatz($d);
            $this->schreibeStorno($d['gutschein'], $d['einloesung'], $d['grund'], $d['vorgang'], $rolle);
            if (!$d['ersatz']) return;
            $neu = $d['ersatz'] + ['vorgang' => $d['vorgang']];
            if ($d['einloesung']) $this->schreibeEinloesung($d['gutschein'], $neu, $rolle, $d['einloesung']);
            else $this->schreibeVerkauf($neu, $rolle, $d['gutschein']);
        });
    }

    /** Eine Korrektur muss zur stornierten Buchung gehören und etwas ändern */
    private function pruefeErsatz(array $d): void
    {
        $alt = ($d['einloesung']
            ? $this->frage('SELECT ' . self::EINLOESUNG . ' FROM einloesung e JOIN gutschein g ON g.id = e.gutschein_id WHERE e.id = ? AND g.id = ?', [$d['einloesung'], $d['gutschein']])
            : $this->frage('SELECT ' . self::VERKAUF . ' FROM gutschein WHERE id = ?', [$d['gutschein']]))[0] ?? throw Buchungsfehler::zu('fehlt');
        if ($d['einloesung'] && norm($alt['nummer']) !== norm($d['ersatz']['nummer'])) throw Buchungsfehler::zu('nummer');
        if (!array_filter($alt, fn($w, $k) => $w !== $d['ersatz'][$k], ARRAY_FILTER_USE_BOTH)) throw Buchungsfehler::zu('unveraendert');
    }

    /* ----------------------------------------------------- Datensicherung */

    /** vollständiger Abzug aller Buchungen mit Prüfsumme, gleiches Format wie die Vercel-Version; zurückspielen: werkzeuge/wiederherstellen.php */
    public function abzug(): array
    {
        [$roh, $kennzahlen] = $this->aufEinemStand(fn() => [$this->lade(), $this->kennzahlen()]);
        $gutscheine = array_map(function (array $g): array {
            $buchungen = [];   // in der ursprünglichen Reihenfolge; ersetzt/zu verweisen auf die Vorgangskennung bzw. laufende Nummer
            foreach ($g['einloesungen'] as $e) $buchungen[$e['lfd_nr']] = [
                'art' => 'einloesung', 'nr' => $e['lfd_nr'], 'einloesedatum' => $e['einloesedatum'], 'rechnungsnummer' => $e['rechnungsnummer'], 'betragCent' => $e['betrag_cent'],
                'restwertCent' => $e['restwert_nach_cent'], 'vorgang' => $e['vorgang'], 'erfasstRolle' => $e['erfasst_rolle'], 'erfasstAm' => $e['zeit'], 'ersetztNr' => $e['ersetzt_nr']];
            foreach ($g['stornos'] as $s) $buchungen[$s['lfd_nr']] = [
                'art' => 'storno', 'nr' => $s['lfd_nr'], 'zuNr' => $s['zu_nr'], 'betragCent' => $s['betrag_cent'], 'restwertCent' => $s['restwert_nach_cent'],
                'grund' => $s['grund'], 'vorgang' => $s['vorgang'], 'erfasstRolle' => $s['erfasst_rolle'], 'erfasstAm' => $s['zeit']];
            ksort($buchungen);
            return [
                'nummer' => $g['nummer'], 'fassung' => $g['fassung'], 'herkunft' => $g['herkunft'], 'ausgabedatum' => $g['ausgabedatum'], 'ausgangswertCent' => $g['ausgangswert_cent'],
                'vorgang' => $g['vorgang'], 'erfasstRolle' => $g['erfasst_rolle'], 'erfasstAm' => $g['zeit'], 'ersetzt' => $g['ersetzt_vorgang'], 'buchungen' => array_values($buchungen)];
        }, $roh);
        return [
            'format' => 2, 'system' => 'tjorven-gutscheine', 'umgebung' => $this->umgebung, 'erstellt' => gmdate('Y-m-d\TH:i:s\Z'), 'kennzahlen' => $kennzahlen,
            'pruefsumme' => hash('sha256', alsJson($gutscheine)), 'gutscheine' => $gutscheine,
        ];
    }

    /** letzte automatische Sicherung fehlt seit über 36 Stunden (leere Datenbank zählt nicht) */
    public function sicherungFehlt(): bool
    {
        return (bool) $this->frage('SELECT COALESCE((SELECT MAX(zeit) FROM sicherung), (SELECT MIN(erfasst_am) FROM gutschein)) < UTC_TIMESTAMP(6) - INTERVAL 36 HOUR AS fehlt')[0]['fehlt'];
    }

    public function merkeSicherung(string $ziel, array $a): void
    {
        $this->fuegeAn('sicherung', ['ziel' => $ziel, 'gutscheine' => count($a['gutscheine']), 'pruefsumme' => $a['pruefsumme']]);
    }

    /* ---------------------------------------------------- Anmeldeversuche */

    /**
     * Versuch zuerst eintragen, dann zählen – auch viele gleichzeitige Versuche rutschen so nicht durch.
     * Gezählt wird je Gerät und Rolle: Eine gelungene Mitarbeiter-Anmeldung setzt die Fehlversuche bei der Verwaltung nicht
     * zurück. In die Gesamtzahl geht jedes Gerät höchstens mit hoechstens ein, sonst könnte ein einzelnes alle aussperren.
     */
    public function merkeVersuch(string $geraet, string $rolle, int $hoechstens): array
    {
        $zaehlt = 'erfolg = 0 AND zeit > UTC_TIMESTAMP(6) - INTERVAL 15 MINUTE';
        $eigene = "FROM anmeldeversuch WHERE geraet = ? AND rolle = ? AND $zaehlt
                   AND id > COALESCE((SELECT MAX(id) FROM anmeldeversuch WHERE geraet = ? AND rolle = ? AND erfolg = 1), 0)";
        $wer = [$geraet, $rolle, $geraet, $rolle];
        if ($this->frage("SELECT COUNT(*) AS n $eigene", $wer)[0]['n'] < 50) $this->fuegeAn('anmeldeversuch', ['geraet' => $geraet, 'rolle' => $rolle, 'erfolg' => 0]);   // Flut nicht mitschreiben
        $r = $this->frage("SELECT COUNT(*) AS geraet, GREATEST(1, CEIL(TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(6), MIN(zeit) + INTERVAL 15 MINUTE) / 60)) AS minuten $eigene", $wer)[0];
        $alle = $this->frage("SELECT COALESCE(SUM(LEAST(n, ?)), 0) AS n FROM (SELECT COUNT(*) AS n FROM anmeldeversuch WHERE $zaehlt GROUP BY geraet, rolle) je", [$hoechstens])[0]['n'];
        $bekannt = $this->frage('SELECT COUNT(*) AS n FROM anmeldeversuch WHERE geraet = ? AND rolle = ? AND erfolg = 1', [$geraet, $rolle])[0]['n'] > 0;
        return ['geraet' => $r['geraet'], 'alle' => (int) $alle, 'bekannt' => $bekannt, 'minuten' => (int) $r['minuten']];
    }

    public function merkeErfolg(string $geraet, string $rolle): void
    {
        $this->fuegeAn('anmeldeversuch', ['geraet' => $geraet, 'rolle' => $rolle, 'erfolg' => 1]);
        $this->pdo()->exec('DELETE FROM anmeldeversuch WHERE zeit < UTC_TIMESTAMP(6) - INTERVAL IF(erfolg = 1, 336, 24) HOUR');
    }
}
