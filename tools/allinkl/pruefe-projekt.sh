#!/bin/bash
# Prüft den eingecheckten Stand: nichts Privates, keine Zugangsdaten, alle PHP-, JavaScript- und JSON-Dateien lesbar.
set -u; fehler=0; melde() { echo "FEHLER $1"; fehler=1; }

privat=$(git ls-files | grep -iE '^(private-reference|_deploy|\.claude)/|(^|/)inc/(config|abholmonitor-(config|data|login))\.php$|(^|/)konfiguration\.php$|\.(xlsx|xlsm|xls|pem|key|p12|sql\.gz)$|(^|/)\.env|gutscheine-.*\.json$')
[ -z "$privat" ] || melde "private Dateien im Projekt: $privat"

# Schlüssel, Verbindungsadressen mit Passwort, Zugangsschlüssel bekannter Dienste – gemeldet wird nur die Datei, nie der Inhalt
geheim=$(git grep -lIE -e '-----BEGIN [A-Z ]*PRIVATE KEY' -e '(postgres(ql)?|mysql|ftps?)://[^:/ <$"'"'"'`]+:[^@/ <$"'"'"'`]{6,}@[a-z0-9.-]+\.[a-z]{2,}' -e '(npg_|ghp_|gho_|github_pat_|vercel_blob_rw_|sk-ant-)[A-Za-z0-9_]{12,}' -- . ':!tools/allinkl/pruefe-projekt.sh')
[ -z "$geheim" ] || melde "mögliche Zugangsdaten in: $geheim"

while IFS= read -r -d '' f; do php -l "$f" > /tmp/php-l 2>&1 || { melde "$f"; cat /tmp/php-l; }; done < <(git ls-files -z '*.php')
while IFS= read -r -d '' f; do
  # als Modul prüfen, wenn es eines ist; klassische Seitenskripte als Skript
  if [[ $f == *.mjs ]] || grep -qE '^(import|export) ' "$f"; then cp "$f" /tmp/pruef.mjs; node --check /tmp/pruef.mjs || melde "$f"; else cp "$f" /tmp/pruef.cjs; node --check /tmp/pruef.cjs || melde "$f"; fi
done < <(git ls-files -z '*.js' '*.mjs')
while IFS= read -r -d '' f; do node -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$f" || melde "$f"; done < <(git ls-files -z '*.json')

[ $fehler = 0 ] && echo "In Ordnung: $(git ls-files | wc -l | tr -d ' ') Dateien."
exit $fehler
