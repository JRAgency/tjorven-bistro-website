#!/bin/bash
# Testserver für die automatischen Prüfungen: MariaDB 10.6.28 und Apache mit PHP, Ordner wie auf ALL-INKL. Nur Testpasswörter.
#   bash tools/allinkl/testserver.sh <PHP-Version> mit|ohne      (Trigger erlaubt oder nicht)
set -euo pipefail
K=/tmp/gutscheine/konto; STAND=$(git rev-parse HEAD); mkdir -p "$K/intern/staende"
openssl req -x509 -newkey rsa:2048 -nodes -keyout /tmp/gutscheine/tls.key -out /tmp/gutscheine/tls.pem -days 2 -subj /CN=localhost -addext 'subjectAltName=DNS:localhost,IP:127.0.0.1' 2>/dev/null

docker run -d --name db --network host -e MARIADB_ROOT_PASSWORD=nur-test mariadb:10.6.28 $([ "$2" = ohne ] && echo --log-bin) > /dev/null
cat > /tmp/gutscheine/Dockerfile <<D
FROM php:$1-apache
RUN docker-php-ext-install pdo_mysql && a2enmod rewrite headers ssl && printf 'display_errors=0\n' > /usr/local/etc/php/conf.d/test.ini
RUN printf 'ServerName localhost\nListen 8470\n<VirtualHost *:8470>\nSSLEngine on\nSSLCertificateFile /tls/tls.pem\nSSLCertificateKeyFile /tls/tls.key\nDocumentRoot /konto/web\n</VirtualHost>\n<Directory /konto>\nOptions FollowSymLinks MultiViews Indexes\nAllowOverride All\nRequire all granted\n</Directory>\n' > /etc/apache2/sites-enabled/000-default.conf && : > /etc/apache2/ports.conf
D
docker build -q -t web /tmp/gutscheine > /dev/null

node tools/allinkl/paket.mjs "$STAND" "$K/intern/staende/$STAND"
ln -s "intern/staende/$STAND/web" "$K/web"
printf 'Require all denied\n' > "$K/intern/.htaccess"
config() { echo "<?php return ['umgebung' => 'test', 'datenbank' => ['server' => '127.0.0.1', 'name' => '$1', 'benutzer' => '$1', 'passwort' => 'nur-test']];"; }
config eins > "$K/intern/konfiguration.php"; config zwei > "$K/zweite.php"

for _ in $(seq 60); do docker exec db mariadb -h127.0.0.1 -uroot -pnur-test -e 'SELECT 1' > /dev/null 2>&1 && break; sleep 1; done
for d in eins zwei; do docker exec db mariadb -h127.0.0.1 -uroot -pnur-test -e "CREATE DATABASE $d; CREATE USER $d@'%' IDENTIFIED BY 'nur-test'; GRANT ALL ON $d.* TO $d@'%';"; done

docker run -d --name web --network host -v "$K:/konto" -v "$PWD:/projekt:ro" -v /tmp/gutscheine:/tls:ro web > /dev/null
docker exec web chown -R www-data:www-data /konto
werkzeug() { docker exec -u www-data -e PW_M=test-mitarbeiter -e PW_V=test-verwaltung -w "/konto/intern/staende/$STAND" web php "$@"; }
werkzeug werkzeuge/voraussetzungen.php
werkzeug werkzeuge/einrichten.php --umgebung test
werkzeug werkzeuge/einrichten.php --umgebung test --konfiguration /konto/zweite.php
werkzeug -r 'namespace Gutscheine; require "werkzeuge/gemeinsam.php"; $k = gespeicherteKonfiguration(); $k["passwort"] = ["mitarbeiter" => passwortHash(getenv("PW_M")), "verwaltung" => passwortHash(getenv("PW_V"))]; schreibeKonfiguration($k);'
for _ in $(seq 20); do curl -sk -o /dev/null https://localhost:8470/gutscheine/ && break; sleep 1; done
curl -sk https://localhost:8470/api/gutscheine/sitzung/; echo
