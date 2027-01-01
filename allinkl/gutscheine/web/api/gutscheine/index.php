<?php
// Einziger Einstieg der Schnittstelle. Das Programm selbst liegt außerhalb des öffentlichen Ordners.
// PHP merkt sich, wohin die Verknüpfung „web“ beim ersten Aufruf zeigte. Deshalb hier bei jedem Aufruf selbst nachsehen,
// welcher Stand freigegeben ist – sonst liefe nach einer Veröffentlichung das alte Programm weiter.
$konto = dirname(__DIR__, 6);
$ziel = is_link("$konto/web") ? readlink("$konto/web") : false;
require ($ziel ? dirname("$konto/$ziel") : dirname(__DIR__, 3)) . '/server/api.php';
