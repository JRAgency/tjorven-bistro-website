<?php
// Gutscheinverwaltung (ALL-INKL) – prüft, ob der Server alles mitbringt. Ändert nichts Dauerhaftes: Die eine
// Probetabelle wird sofort wieder entfernt, und nur in einer leeren Datenbank angelegt.
//
//   php werkzeuge/voraussetzungen.php [--konfiguration <datei>]

declare(strict_types=1);
namespace Gutscheine;

require __DIR__ . '/gemeinsam.php';

$fehlt = 0;
$zeige = function (bool $ok, string $was, string $ist = '', bool $muss = true) use (&$fehlt): void {
    if (!$ok && $muss) $fehlt++;
    echo ($ok ? '  ok    ' : ($muss ? 'FEHLT   ' : ' (nein) ')), $was, $ist === '' ? '' : " – $ist", "\n";
};

echo "PHP\n";
$zeige(PHP_VERSION_ID >= 80200, 'Version ab 8.2', PHP_VERSION);
foreach (['pdo_mysql', 'mbstring', 'json', 'hash'] as $e) $zeige(extension_loaded($e), "Erweiterung $e");
$zeige(extension_loaded('intl'), 'Erweiterung intl (nur für Passwörter mit Umlauten von verschiedenen Geräten)', '', false);
$zeige(heuteInBerlin() === (new \DateTimeImmutable('now', new \DateTimeZone('Europe/Berlin')))->format('Y-m-d') && abs((new \DateTimeZone('Europe/Berlin'))->getOffset(new \DateTime('2027-07-01')) - 7200) === 0, 'deutsche Zeit samt Sommerzeit', date('c'));
$t = hrtime(true); passwortHash('probe'); $ms = (int) ((hrtime(true) - $t) / 1e6);
$zeige($ms < 1500, 'Passwort-Prüfung schnell genug', "$ms ms");
echo '        Speicher ', ini_get('memory_limit'), ', Laufzeit ', ini_get('max_execution_time'), " s (auf der Kommandozeile; die Webseite kann abweichen)\n";

$k = konfiguration(konfigDatei());
if (!$k['datenbank']) { echo "\nDatenbank: noch nicht eingetragen, übersprungen.\n"; exit($fehlt ? 1 : 0); }

echo "Datenbank\n";
starte(function () use ($k, $zeige): void {
    $p = (new Datenbank($k['datenbank'], $k['umgebung']))->pdo(false);
    $v = $p->query('SELECT VERSION() AS version, @@default_storage_engine AS art, @@tx_isolation AS stufe, @@binlog_format AS protokoll, @@log_bin AS binlog, @@innodb_flush_log_at_trx_commit AS sofort,
                    @@max_user_connections AS verbindungen, UTC_TIMESTAMP() AS zeit')->fetch();
    $zeige(version_compare($v['version'], '10.6', '>='), 'MariaDB ab 10.6', $v['version']);
    $zeige($v['stufe'] === 'READ-COMMITTED', 'Stufe READ COMMITTED einstellbar', $v['stufe']);
    $zeige(abs(strtotime($v['zeit'] . ' UTC') - time()) < 120, 'Uhr stimmt', $v['zeit'] . ' UTC');
    $zeige((int) $v['sofort'] === 1, 'Buchungen sind sofort auf der Festplatte (sonst kann ein Serverabsturz die letzte Sekunde kosten)', "Wert {$v['sofort']}", false);
    echo "        gleichzeitige Verbindungen: ", $v['verbindungen'] ?: 'unbegrenzt', ", Binärprotokoll: ", $v['binlog'] ? $v['protokoll'] : 'aus', "\n";
    if ($p->query('SHOW TABLES')->fetch()) { echo "        Die Datenbank ist nicht leer – Probetabelle übersprungen.\n"; return; }
    $p->exec("CREATE TABLE probe (id INT PRIMARY KEY, n VARCHAR(9) CHARACTER SET ascii COLLATE ascii_bin, u VARCHAR(9) CHARACTER SET ascii COLLATE ascii_bin AS (UPPER(REPLACE(n, ' ', ''))) PERSISTENT UNIQUE,
              am DATETIME(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)), CONSTRAINT probe_form CHECK (n REGEXP '^[0-9a-z ]+\\\\z')) ENGINE=InnoDB");
    try {
        $scheitert = function (string $sql) use ($p): bool { try { $p->exec($sql); return false; } catch (\PDOException) { return true; } };
        $p->beginTransaction(); $p->exec("INSERT INTO probe (id, n) VALUES (1, 'a 1')"); $p->rollBack();
        $zeige((int) $p->query('SELECT COUNT(*) FROM probe')->fetchColumn() === 0, 'Vorgänge ganz oder gar nicht (InnoDB)');
        $p->beginTransaction(); $p->exec("INSERT INTO probe (id, n) VALUES (1, 'a 1')"); $p->commit();
        $zeige($scheitert("INSERT INTO probe (id, n) VALUES (2, 'A1')") && $scheitert("INSERT INTO probe (id, n) VALUES (2, 'a1')"), 'Eindeutigkeit und Prüfregeln greifen');
        $zeige(!$scheitert("CREATE TRIGGER probe_fest BEFORE UPDATE ON probe FOR EACH ROW SIGNAL SQLSTATE 'GU009' SET MESSAGE_TEXT = 'fest'"), 'Trigger erlaubt (Änderungsverbot in der Datenbank)', '', false);
    } finally { $p->exec('DROP TABLE probe'); }
});
echo $fehlt ? "\n$fehlt Voraussetzung(en) fehlen.\n" : "\nAlles Nötige ist vorhanden.\n";
exit($fehlt ? 1 : 0);
