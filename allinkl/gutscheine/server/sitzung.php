<?php
// Gutscheinverwaltung (ALL-INKL) – Anmeldung mit zwei Rollen. Gegenstück zu api/_lib/gutscheine/sitzung.js.
//
//   mitarbeiter   verkaufen, einlösen, nachschlagen            Sitzung 12 Stunden
//   verwaltung    zusätzlich Liste, Kennzahlen, Storno, Datensicherung  Sitzung 60 Minuten
//
// Passwort-Hashes und Signaturschlüssel stehen nur in der Konfiguration auf dem Webspace (konfiguration.php). Zwei eigene
// Cookies, damit am Bistro-Tablet die Verwaltung gesperrt werden kann, ohne die Mitarbeiter abzumelden. Der
// Signaturschlüssel hängt vom Passwort-Hash ab: neues Passwort = alle abgemeldet.

declare(strict_types=1);
namespace Gutscheine;

const ROLLEN = [
    'mitarbeiter' => ['keks' => '__Host-gutscheine', 'sekunden' => 12 * 60 * 60],
    'verwaltung' => ['keks' => '__Host-gutscheine-verwaltung', 'sekunden' => 60 * 60],
];
const MAX_JE_GERAET = 10;    // Fehlversuche je Rolle in 15 Minuten; das ganze Bistro teilt sich meist eine Internetadresse
const MAX_GESAMT = 200;      // über alle Geräte; gilt nicht für Geräte, die sich in den letzten 14 Tagen richtig angemeldet haben

/** bcrypt liest nur 72 Bytes und kein Nullbyte – deshalb vorher auf feste Länge bringen */
function passwortForm(string $passwort): string
{
    if (class_exists('Normalizer')) $passwort = \Normalizer::normalize($passwort, \Normalizer::FORM_C) ?: $passwort;
    return base64_encode(hash('sha256', $passwort, true));
}

function passwortHash(string $passwort): string
{
    return password_hash(passwortForm($passwort), PASSWORD_BCRYPT, ['cost' => 12]);
}

function passwortStimmt(mixed $eingabe, string $hash): bool
{
    return is_string($eingabe) && $eingabe !== '' && strlen($eingabe) <= 800 && password_verify(passwortForm($eingabe), $hash);
}

function base64url(string $bytes): string
{
    return rtrim(strtr(base64_encode($bytes), '+/', '-_'), '=');
}

final class Sitzung
{
    /** @param array{mitarbeiter:string,verwaltung:string} $hashes */
    public function __construct(private array $hashes, private string $schluessel, private Datenbank $db) {}

    public function istEingerichtet(): bool
    {
        return strlen($this->schluessel) >= 32 && !in_array(false, array_map(fn($r) => str_starts_with($this->hashes[$r] ?? '', '$2y$'), array_keys(ROLLEN)), true);
    }

    private function signiere(string $rolle, string $inhalt): string
    {
        $schluessel = hash_hmac('sha256', "gutscheine-sitzung-v1|$rolle|{$this->hashes[$rolle]}", $this->schluessel, true);
        return base64url(hash_hmac('sha256', $inhalt, $schluessel, true));
    }

    private function neuerKeks(string $rolle): string
    {
        ['keks' => $name, 'sekunden' => $s] = ROLLEN[$rolle];
        $inhalt = 'v1.' . (time() + $s) . '.' . base64url(random_bytes(18));
        return "$name=$inhalt.{$this->signiere($rolle, $inhalt)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=$s";
    }

    /** @return string[] */
    public static function abmeldeKekse(?string $nur): array
    {
        $rollen = $nur === null ? ROLLEN : [$nur => ROLLEN[$nur]];
        return array_values(array_map(fn($r) => "{$r['keks']}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0", $rollen));
    }

    private function gueltig(string $rolle): bool
    {
        $teile = explode('.', (string) ($_COOKIE[ROLLEN[$rolle]['keks']] ?? ''));
        if (count($teile) !== 4 || $teile[0] !== 'v1' || !ctype_digit($teile[1])) return false;
        return hash_equals($this->signiere($rolle, implode('.', array_slice($teile, 0, 3))), $teile[3]) && (int) $teile[1] > time();
    }

    /** höchste gültige Rolle dieser Anfrage oder null; die Verwaltung darf alles, was Mitarbeiter dürfen */
    public function rolle(): ?string
    {
        foreach (['verwaltung', 'mitarbeiter'] as $r) if ($this->gueltig($r)) return $r;
        return null;
    }

    /** bricht ab, wenn die Rolle nicht genügt */
    public function verlange(string $noetig): string
    {
        $rolle = $this->rolle() ?? throw new Abbruch(fehler(401, 'Bitte melde dich an.', ['code' => 'sitzung']));
        if ($noetig === 'verwaltung' && $rolle !== 'verwaltung') throw new Abbruch(fehler(403, 'Dafür ist das Passwort der Verwaltung nötig.', ['code' => 'rolle']));
        return $rolle;
    }

    /** Anmeldung prüfen → Set-Cookie-Wert */
    public function melde(string $rolle, mixed $passwort): string
    {
        // nicht umkehrbare Kennung des Geräts für die Zählung der Fehlversuche (Internetadresse wird nicht gespeichert)
        $geraet = substr(base64url(hash_hmac('sha256', 'geraet|' . ($_SERVER['REMOTE_ADDR'] ?? 'unbekannt'), $this->schluessel, true)), 0, 32);
        $v = $this->db->merkeVersuch($geraet, $rolle, MAX_JE_GERAET);
        if ($v['geraet'] > MAX_JE_GERAET || ($v['alle'] > MAX_GESAMT && !$v['bekannt'])) {
            $m = $v['minuten'];
            throw new Abbruch(fehler(429, "Zu viele Fehlversuche. Bitte in $m " . ($m === 1 ? 'Minute' : 'Minuten') . ' erneut versuchen.', ['code' => 'gesperrt']));
        }
        if (!passwortStimmt($passwort, $this->hashes[$rolle])) throw new Abbruch(fehler(401, 'Das Passwort ist falsch.', ['code' => 'passwort']));
        $this->db->merkeErfolg($geraet, $rolle);
        return $this->neuerKeks($rolle);
    }
}
