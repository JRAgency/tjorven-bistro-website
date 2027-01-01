-- Gutscheinverwaltung – Datenbankschema, Version 2 (PostgreSQL ab 15, Betrieb: Neon, Frankfurt)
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
--   * Fehler werden nie überschrieben, sondern gegengebucht (Tabelle storno, nur Rolle „verwaltung“, mit
--     Begründung). Jede Buchung kann höchstens einmal storniert werden. Ein Verkauf lässt sich erst stornieren,
--     wenn keine wirksame Einlösung mehr daran hängt. Eine Korrektur ist ein Storno plus eine neue Buchung,
--     die über ersetzt_id auf die falsche zeigt – beides in einem Vorgang oder gar nicht.
--   * Nummer und Kassenbeleg werden durch ein Storno wieder frei (fassung zählt hoch), vorher nie.
--
-- Eingespielt wird die Datei mit tools/gutscheine/einrichten.mjs (legt auch die Rolle samt Passwort an).
-- Fehlercodes: GU001 Betrag über Restwert · GU002 vollständig eingelöst · GU003 Datum in der Zukunft ·
--              GU004 Buchung fehlt · GU005 Einlösung vor Ausgabe · GU006 Gutschein storniert ·
--              GU007 schon storniert · GU008 Verkauf hat noch wirksame Einlösungen · GU009 Buchung unveränderlich ·
--              GU010 Kassenbeleg schon verwendet · GU011 ungültige Korrektur · GU012 Nummer vergeben ·
--              GU013 falsche Isolationsstufe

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
  nummer            text    NOT NULL CONSTRAINT gutschein_nummer_form CHECK (nummer ~ '^[A-Za-z0-9][A-Za-z0-9 ._/:#+*()&,-]{0,39}$'),
  nummer_norm       text    GENERATED ALWAYS AS (gutscheine.norm(nummer)) STORED,
  fassung           integer NOT NULL,                             -- setzt der Trigger: 2 = nach Storno neu erfasst
  herkunft          text    NOT NULL CONSTRAINT gutschein_herkunft CHECK (herkunft IN ('flatpay', 'vr-smartguide')),
  ausgabedatum      date    NOT NULL CONSTRAINT gutschein_datum CHECK (ausgabedatum >= DATE '2015-01-01'),
  ausgangswert_cent integer NOT NULL CONSTRAINT gutschein_wert CHECK (ausgangswert_cent BETWEEN 1 AND 500000),
  vorgang           uuid    NOT NULL,
  erfasst_rolle     text    NOT NULL CONSTRAINT gutschein_rolle CHECK (erfasst_rolle IN ('mitarbeiter', 'verwaltung')),
  erfasst_am        timestamptz NOT NULL DEFAULT now(),
  ersetzt_id        bigint  REFERENCES gutscheine.gutschein (id),  -- Korrektur: Nachfolger dieses stornierten Verkaufs
  CONSTRAINT gutschein_flatpay_sieben CHECK (herkunft <> 'flatpay' OR nummer ~ '^[0-9]{7}$'),
  CONSTRAINT gutschein_nummer_eindeutig  UNIQUE (nummer_norm, fassung),   -- über Flatpay UND VR Smartguide hinweg
  CONSTRAINT gutschein_ersetzt_einmal    UNIQUE (ersetzt_id),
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
  beleg_fassung      integer NOT NULL,                            -- setzt der Trigger: 2 = nach Storno neu gebucht
  ersetzt_id         bigint,                                      -- Korrektur: Nachfolger dieser stornierten Einlösung
  CONSTRAINT einloesung_lfd_eindeutig     UNIQUE (gutschein_id, lfd_nr),
  CONSTRAINT einloesung_beleg_eindeutig   UNIQUE (gutschein_id, rechnungsnummer, beleg_fassung),  -- ein Kassenbeleg je Gutschein nur einmal
  CONSTRAINT einloesung_vorgang_eindeutig UNIQUE (vorgang),
  CONSTRAINT einloesung_zu_gutschein      UNIQUE (id, gutschein_id),
  CONSTRAINT einloesung_ersetzt_einmal    UNIQUE (ersetzt_id),
  FOREIGN KEY (ersetzt_id, gutschein_id) REFERENCES gutscheine.einloesung (id, gutschein_id)
);

-- Gegenbuchungen. einloesung_id leer = der Verkauf selbst wird storniert. Betrag und Restwert setzt der Trigger.
CREATE TABLE gutscheine.storno (
  id                 bigint  GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  gutschein_id       bigint  NOT NULL REFERENCES gutscheine.gutschein (id),
  einloesung_id      bigint,
  lfd_nr             integer NOT NULL,                            -- gemeinsame Zählung mit den Einlösungen
  betrag_cent        integer NOT NULL CONSTRAINT storno_betrag CHECK (betrag_cent > 0),
  restwert_nach_cent integer NOT NULL CONSTRAINT storno_restwert CHECK (restwert_nach_cent >= 0),
  grund              text    NOT NULL CONSTRAINT storno_grund CHECK (grund = btrim(grund) AND char_length(grund) BETWEEN 5 AND 300),
  vorgang            uuid    NOT NULL,
  erfasst_rolle      text    NOT NULL CONSTRAINT storno_nur_verwaltung CHECK (erfasst_rolle = 'verwaltung'),
  erfasst_am         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT storno_lfd_eindeutig     UNIQUE (gutschein_id, lfd_nr),
  CONSTRAINT storno_einloesung_einmal UNIQUE (einloesung_id),
  CONSTRAINT storno_vorgang_eindeutig UNIQUE (vorgang),
  FOREIGN KEY (einloesung_id, gutschein_id) REFERENCES gutscheine.einloesung (id, gutschein_id)
);
CREATE UNIQUE INDEX storno_verkauf_einmal ON gutscheine.storno (gutschein_id) WHERE einloesung_id IS NULL;

-- Die Prüfungen verlassen sich darauf, nach dem Warten auf die Sperre den neuesten Stand zu sehen. Das gilt nur in
-- READ COMMITTED (Standard); jede andere Stufe würde mit einem alten Stand rechnen und wird deshalb abgelehnt.
CREATE FUNCTION gutscheine.nur_aktueller_stand() RETURNS void LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Buchungen nur in READ COMMITTED' USING ERRCODE = 'GU013';
  END IF;
END $$;

CREATE FUNCTION gutscheine.verkauf_storniert(g_id bigint) RETURNS boolean LANGUAGE sql STABLE
  AS $$ SELECT EXISTS (SELECT 1 FROM gutscheine.storno WHERE gutschein_id = g_id AND einloesung_id IS NULL) $$;

-- Summe der wirksamen, also nicht stornierten Einlösungen
CREATE FUNCTION gutscheine.wirksam_eingeloest(g_id bigint) RETURNS bigint LANGUAGE sql STABLE
  AS $$ SELECT coalesce(sum(e.betrag_cent), 0) FROM gutscheine.einloesung e
        WHERE e.gutschein_id = g_id AND NOT EXISTS (SELECT 1 FROM gutscheine.storno s WHERE s.einloesung_id = e.id) $$;

CREATE FUNCTION gutscheine.naechste_nr(g_id bigint) RETURNS integer LANGUAGE sql STABLE
  AS $$ SELECT 1 + greatest((SELECT coalesce(max(lfd_nr), 0) FROM gutscheine.einloesung WHERE gutschein_id = g_id),
                            (SELECT coalesce(max(lfd_nr), 0) FROM gutscheine.storno     WHERE gutschein_id = g_id)) $$;

CREATE FUNCTION gutscheine.gutschein_pruefen() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  frueher integer;
  aktiv   integer;
BEGIN
  PERFORM gutscheine.nur_aktueller_stand();
  IF NEW.ausgabedatum > gutscheine.heute() THEN
    RAISE EXCEPTION 'Ausgabedatum liegt in der Zukunft' USING ERRCODE = 'GU003';
  END IF;
  SELECT count(*), count(*) FILTER (WHERE NOT gutscheine.verkauf_storniert(id)) INTO frueher, aktiv
    FROM gutscheine.gutschein WHERE nummer_norm = gutscheine.norm(NEW.nummer);
  IF aktiv > 0 THEN
    RAISE EXCEPTION 'Gutscheinnummer ist vergeben' USING ERRCODE = 'GU012';
  END IF;
  IF NEW.ersetzt_id IS NOT NULL AND (NEW.erfasst_rolle <> 'verwaltung' OR NOT gutscheine.verkauf_storniert(NEW.ersetzt_id)) THEN
    RAISE EXCEPTION 'Korrektur nur nach Storno und nur in der Verwaltung' USING ERRCODE = 'GU011';
  END IF;
  NEW.fassung := frueher + 1;   -- zwei gleichzeitige Verkäufe bekommen dieselbe Zahl: einer scheitert an UNIQUE
  RETURN NEW;
END $$;

CREATE FUNCTION gutscheine.einloesung_buchen() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  g       gutscheine.gutschein%ROWTYPE;
  rest    bigint;
  frueher integer;
  aktiv   integer;
BEGIN
  PERFORM gutscheine.nur_aktueller_stand();
  SELECT * INTO g FROM gutscheine.gutschein WHERE id = NEW.gutschein_id FOR UPDATE;   -- Parallelzugriffe warten hier
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gutschein fehlt' USING ERRCODE = 'GU004';
  END IF;
  IF gutscheine.verkauf_storniert(g.id) THEN
    RAISE EXCEPTION 'Gutschein ist storniert' USING ERRCODE = 'GU006';
  END IF;
  rest := g.ausgangswert_cent - gutscheine.wirksam_eingeloest(g.id);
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
  SELECT count(*), count(*) FILTER (WHERE NOT EXISTS (SELECT 1 FROM gutscheine.storno s WHERE s.einloesung_id = e.id)) INTO frueher, aktiv
    FROM gutscheine.einloesung e WHERE e.gutschein_id = g.id AND e.rechnungsnummer = NEW.rechnungsnummer;
  IF aktiv > 0 THEN
    RAISE EXCEPTION 'Kassenbeleg wurde für diesen Gutschein schon verwendet' USING ERRCODE = 'GU010';
  END IF;
  IF NEW.ersetzt_id IS NOT NULL AND (NEW.erfasst_rolle <> 'verwaltung' OR NOT EXISTS (SELECT 1 FROM gutscheine.storno WHERE einloesung_id = NEW.ersetzt_id)) THEN
    RAISE EXCEPTION 'Korrektur nur nach Storno und nur in der Verwaltung' USING ERRCODE = 'GU011';
  END IF;
  NEW.beleg_fassung := frueher + 1;
  NEW.lfd_nr := gutscheine.naechste_nr(g.id);
  NEW.restwert_nach_cent := rest - NEW.betrag_cent;
  RETURN NEW;
END $$;

CREATE FUNCTION gutscheine.storno_buchen() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  g       gutscheine.gutschein%ROWTYPE;
  e       gutscheine.einloesung%ROWTYPE;
  wirksam bigint;
BEGIN
  PERFORM gutscheine.nur_aktueller_stand();
  SELECT * INTO g FROM gutscheine.gutschein WHERE id = NEW.gutschein_id FOR UPDATE;   -- dieselbe Sperre wie beim Einlösen
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Gutschein fehlt' USING ERRCODE = 'GU004';
  END IF;
  IF gutscheine.verkauf_storniert(g.id) THEN
    RAISE EXCEPTION 'Buchung ist schon storniert' USING ERRCODE = 'GU007';
  END IF;
  wirksam := gutscheine.wirksam_eingeloest(g.id);
  IF NEW.einloesung_id IS NULL THEN
    IF wirksam > 0 THEN
      RAISE EXCEPTION 'Gutschein hat noch wirksame Einlösungen' USING ERRCODE = 'GU008';
    END IF;
    NEW.betrag_cent := g.ausgangswert_cent;
    NEW.restwert_nach_cent := 0;
  ELSE
    SELECT * INTO e FROM gutscheine.einloesung WHERE id = NEW.einloesung_id AND gutschein_id = g.id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Einlösung fehlt' USING ERRCODE = 'GU004';
    END IF;
    IF EXISTS (SELECT 1 FROM gutscheine.storno WHERE einloesung_id = e.id) THEN
      RAISE EXCEPTION 'Buchung ist schon storniert' USING ERRCODE = 'GU007';
    END IF;
    NEW.betrag_cent := e.betrag_cent;
    NEW.restwert_nach_cent := g.ausgangswert_cent - (wirksam - e.betrag_cent);
  END IF;
  NEW.lfd_nr := gutscheine.naechste_nr(g.id);
  RETURN NEW;
END $$;

CREATE FUNCTION gutscheine.unveraenderlich() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Gespeicherte Buchungen sind unveränderlich' USING ERRCODE = 'GU009';
END $$;

CREATE TRIGGER gutschein_pruefen BEFORE INSERT ON gutscheine.gutschein  FOR EACH ROW EXECUTE FUNCTION gutscheine.gutschein_pruefen();
CREATE TRIGGER einloesung_buchen BEFORE INSERT ON gutscheine.einloesung FOR EACH ROW EXECUTE FUNCTION gutscheine.einloesung_buchen();
CREATE TRIGGER storno_buchen     BEFORE INSERT ON gutscheine.storno     FOR EACH ROW EXECUTE FUNCTION gutscheine.storno_buchen();
CREATE TRIGGER gutschein_fest    BEFORE UPDATE OR DELETE ON gutscheine.gutschein  FOR EACH ROW EXECUTE FUNCTION gutscheine.unveraenderlich();
CREATE TRIGGER einloesung_fest   BEFORE UPDATE OR DELETE ON gutscheine.einloesung FOR EACH ROW EXECUTE FUNCTION gutscheine.unveraenderlich();
CREATE TRIGGER storno_fest       BEFORE UPDATE OR DELETE ON gutscheine.storno     FOR EACH ROW EXECUTE FUNCTION gutscheine.unveraenderlich();
CREATE TRIGGER gutschein_leeren  BEFORE TRUNCATE ON gutscheine.gutschein  FOR EACH STATEMENT EXECUTE FUNCTION gutscheine.unveraenderlich();
CREATE TRIGGER einloesung_leeren BEFORE TRUNCATE ON gutscheine.einloesung FOR EACH STATEMENT EXECUTE FUNCTION gutscheine.unveraenderlich();
CREATE TRIGGER storno_leeren     BEFORE TRUNCATE ON gutscheine.storno     FOR EACH STATEMENT EXECUTE FUNCTION gutscheine.unveraenderlich();

-- Stand je Gutschein: Grundlage der Kennzahlen und der Kontrolle beim Zurückspielen einer Sicherung
CREATE VIEW gutscheine.stand AS
  SELECT g.id, g.ausgangswert_cent AS wert_cent, v.id IS NOT NULL AS storniert, coalesce(w.summe, 0) AS eingeloest_cent
  FROM gutscheine.gutschein g
  LEFT JOIN gutscheine.storno v ON v.gutschein_id = g.id AND v.einloesung_id IS NULL
  LEFT JOIN (SELECT e.gutschein_id, sum(e.betrag_cent) AS summe
             FROM gutscheine.einloesung e LEFT JOIN gutscheine.storno s ON s.einloesung_id = e.id
             WHERE s.id IS NULL GROUP BY e.gutschein_id) w ON w.gutschein_id = g.id;

CREATE VIEW gutscheine.kennzahlen AS
  SELECT coalesce(sum(wert_cent) FILTER (WHERE NOT storniert), 0)::float8                   AS "ausgegebenCent",
         coalesce(sum(eingeloest_cent) FILTER (WHERE NOT storniert), 0)::float8             AS "eingeloestCent",
         coalesce(sum(wert_cent - eingeloest_cent) FILTER (WHERE NOT storniert), 0)::float8 AS "offenCent",
         count(*) FILTER (WHERE NOT storniert)::int                                 AS anzahl,
         count(*) FILTER (WHERE NOT storniert AND wert_cent > eingeloest_cent)::int AS "mitRestwert",
         count(*) FILTER (WHERE NOT storniert AND wert_cent = eingeloest_cent)::int AS vollstaendig,
         count(*) FILTER (WHERE storniert)::int                                     AS "stornierteVerkaeufe",
         coalesce(sum(wert_cent) FILTER (WHERE storniert), 0)::float8               AS "stornierteVerkaeufeCent",
         (SELECT count(*) FROM gutscheine.storno WHERE einloesung_id IS NOT NULL)::int AS "stornierteEinloesungen",
         (SELECT coalesce(sum(betrag_cent), 0) FROM gutscheine.storno WHERE einloesung_id IS NOT NULL)::float8 AS "stornierteEinloesungenCent"
  FROM gutscheine.stand;

-- Anmeldeversuche (Schutz gegen Durchprobieren): nur ein verschlüsselter Geräte-Hash; Fehlversuche werden nach
-- 24 Stunden gelöscht, gelungene Anmeldungen nach 14 Tagen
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

-- Rechte der Anwendung: lesen und anfügen, sonst nichts. id, lfd_nr, fassung, restwert, Stornobetrag und erfasst_am
-- kann sie nicht vorgeben.
GRANT USAGE ON SCHEMA gutscheine TO gutscheine_app;
GRANT SELECT ON ALL TABLES IN SCHEMA gutscheine TO gutscheine_app;
GRANT INSERT (nummer, herkunft, ausgabedatum, ausgangswert_cent, vorgang, erfasst_rolle, ersetzt_id) ON gutscheine.gutschein TO gutscheine_app;
GRANT INSERT (gutschein_id, einloesedatum, rechnungsnummer, betrag_cent, vorgang, erfasst_rolle, ersetzt_id) ON gutscheine.einloesung TO gutscheine_app;
GRANT INSERT (gutschein_id, einloesung_id, grund, vorgang, erfasst_rolle) ON gutscheine.storno TO gutscheine_app;
GRANT INSERT (geraet, rolle, erfolg) ON gutscheine.anmeldeversuch TO gutscheine_app;
GRANT DELETE ON gutscheine.anmeldeversuch TO gutscheine_app;
GRANT INSERT (ziel, gutscheine, pruefsumme) ON gutscheine.sicherung TO gutscheine_app;

INSERT INTO gutscheine.meta (schluessel, wert) VALUES ('schema_version', '2');
