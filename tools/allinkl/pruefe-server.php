<?php
// Gutscheinverwaltung (ALL-INKL) – Prüflauf für Datenbankschutz, nächtliche Sicherung und Wiederherstellung.
// Läuft nur gegen eine TESTVERSION, direkt auf dem Rechner, auf dem sie liegt:
//
//   php tools/allinkl/pruefe-server.php <Ordner des Standes> <Adresse> <Konfiguration einer zweiten, leeren Testdatenbank>
//
// Vorher pruefung.mjs laufen lassen, damit Buchungen da sind. Die Verstöße werden in Vorgängen versucht und zurückgenommen.

declare(strict_types=1);
namespace Gutscheine;

[, $stand, $adresse, $probe] = $argv + [null, null, null, null];
if (!$probe) { fwrite(STDERR, "Aufruf: php tools/allinkl/pruefe-server.php <Stand> <Adresse> <zweite Konfiguration>\n"); exit(1); }
$stand = realpath($stand);
require "$stand/werkzeuge/gemeinsam.php";
$k = konfiguration();
if ($k['umgebung'] !== 'test') { fwrite(STDERR, "Abbruch: Das ist keine Testversion.\n"); exit(1); }
$db = new Datenbank($k['datenbank'], 'test');
$p = $db->pdo();

$gut = 0; $schlecht = [];
function pruefe(string $name, callable $f): void
{
    global $gut, $schlecht;
    try { $f(); $gut++; echo "  ok   $name\n"; } catch (\Throwable $e) { $schlecht[] = $name; echo "FEHLER $name\n        ", $e::class, ' ', $e->getMessage(), "\n"; }
}
function gleich(mixed $ist, mixed $soll, string $was = ''): void { if ($ist !== $soll) throw new \Exception("$was: " . substr(alsJson($ist), 0, 200) . ' statt ' . substr(alsJson($soll), 0, 200)); }
/** der Befehl muss scheitern; was er trotzdem ändert, wird zurückgenommen */
$abgelehnt = function (string $sql, string $grund) use ($p): void {
    $p->beginTransaction();
    try { $n = $p->exec($sql); } catch (\PDOException $f) { $p->rollBack(); if (!str_contains($f->getMessage(), $grund)) throw $f; return; }
    $p->rollBack();
    throw new \Exception("nicht abgelehnt ($n Zeilen): $sql");
};
$ruf = function (string $pfad, array $optionen = []) use ($adresse): array {
    $c = curl_init($adresse . $pfad);
    curl_setopt_array($c, $optionen + [CURLOPT_RETURNTRANSFER => true, CURLOPT_HEADER => true, CURLOPT_SSL_VERIFYPEER => false, CURLOPT_TIMEOUT => 60]);
    $antwort = (string) curl_exec($c);
    return [curl_getinfo($c, CURLINFO_RESPONSE_CODE), substr($antwort, curl_getinfo($c, CURLINFO_HEADER_SIZE)), substr($antwort, 0, curl_getinfo($c, CURLINFO_HEADER_SIZE))];
};
$sichere = fn(string $passwort) => $ruf('/api/gutscheine/sicherung/', [CURLOPT_USERPWD => "sicherung:$passwort"]);
$werkzeug = function (string $name, string ...$a) use ($stand): array {
    exec('php ' . escapeshellarg("$stand/werkzeuge/$name.php") . ' ' . implode(' ', array_map('escapeshellarg', $a)) . ' 2>&1', $aus, $code);
    return [$code, implode("\n", $aus)];
};

$g = $p->query("SELECT g.id, g.nummer FROM gutschein g JOIN einloesung e ON e.gutschein_id = g.id LEFT JOIN storno s ON s.gutschein_id = g.id WHERE s.id IS NULL GROUP BY g.id ORDER BY g.id LIMIT 1")->fetch();
$u = fn() => sprintf('%s-%s-4%s-8%s-%s', bin2hex(random_bytes(4)), bin2hex(random_bytes(2)), substr(bin2hex(random_bytes(2)), 1), substr(bin2hex(random_bytes(2)), 1), bin2hex(random_bytes(6)));
$verkauf = fn(array $d = []) => 'INSERT INTO gutschein (nummer, fassung, herkunft, ausgabedatum, ausgangswert_cent, vorgang, erfasst_rolle) VALUES (' . implode(', ', array_map(fn($w) => is_int($w) ? $w : $p->quote($w),
    array_values($d + ['nummer' => '7654321', 'fassung' => 9, 'herkunft' => 'flatpay', 'ausgabedatum' => '2026-12-01', 'wert' => 5000, 'vorgang' => $u(), 'rolle' => 'mitarbeiter']))) . ')';
$ordne = fn(array $d) => $verkauf(array_replace(['nummer' => '7654321', 'fassung' => 9, 'herkunft' => 'flatpay', 'ausgabedatum' => '2026-12-01', 'wert' => 5000, 'vorgang' => $u(), 'rolle' => 'mitarbeiter'], $d));
$einl = fn(array $d) => vsprintf("INSERT INTO einloesung (gutschein_id, lfd_nr, einloesedatum, rechnungsnummer, betrag_cent, restwert_nach_cent, vorgang, erfasst_rolle, beleg_fassung) VALUES (%d, %d, '2026-12-01', '%s', %d, %d, '{$u()}', 'mitarbeiter', 1)",
    array_values(array_replace(['g' => $g['id'], 'nr' => 99, 'beleg' => '7654321', 'betrag' => 1, 'rest' => 0], $d)));

echo "Regeln in der Datenbank selbst\n";
pruefe('Verkauf: Nummernform, Herkunft, Datum, Wert, Rolle', function () use ($abgelehnt, $ordne) {
    foreach ([[['nummer' => '123456'], 'gutschein_flatpay'], [['nummer' => "1234567\n"], 'gutschein_'], [['nummer' => '-1', 'herkunft' => 'vr-smartguide'], 'gutschein_nummer_form'], [['nummer' => "A\n", 'herkunft' => 'vr-smartguide'], 'gutschein_nummer_form'],
        [['herkunft' => 'andere'], 'gutschein_herkunft'], [['ausgabedatum' => '1999-01-01'], 'gutschein_datum'], [['ausgabedatum' => '2026-02-30'], 'Incorrect date'], [['wert' => 0], 'gutschein_wert'], [['wert' => -1], 'gutschein_wert'], [['wert' => 500001], 'gutschein_wert'], [['rolle' => 'gast'], 'gutschein_rolle']] as [$d, $grund]) $abgelehnt($ordne($d), $grund);
});
pruefe('Nummer, Vorgang und laufende Nummer nur einmal, auch in anderer Schreibweise', function () use ($abgelehnt, $ordne, $einl, $g, $p) {
    $abgelehnt($ordne(['nummer' => $g['nummer'], 'fassung' => 1]), 'gutschein_nummer_eindeutig');
    $vr = $p->query("SELECT nummer FROM gutschein WHERE herkunft = 'vr-smartguide' AND nummer REGEXP '[a-z]' AND fassung = 1 LIMIT 1")->fetchColumn();
    $abgelehnt($ordne(['nummer' => strtoupper($vr), 'herkunft' => 'vr-smartguide', 'fassung' => 1]), 'gutschein_nummer_eindeutig');
    $abgelehnt($ordne(['vorgang' => $p->query('SELECT vorgang FROM gutschein LIMIT 1')->fetchColumn()]), 'gutschein_vorgang_eindeutig');
    $abgelehnt($einl(['nr' => 1]), 'einloesung_lfd_eindeutig');
});
pruefe('Einlösung: Betrag über 0, Restwert nie negativ, sieben Ziffern, nur zu vorhandenem Gutschein', function () use ($abgelehnt, $einl) {
    foreach ([[['betrag' => 0], 'einloesung_betrag'], [['betrag' => -5], 'einloesung_betrag'], [['rest' => -1], 'einloesung_restwert'], [['beleg' => '12345'], 'einloesung_beleg_form'], [['nr' => 0], 'einloesung_lfd'], [['g' => 999999999], 'foreign key']] as [$d, $grund]) $abgelehnt($einl($d), $grund);
});
pruefe('Storno: nur Verwaltung, mit Begründung, jede Buchung einmal, Einlösung passt zum Gutschein', function () use ($abgelehnt, $p, $u, $g) {
    $s = fn(int $gid, string $e, string $grund = 'Testgrund', string $rolle = 'verwaltung') => "INSERT INTO storno (gutschein_id, einloesung_id, lfd_nr, betrag_cent, restwert_nach_cent, grund, vorgang, erfasst_rolle) VALUES ($gid, $e, 98, 1, 0, '$grund', '{$u()}', '$rolle')";
    $abgelehnt($s($g['id'], 'NULL', 'Testgrund', 'mitarbeiter'), 'storno_nur_verwaltung'); $abgelehnt($s($g['id'], 'NULL', '  a  '), 'storno_grund');
    $sv = $p->query('SELECT gutschein_id FROM storno WHERE einloesung_id IS NULL LIMIT 1')->fetchColumn(); $abgelehnt($s($sv, 'NULL'), 'storno_verkauf_einmal');
    $se = $p->query('SELECT gutschein_id, einloesung_id FROM storno WHERE einloesung_id IS NOT NULL LIMIT 1')->fetch(); $abgelehnt($s($se['gutschein_id'], (string) $se['einloesung_id']), 'storno_einloesung_einmal');
    $fremd = $p->query("SELECT id FROM einloesung WHERE gutschein_id <> {$g['id']} AND id NOT IN (SELECT einloesung_id FROM storno WHERE einloesung_id IS NOT NULL) LIMIT 1")->fetchColumn(); $abgelehnt($s($g['id'], (string) $fremd), 'foreign key');
});
pruefe('Gutscheine mit Einlösungen lassen sich nie löschen oder leeren', function () use ($abgelehnt, $p, $g) {
    $abgelehnt("DELETE FROM gutschein WHERE id = {$g['id']}", ''); foreach (['gutschein', 'einloesung'] as $t) { try { $p->exec("TRUNCATE TABLE $t"); throw new \Exception("$t geleert"); } catch (\PDOException) { } }
});
$trigger = (bool) $p->query('SHOW TRIGGERS')->fetch();
if ($trigger) pruefe('mit Triggern: kein Ändern, kein Löschen', function () use ($abgelehnt) {
    foreach (['gutschein' => 'ausgangswert_cent = 1', 'einloesung' => 'betrag_cent = 1', 'storno' => "grund = 'anders'"] as $t => $was) { $abgelehnt("UPDATE $t SET $was", 'unveraenderlich'); $abgelehnt("DELETE FROM $t", 'unveraenderlich'); }
});
else echo "  –    Trigger auf diesem Server nicht erlaubt\n";

echo "Nächtliche Sicherung\n";
$datei = $k['sicherungen'] . '/gutscheine-' . heuteInBerlin() . '-TEST.json';
pruefe('ohne oder mit falschem Schlüssel 401', function () use ($ruf, $sichere) {
    gleich($ruf('/api/gutscheine/sicherung/')[0], 401); gleich($sichere('falsch-falsch-falsch')[0], 401); gleich($ruf('/api/gutscheine/sicherung/', [CURLOPT_HTTPHEADER => ['Authorization: Basic']])[0], 401);
});
pruefe('zweimal nacheinander, Datei nur für das Konto lesbar, Inhalt gleich dem Bestand', function () use ($sichere, $k, $datei, $db) {
    foreach ([1, 2] as $_) { [$status, $text] = $sichere($k['sicherungsschluessel']); gleich($status, 200, $text); }
    gleich(substr(sprintf('%o', fileperms($datei)), -3), '600'); gleich(leseSicherung($datei)['pruefsumme'], $db->abzug()['pruefsumme']); gleich(json_decode($text, true)['ok'], true); gleich(glob(dirname($datei) . '/*.neu'), []);
});
pruefe('nachgerechnet: jeder Verlauf stimmt', fn() => gleich(falscheVerlaeufe($db->abzug()['gutscheine']), []));
pruefe('jede nachträgliche Änderung fällt auf', function () use ($db) {
    $alt = $db->abzug()['gutscheine']; $i = array_key_first(array_filter($alt, fn($x) => count($x['buchungen']) > 1)); gleich(veraenderteBuchungen($alt, $alt), []);
    $mehr = $alt; $mehr[] = ['vorgang' => 'neu'] + $alt[0]; gleich(veraenderteBuchungen($alt, $mehr), [], 'neue Buchung ist erlaubt');
    foreach ([fn(&$x) => $x['ausgangswertCent']++, fn(&$x) => array_pop($x['buchungen']), fn(&$x) => $x['buchungen'][0]['rechnungsnummer'] = '0000000', fn(&$x) => $x['ausgabedatum'] = '2020-01-01', fn(&$x) => $x['buchungen'][0]['betragCent']--] as $tat) { $neu = $alt; $tat($neu[$i]); gleich(veraenderteBuchungen($alt, $neu), [$alt[$i]['nummer']]); }
    $neu = $alt; unset($neu[$i]); gleich(veraenderteBuchungen($alt, $neu), [$alt[$i]['nummer']], 'gelöscht');
    foreach ([fn(&$x) => $x['buchungen'][0]['restwertCent']++, fn(&$x) => $x['buchungen'][1]['nr'] = 9, fn(&$x) => $x['ausgangswertCent'] -= 1] as $tat) { $neu = $alt; $tat($neu[$i]); gleich(falscheVerlaeufe($neu), [$alt[$i]['nummer']]); }
});
if (!$trigger) pruefe('von Hand geänderte Buchung: Sicherung schlägt an, gute Datei bleibt; nach Rücknahme wieder in Ordnung', function () use ($p, $sichere, $k, $datei, $g) {
    $vorher = hash_file('sha256', $datei); $e = $p->query("SELECT id, rechnungsnummer FROM einloesung WHERE gutschein_id = {$g['id']} LIMIT 1")->fetch();
    try { $p->exec("UPDATE einloesung SET rechnungsnummer = '0000001' WHERE id = {$e['id']}"); [$status, $text] = $sichere($k['sicherungsschluessel']); gleich($status, 503); if (!str_contains($text, 'verändert')) throw new \Exception($text); gleich(hash_file('sha256', $datei), $vorher); }
    finally { $p->exec("UPDATE einloesung SET rechnungsnummer = '{$e['rechnungsnummer']}' WHERE id = {$e['id']}"); }
    gleich($sichere($k['sicherungsschluessel'])[0], 200);
});

echo "Wiederherstellung\n";
$zweite = new Datenbank((require $probe)['datenbank'], 'test');
$leer = fn() => (int) $zweite->pdo()->query('SELECT COUNT(*) FROM gutschein')->fetchColumn();
pruefe('beschädigte oder gefälschte Datei, falsche Umgebung: nichts gebucht', function () use ($werkzeug, $datei, $probe, $leer) {
    $a = json_decode(file_get_contents($datei), true); $tmp = tempnam(sys_get_temp_dir(), 'g');
    $versuch = function (array $x, bool $neu) use ($tmp, $werkzeug, $probe, $leer) { if ($neu) $x['pruefsumme'] = hash('sha256', alsJson($x['gutscheine'])); file_put_contents($tmp, alsJson($x)); [$code] = $werkzeug('wiederherstellen', $tmp, '--konfiguration', $probe); gleich($code, 1); gleich($leer(), 0); };
    $i = array_key_first(array_filter($a['gutscheine'], fn($x) => $x['buchungen'] && $x['buchungen'][0]['art'] === 'einloesung'));
    $x = $a; $x['gutscheine'][$i]['ausgangswertCent']++; $versuch($x, false);
    $x = $a; $x['gutscheine'][$i]['buchungen'][0]['restwertCent']++; $versuch($x, true);
    $x = $a; $x['gutscheine'][$i]['buchungen'][0]['betragCent'] = 999999; $versuch($x, true);
    $x = $a; $x['kennzahlen']['offenCent']++; $versuch($x, false);
    $x = $a; $x['umgebung'] = 'echt'; $versuch($x, false); unlink($tmp);
});
pruefe('Sicherung in eine zweite, leere Datenbank: Bestand, Verlauf und Kennzahlen gleich', function () use ($werkzeug, $datei, $probe, $zweite, $db) {
    [$code, $text] = $werkzeug('wiederherstellen', $datei, '--konfiguration', $probe); gleich($code, 0, $text); echo "         $text\n";
    gleich($zweite->abzug()['gutscheine'], $db->abzug()['gutscheine']); gleich($zweite->kennzahlen(), $db->kennzahlen());
});
pruefe('ein zweites Mal: verweigert, nichts geändert', function () use ($werkzeug, $datei, $probe, $zweite) { $vorher = $zweite->abzug()['pruefsumme']; gleich($werkzeug('wiederherstellen', $datei, '--konfiguration', $probe)[0], 1); gleich($zweite->abzug()['pruefsumme'], $vorher); });
pruefe('erneutes Einrichten: verweigert', fn() => gleich($werkzeug('einrichten', '--umgebung', 'test')[0], 1));

echo "Webserver\n";
pruefe('Programm, Zugangsdaten und Sicherungen sind nicht abrufbar', function () use ($ruf) {
    foreach (['/.htaccess', '/server/api.php', '/../server/api.php', '/%2e%2e/server/start.php', '/intern/konfiguration.php', '/werkzeuge/einrichten.php', '/schema.sql', '/gutscheine/../../server/start.php', '/.git/config'] as $pfad) { [$s, $t] = $ruf($pfad, [CURLOPT_PATH_AS_IS => true]); if ($s < 400) throw new \Exception("$pfad → $s"); }
});
pruefe('Seiten mit Schutz-Kopfzeilen, Schrift und Skript mit richtigem Typ, Kurzadressen', function () use ($ruf) {
    [$s, $t, $kopf] = $ruf('/gutscheine/'); gleich($s, 200); foreach (['X-Frame-Options: DENY', 'nosniff', "default-src 'self'", 'no-store', 'noindex'] as $w) if (!str_contains($kopf, $w)) throw new \Exception("fehlt: $w");
    foreach (['/gutscheine/kern.js' => 'text/javascript', '/fonts/nunito-400-normal-latin.woff2' => 'font/woff2', '/images/tjorven-logo-gruen.png' => 'image/png', '/api/gutscheine/sitzung/' => 'application/json', '/gutscheine/version.json' => 'application/json'] as $pfad => $typ) { [$s, , $kopf] = $ruf($pfad); gleich($s, 200, $pfad); if (!preg_match('~^content-type: ' . preg_quote($typ, '~') . '~mi', $kopf)) throw new \Exception("$pfad: falscher Typ"); if (preg_match_all('/^x-frame-options/mi', $kopf) > 1) throw new \Exception("$pfad: Kopfzeile doppelt"); }
    gleich($ruf('/')[0], 302); gleich($ruf('/dashboard/')[0], 302); gleich($ruf('/gutscheine/verkaufen')[0], 301); gleich($ruf('/api/gutscheine/')[0] >= 400, true); gleich($ruf('/fonts/')[0], 403, 'Ordnerliste');
});

echo "\n$gut bestanden, ", count($schlecht), ' fehlgeschlagen', $schlecht ? ': ' . implode(' | ', $schlecht) : '', "\n";
exit($schlecht ? 1 : 0);
