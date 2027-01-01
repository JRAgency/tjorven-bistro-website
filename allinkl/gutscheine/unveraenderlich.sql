-- Zusätzlicher Schutz, wenn der Hoster Trigger erlaubt: Gespeicherte Buchungen lassen sich weder ändern noch löschen,
-- auch nicht versehentlich in phpMyAdmin. werkzeuge/einrichten.php versucht es und meldet, ob es geklappt hat.

CREATE TRIGGER gutschein_nicht_aendern  BEFORE UPDATE ON gutschein  FOR EACH ROW SIGNAL SQLSTATE 'GU009' SET MESSAGE_TEXT = 'Gespeicherte Buchungen sind unveraenderlich';
CREATE TRIGGER gutschein_nicht_loeschen BEFORE DELETE ON gutschein  FOR EACH ROW SIGNAL SQLSTATE 'GU009' SET MESSAGE_TEXT = 'Gespeicherte Buchungen sind unveraenderlich';
CREATE TRIGGER einloesung_nicht_aendern  BEFORE UPDATE ON einloesung FOR EACH ROW SIGNAL SQLSTATE 'GU009' SET MESSAGE_TEXT = 'Gespeicherte Buchungen sind unveraenderlich';
CREATE TRIGGER einloesung_nicht_loeschen BEFORE DELETE ON einloesung FOR EACH ROW SIGNAL SQLSTATE 'GU009' SET MESSAGE_TEXT = 'Gespeicherte Buchungen sind unveraenderlich';
CREATE TRIGGER storno_nicht_aendern  BEFORE UPDATE ON storno     FOR EACH ROW SIGNAL SQLSTATE 'GU009' SET MESSAGE_TEXT = 'Gespeicherte Buchungen sind unveraenderlich';
CREATE TRIGGER storno_nicht_loeschen BEFORE DELETE ON storno     FOR EACH ROW SIGNAL SQLSTATE 'GU009' SET MESSAGE_TEXT = 'Gespeicherte Buchungen sind unveraenderlich';
