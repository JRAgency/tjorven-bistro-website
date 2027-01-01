-- Gutscheinverwaltung – Datenbankschema, Version 1 (PostgreSQL ab 15, Betrieb: Neon, Frankfurt)
--
-- Grundsätze
--   * Beträge immer in ganzen Cent (integer), nie als Kommazahl.
--   * Buchungen kommen nur dazu. Ändern, Löschen und Leeren lehnt die Datenbank ab – auch wenn die
--     Anwendung einen Fehler hätte. Die Anwendung meldet sich außerdem mit der Rolle gutscheine_app an,
--     die dafür gar keine Rechte besitzt.
--   * Der Restwert wird ausschließlich hier berechnet: Jede Einlösung sperrt zuerst die Zeile des
--     Gutscheins (FOR UPDATE), zählt dann die vorhandenen Einlösungen zusammen und lehnt zu hohe Beträge
--     ab. Zwei Geräte gleichzeitig laufen damit nacheinander – das Guthaben kann nie überschritten werden.
--     Zweite Sicherung: lfd_nr ist je Gutschein eindeutig, restwert_nach_cent darf nie negativ sein.
--
-- Eingespielt wird die Datei mit tools/gutscheine/einrichten.mjs (legt auch die Rolle samt Passwort an).
-- Fehlercodes: GU001 Betrag über Restwert · GU002 vollständig eingelöst · GU003 Datum in der Zukunft ·
--              GU004 Gutschein fehlt · GU005 Einlösung vor Ausgabe · GU009 Buchung unveränderlich

CREATE SCHEMA gutscheine;
REVOKE ALL ON SCHEMA gutscheine FROM PUBLIC;

-- Umgebung „test“ oder „echt“: Der Server verweigert den Dienst, wenn Datenbank und Deployment nicht zusammenpassen
CREATE TABLE gutscheine.meta (
  schluessel text PRIMARY KEY,
  wert       text NOT NULL
);

CREATE FUNCTION gutscheine.heute() RETURNS date LANGUAGE sql STABLE
  AS $$ SELECT (now() AT TIME ZONE 'Europe/Berlin')::date $$;

-- Vergleichsform einer Nummer: ohne Leerzeichen, Großbuchstaben. Führende Nullen bleiben erhalten (Text!).
CREATE FUNCTION gutscheine.norm(nummer text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
  AS $$ SELECT upper(regexp_replace(nummer, '\s', '', 'g')) $$;

CREATE TABLE gutscheine.gutschein (
  id                bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  nummer            text    NOT NULL CONSTRAINT gutschein_nummer_form CHECK (nummer ~ '^[A-Za-z0-9][A-Za-z0-9 ._/-]{0,29}$'),
  nummer_norm       text    GENERATED ALWAYS AS (gutscheine.norm(nummer)) STORED,
  herkunft          text    NOT NULL CONSTRAINT gutschein_herkunft CHECK (herkunft IN ('flatpay', 'vr-smartguide')),
  ausgabedatum      date    NOT NULL CONSTRAINT gutschein_datum CHECK (ausgabedatum >= DATE '2015-01-01'),
  ausgangswert_cent integer NOT NULL CONSTRAINT gutschein_wert CHECK (ausgangswert_cent BETWEEN 1 AND 500000),
  vorgang           uuid    NOT NULL,
  erfasst_rolle     text    NOT NULL CONSTRAINT gutschein_rolle CHECK (erfasst_rolle IN ('mitarbeiter', 'verwaltung')),
  erfasst_am        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT gutschein_flatpay_sieben CHECK (herkunft <> 'flatpay' OR nummer ~ '^[0-9]{7}$'),
  CONSTRAINT gutschein_nummer_eindeutig  UNIQUE (nummer_norm),   -- über Flatpay UND VR Smartguide hinweg
  CONSTRAINT gutschein_vorgang_eindeutig UNIQUE (vorgang)        -- dieselbe Anfrage zählt nur einmal
);

CREATE TABLE gutscheine.einloesung (
  id                 bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gutschein_id       bigint  NOT NULL REFERENCES gutscheine.gutschein (id),
  lfd_nr             integer NOT NULL,                            -- setzt der Trigger
  einloesedatum      date    NOT NULL,
  rechnungsnummer    text    NOT NULL CONSTRAINT einloesung_beleg_form CHECK (rechnungsnummer ~ '^[0-9]{7}$'),
  betrag_cent        integer NOT NULL CONSTRAINT einloesung_betrag CHECK (betrag_cent > 0),
  restwert_nach_cent integer NOT NULL CONSTRAINT einloesung_restwert CHECK (restwert_nach_cent >= 0),   -- setzt der Trigger
  vorgang            uuid    NOT NULL,
  erfasst_rolle      text    NOT NULL CONSTRAINT einloesung_rolle CHECK (erfasst_rolle IN ('mitarbeiter', 'verwaltung')),
  erfasst_am         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT einloesung_lfd_eindeutig     UNIQUE (gutschein_id, lfd_nr),
  CONSTRAINT einloesung_beleg_eindeutig   UNIQUE (gutschein_id, rechnungsnummer),  -- ein Kassenbeleg je Gutschein nur einmal
  CONSTRAINT einloesung_vorgang_eindeutig UNIQUE (vorgang)
);

CREATE FUNCTION gutscheine.gutschein_pruefen() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.ausgabedatum > gutscheine.heute() THEN
    RAISE EXCEPTION 'Ausgabedatum liegt in der Zukunft' USING ERRCODE = 'GU003';
  END IF;
  RETURN NEW;
END $$;

CREATE FUNCTION gutscheine.einloesung_buchen() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  g      gutscheine.gutschein%ROWTYPE;
  bisher bigint;
  anzahl integer;
  rest   bigint;
BEGIN
  SELECT * INTO g FROM gutscheine.gutschein WHERE id = NEW.gutschein_id FOR UPDATE;   -- Parallelzugriffe warten hier
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gutschein fehlt' USING ERRCODE = 'GU004';
  END IF;
  SELECT coalesce(sum(betrag_cent), 0), count(*) INTO bisher, anzahl FROM gutscheine.einloesung WHERE gutschein_id = g.id;
  rest := g.ausgangswert_cent - bisher;
  IF rest <= 0 THEN
    RAISE EXCEPTION 'Gutschein ist vollständig eingelöst' USING ERRCODE = 'GU002';
  END IF;
  IF NEW.betrag_cent > rest THEN
    RAISE EXCEPTION 'Betrag übersteigt den Restwert' USING ERRCODE = 'GU001';
  END IF;
  IF NEW.einloesedatum > gutscheine.heute() THEN
    RAISE EXCEPTION 'Einlösedatum liegt in der Zukunft' USING ERRCODE = 'GU003';
  END IF;
  IF NEW.einloesedatum < g.ausgabedatum THEN
    RAISE EXCEPTION 'Einlösedatum liegt vor dem Ausgabedatum' USING ERRCODE = 'GU005';
  END IF;
  NEW.lfd_nr := anzahl + 1;
  NEW.restwert_nach_cent := rest - NEW.betrag_cent;
  RETURN NEW;
END $$;

CREATE FUNCTION gutscheine.unveraenderlich() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Gespeicherte Buchungen sind unveränderlich' USING ERRCODE = 'GU009';
END $$;

CREATE TRIGGER gutschein_pruefen BEFORE INSERT ON gutscheine.gutschein  FOR EACH ROW EXECUTE FUNCTION gutscheine.gutschein_pruefen();
CREATE TRIGGER einloesung_buchen BEFORE INSERT ON gutscheine.einloesung FOR EACH ROW EXECUTE FUNCTION gutscheine.einloesung_buchen();
CREATE TRIGGER gutschein_fest    BEFORE UPDATE OR DELETE ON gutscheine.gutschein  FOR EACH ROW EXECUTE FUNCTION gutscheine.unveraenderlich();
CREATE TRIGGER einloesung_fest   BEFORE UPDATE OR DELETE ON gutscheine.einloesung FOR EACH ROW EXECUTE FUNCTION gutscheine.unveraenderlich();
CREATE TRIGGER gutschein_leeren  BEFORE TRUNCATE ON gutscheine.gutschein  FOR EACH STATEMENT EXECUTE FUNCTION gutscheine.unveraenderlich();
CREATE TRIGGER einloesung_leeren BEFORE TRUNCATE ON gutscheine.einloesung FOR EACH STATEMENT EXECUTE FUNCTION gutscheine.unveraenderlich();

-- Anmeldeversuche (Schutz gegen Durchprobieren): nur ein verschlüsselter Geräte-Hash, nach 24 Stunden gelöscht
CREATE TABLE gutscheine.anmeldeversuch (
  id     bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  geraet text   NOT NULL,
  rolle  text   NOT NULL,
  erfolg boolean NOT NULL,
  zeit   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX anmeldeversuch_zeit ON gutscheine.anmeldeversuch (zeit);

-- Protokoll der automatischen Datensicherungen (die Sicherung selbst liegt außerhalb dieser Datenbank)
CREATE TABLE gutscheine.sicherung (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  ziel       text    NOT NULL,
  gutscheine integer NOT NULL,
  pruefsumme text    NOT NULL,
  zeit       timestamptz NOT NULL DEFAULT now()
);

-- Rechte der Anwendung: lesen und anfügen, sonst nichts. id, lfd_nr, restwert und erfasst_am kann sie nicht vorgeben.
GRANT USAGE ON SCHEMA gutscheine TO gutscheine_app;
GRANT SELECT ON ALL TABLES IN SCHEMA gutscheine TO gutscheine_app;
GRANT INSERT (nummer, herkunft, ausgabedatum, ausgangswert_cent, vorgang, erfasst_rolle) ON gutscheine.gutschein TO gutscheine_app;
GRANT INSERT (gutschein_id, einloesedatum, rechnungsnummer, betrag_cent, vorgang, erfasst_rolle) ON gutscheine.einloesung TO gutscheine_app;
GRANT INSERT (geraet, rolle, erfolg) ON gutscheine.anmeldeversuch TO gutscheine_app;
GRANT DELETE ON gutscheine.anmeldeversuch TO gutscheine_app;
GRANT INSERT (ziel, gutscheine, pruefsumme) ON gutscheine.sicherung TO gutscheine_app;

INSERT INTO gutscheine.meta (schluessel, wert) VALUES ('schema_version', '1');
