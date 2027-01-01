-- Gutscheinverwaltung (ALL-INKL) – Datenbankschema für MariaDB ab 10.6. Gegenstück zu tools/gutscheine/schema.sql (Postgres).
--
-- Grundsätze
--   * Beträge immer in ganzen Cent, nie als Kommazahl. Zeiten in UTC.
--   * Buchungen kommen nur dazu. Fehler werden nie überschrieben, sondern gegengebucht (Tabelle storno, mit Begründung).
--     Eine Korrektur ist ein Storno plus eine neue Buchung, die über ersetzt_id auf die falsche zeigt.
--   * Gebucht wird nur über server/datenbank.php: Der Gutschein wird gesperrt (FOR UPDATE), der Restwert aus dem Verlauf
--     berechnet und erst dann geschrieben. Zwei Geräte gleichzeitig laufen damit nacheinander.
--   * Zweite Sicherung sind die Regeln hier: Restwert nie negativ, laufende Nummer je Gutschein einmalig, jede Nummer,
--     jeder Vorgang und jedes Storno nur einmal. Auch ein Programmfehler könnte sie nicht umgehen.
--   * Dritte Sicherung ist unveraenderlich.sql (Ändern und Löschen verboten). Manche Hoster erlauben keine Trigger – das
--     Programm hängt deshalb nicht davon ab, und die nächtliche Sicherung rechnet jeden Verlauf nach.
--
-- Eingespielt wird die Datei mit werkzeuge/einrichten.php. Jede Anweisung endet mit „;“ am Zeilenende.

CREATE TABLE meta (
  schluessel VARCHAR(40) NOT NULL PRIMARY KEY,
  wert       VARCHAR(40) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin;

CREATE TABLE gutschein (
  id                BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  nummer            VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  nummer_norm       VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin AS (UPPER(REPLACE(nummer, ' ', ''))) PERSISTENT,
  fassung           INT NOT NULL,                                  -- 2 = nach Storno neu erfasst
  herkunft          VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  ausgabedatum      DATE NOT NULL,
  ausgangswert_cent INT NOT NULL,
  vorgang           CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  erfasst_rolle     VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  erfasst_am        DATETIME(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  ersetzt_id        BIGINT NULL,                                   -- Korrektur: Nachfolger dieses stornierten Verkaufs
  CONSTRAINT gutschein_nummer_form  CHECK (nummer REGEXP '^[A-Za-z0-9][A-Za-z0-9 ._/:#+*()&,-]{0,39}\\z'),
  CONSTRAINT gutschein_herkunft     CHECK (herkunft IN ('flatpay', 'vr-smartguide')),
  CONSTRAINT gutschein_flatpay      CHECK (herkunft <> 'flatpay' OR nummer REGEXP '^[0-9]{7}\\z'),
  CONSTRAINT gutschein_datum        CHECK (ausgabedatum >= '2015-01-01'),
  CONSTRAINT gutschein_wert         CHECK (ausgangswert_cent BETWEEN 1 AND 500000),
  CONSTRAINT gutschein_fassung      CHECK (fassung > 0),
  CONSTRAINT gutschein_rolle        CHECK (erfasst_rolle IN ('mitarbeiter', 'verwaltung')),
  UNIQUE KEY gutschein_nummer_eindeutig (nummer_norm, fassung),    -- über Flatpay UND VR Smartguide hinweg
  UNIQUE KEY gutschein_ersetzt_einmal (ersetzt_id),
  UNIQUE KEY gutschein_vorgang_eindeutig (vorgang),                -- dieselbe Anfrage zählt nur einmal
  CONSTRAINT gutschein_ersetzt FOREIGN KEY (ersetzt_id) REFERENCES gutschein (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

CREATE TABLE einloesung (
  id                 BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  gutschein_id       BIGINT NOT NULL,
  lfd_nr             INT NOT NULL,
  einloesedatum      DATE NOT NULL,
  rechnungsnummer    CHAR(7) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  betrag_cent        INT NOT NULL,
  restwert_nach_cent INT NOT NULL,
  vorgang            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  erfasst_rolle      VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  erfasst_am         DATETIME(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  beleg_fassung      INT NOT NULL,                                 -- 2 = Kassenbeleg nach Storno neu gebucht
  ersetzt_id         BIGINT NULL,                                  -- Korrektur: Nachfolger dieser stornierten Einlösung
  CONSTRAINT einloesung_beleg_form CHECK (rechnungsnummer REGEXP '^[0-9]{7}\\z'),
  CONSTRAINT einloesung_betrag     CHECK (betrag_cent > 0),
  CONSTRAINT einloesung_restwert   CHECK (restwert_nach_cent >= 0),
  CONSTRAINT einloesung_lfd        CHECK (lfd_nr > 0),
  CONSTRAINT einloesung_rolle      CHECK (erfasst_rolle IN ('mitarbeiter', 'verwaltung')),
  UNIQUE KEY einloesung_lfd_eindeutig (gutschein_id, lfd_nr),
  UNIQUE KEY einloesung_beleg_eindeutig (gutschein_id, rechnungsnummer, beleg_fassung),
  UNIQUE KEY einloesung_vorgang_eindeutig (vorgang),
  UNIQUE KEY einloesung_zu_gutschein (id, gutschein_id),
  UNIQUE KEY einloesung_ersetzt_einmal (ersetzt_id),
  CONSTRAINT einloesung_gutschein FOREIGN KEY (gutschein_id) REFERENCES gutschein (id),
  CONSTRAINT einloesung_ersetzt   FOREIGN KEY (ersetzt_id, gutschein_id) REFERENCES einloesung (id, gutschein_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- Gegenbuchungen. einloesung_id leer = der Verkauf selbst wird storniert; verkauf_id sichert, dass das nur einmal geht.
CREATE TABLE storno (
  id                 BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  gutschein_id       BIGINT NOT NULL,
  einloesung_id      BIGINT NULL,
  verkauf_id         BIGINT AS (IF(einloesung_id IS NULL, gutschein_id, NULL)) PERSISTENT,
  lfd_nr             INT NOT NULL,                                 -- gemeinsame Zählung mit den Einlösungen
  betrag_cent        INT NOT NULL,
  restwert_nach_cent INT NOT NULL,
  grund              VARCHAR(300) NOT NULL,
  vorgang            CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  erfasst_rolle      VARCHAR(20) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  erfasst_am         DATETIME(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  CONSTRAINT storno_betrag         CHECK (betrag_cent > 0),
  CONSTRAINT storno_restwert       CHECK (restwert_nach_cent >= 0),
  CONSTRAINT storno_lfd            CHECK (lfd_nr > 0),
  CONSTRAINT storno_grund          CHECK (CHAR_LENGTH(TRIM(grund)) >= 5),
  CONSTRAINT storno_nur_verwaltung CHECK (erfasst_rolle = 'verwaltung'),
  UNIQUE KEY storno_lfd_eindeutig (gutschein_id, lfd_nr),
  UNIQUE KEY storno_einloesung_einmal (einloesung_id),
  UNIQUE KEY storno_verkauf_einmal (verkauf_id),
  UNIQUE KEY storno_vorgang_eindeutig (vorgang),
  CONSTRAINT storno_gutschein  FOREIGN KEY (gutschein_id) REFERENCES gutschein (id),
  CONSTRAINT storno_einloesung FOREIGN KEY (einloesung_id, gutschein_id) REFERENCES einloesung (id, gutschein_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_bin;

-- Anmeldeversuche (Schutz gegen Durchprobieren): nur ein verschlüsselter Geräte-Hash; Fehlversuche werden nach
-- 24 Stunden gelöscht, gelungene Anmeldungen nach 14 Tagen
CREATE TABLE anmeldeversuch (
  id     BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  geraet VARCHAR(64) NOT NULL,
  rolle  VARCHAR(20) NOT NULL,
  erfolg TINYINT NOT NULL,
  zeit   DATETIME(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6)),
  KEY anmeldeversuch_zeit (zeit)
) ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin;

-- Protokoll der automatischen Datensicherungen (die Sicherung selbst liegt als Datei außerhalb der Datenbank)
CREATE TABLE sicherung (
  id         BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY,
  ziel       VARCHAR(200) NOT NULL,
  gutscheine INT NOT NULL,
  pruefsumme CHAR(64) NOT NULL,
  zeit       DATETIME(6) NOT NULL DEFAULT (UTC_TIMESTAMP(6))
) ENGINE=InnoDB DEFAULT CHARSET=ascii COLLATE=ascii_bin;

INSERT INTO meta (schluessel, wert) VALUES ('schema_version', '2');
