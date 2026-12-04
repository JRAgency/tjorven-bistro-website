/* ============================================================
   BETRIEBSURLAUB – zeitgesteuerter Hinweis
   ------------------------------------------------------------
   • Startseite: Pop-up beim Aufruf (muss aktiv geschlossen werden,
     erscheint pro Browser-Sitzung nur einmal).
   • Alle Seiten: dezenter Hinweis bei den Öffnungszeiten (Fußzeile,
     Startseite, Kontakt, Über uns, Instagram-Seite).
   • Beides schaltet sich am Zeitpunkt „bis“ von selbst ab – danach
     zeigt die Website wieder nur die regulären Öffnungszeiten.
     Nichts muss entfernt oder neu hochgeladen werden.

   NEUER BETRIEBSURLAUB: nur den Block EINSTELLUNGEN ändern.
     1. kennung  – neuer, eindeutiger Name (z. B. 'betriebsurlaub-2027-08'),
                   damit das Pop-up auch Besuchern wieder erscheint, die
                   das alte in derselben Sitzung geschlossen hatten.
     2. ab       – ab wann Pop-up und Hinweise erscheinen; '' = sofort.
     3. bis      – erster Tag, an dem wieder geöffnet ist, 00:00 Uhr
                   deutscher Zeit, MIT Zeitzone:
                   Winterzeit +01:00 (Ende Okt. bis Ende März),
                   Sommerzeit +02:00 (Ende März bis Ende Okt.).
     4. Texte    – *…* = grün-kursiv betont, [[…]] = Zeitraum (Sand),
                   {{…}} = Wiedereröffnung (Grün).
   Danach diese Datei hochladen und in allen Seiten die Versionsangabe
   „?v=…“ bei betriebsurlaub.js/.css erhöhen (sonst kann ein Browser
   noch einige Tage die alte Fassung aus dem Zwischenspeicher nehmen).

   Keine externen Dienste, kein Tracking, keine Cookies. Gespeichert
   wird nur im Sitzungsspeicher des Browsers, dass das Pop-up
   geschlossen wurde (siehe Datenschutzerklärung).
   ============================================================ */
(function () {
  'use strict';

  var EINSTELLUNGEN = {
    kennung: 'betriebsurlaub-2027-01',
    ab:  '',
    bis: '2027-01-25T00:00:00+01:00',

    /* Pop-up – Text von Tjorven, wörtlich */
    titel: 'Wir machen *Pause!*',
    zeilen: [
      'Vom [[11.–24.01.2027]] gehen wir in den Betriebsurlaub.',
      'Ab dem {{25.01.2027}} freuen wir uns wie gewohnt auf euch!'
    ],
    gruss: 'Tjorven & Anton',
    knopf: 'Schließen',

    /* Hinweis bei den Öffnungszeiten */
    hinweis: {
      titel: 'Betriebsurlaub',
      zeitraum: '11.–24.01.2027',
      danach: 'Ab dem 25.01.2027 wieder wie gewohnt geöffnet.'
    }
  };

  var SPEICHER = 'tjorven-betriebsurlaub';
  var E = EINSTELLUNGEN;

  /* ---- Zeitsteuerung -------------------------------------------------- */
  function zeitpunkt(text) {
    if (!text) return null;
    var t = Date.parse(text);
    return isNaN(t) ? NaN : t;
  }
  function istAktiv() {
    var jetzt = Date.now();
    var ab = zeitpunkt(E.ab), bis = zeitpunkt(E.bis);
    /* Fehlerhafte Angabe → lieber nichts zeigen als falsch */
    if (typeof bis !== 'number' || isNaN(bis) || (ab !== null && isNaN(ab))) return false;
    return jetzt < bis && (ab === null || jetzt >= ab);
  }
  if (!istAktiv()) return;

  /* ---- Hilfen ----------------------------------------------------------- */
  function el(tag, klasse, text) {
    var e = document.createElement(tag);
    if (klasse) e.className = klasse;
    if (text != null) e.textContent = text;
    return e;
  }
  /* Text mit Markierungen *…* / [[…]] / {{…}} → Knoten (ohne innerHTML) */
  function mitBetonung(ziel, text) {
    var muster = /\*([^*]+)\*|\[\[(.+?)\]\]|\{\{(.+?)\}\}/g, pos = 0, m;
    while ((m = muster.exec(text))) {
      if (m.index > pos) ziel.appendChild(document.createTextNode(text.slice(pos, m.index)));
      if (m[1]) ziel.appendChild(el('em', null, m[1]));
      else if (m[2]) ziel.appendChild(el('span', 'urlaub__betont urlaub__betont--zeitraum', m[2]));
      else ziel.appendChild(el('span', 'urlaub__betont urlaub__betont--wieder', m[3]));
      pos = muster.lastIndex;
    }
    if (pos < text.length) ziel.appendChild(document.createTextNode(text.slice(pos)));
    return ziel;
  }

  /* ---- Hinweise bei den Öffnungszeiten ------------------------------------
     Die Seiten markieren ihre Öffnungszeiten mit <!-- oeffnungszeiten:NAME -->
     … <!-- /oeffnungszeiten:NAME --> (erzeugt von tools/oeffnungszeiten-website.mjs).
     Der Hinweis wird direkt hinter der Endmarkierung eingefügt – die Seiten
     selbst bleiben unverändert. */
  function hinweisFuer(stelle) {
    var h = E.hinweis, n;
    switch (stelle) {
      case 'kopfkasten':   /* Kasten im Kopfbereich der Startseite */
        n = el('div', 'urlaub-hinweis urlaub-hinweis--kasten');
        n.appendChild(el('span', 'urlaub-hinweis__titel', h.titel));
        n.appendChild(el('span', 'urlaub-hinweis__zeit', h.zeitraum));
        return n;
      case 'tabelle':      /* Öffnungszeiten-Tabelle der Startseite */
      case 'kontakt':      /* Kontaktseite */
        n = el('div', 'urlaub-hinweis urlaub-hinweis--block urlaub-hinweis--' + stelle);
        var zeile = el('span', 'urlaub-hinweis__kopf');
        zeile.appendChild(el('strong', 'urlaub-hinweis__titel', h.titel));
        zeile.appendChild(document.createTextNode(' '));
        zeile.appendChild(el('span', 'urlaub-hinweis__zeit', h.zeitraum));
        n.appendChild(zeile);
        n.appendChild(el('span', 'urlaub-hinweis__danach', h.danach));
        return n;
      case 'fusszeile':    /* Fußzeile aller Seiten (dunkel) */
        return el('p', 'urlaub-hinweis urlaub-hinweis--fuss', h.titel + ': ' + h.zeitraum);
      case 'instagram':    /* Linkseite fürs Instagram-Profil */
        return el('span', 'urlaub-hinweis urlaub-hinweis--zeile', h.titel + ': ' + h.zeitraum);
      case 'satz':         /* Satz „Wir sind täglich für dich da …“ auf „Über uns“ (dunkel) */
        return el('span', 'urlaub-hinweis urlaub-hinweis--satz', h.titel + ' ' + h.zeitraum + ' – ' + h.danach);
    }
    return null;
  }
  function hinweiseEinfuegen() {
    var gang = document.createTreeWalker(document.body, NodeFilter.SHOW_COMMENT, null), enden = [], m;
    while (gang.nextNode()) {
      m = /^\s*\/oeffnungszeiten:([a-z]+)\s*$/.exec(gang.currentNode.nodeValue);
      if (m) enden.push({ knoten: gang.currentNode, stelle: m[1] });
    }
    enden.forEach(function (e) {
      var n = hinweisFuer(e.stelle);
      if (n && e.knoten.parentNode) e.knoten.parentNode.insertBefore(n, e.knoten.nextSibling);
    });
  }

  /* ---- Pop-up (nur Startseite) --------------------------------------------- */
  function popupOeffnen() {
    if (!document.body.classList.contains('page-start')) return;
    var geschlossen = false;
    try { geschlossen = sessionStorage.getItem(SPEICHER) === E.kennung; } catch (e) { /* Speicher gesperrt → jedes Mal zeigen */ }
    if (geschlossen) return;
    /* <dialog> gibt es in allen aktuellen Browsern (Safari ab 15.4). Ältere
       Browser bekommen kein Pop-up – die Hinweise bei den Öffnungszeiten bleiben. */
    if (typeof HTMLDialogElement !== 'function' || typeof HTMLDialogElement.prototype.showModal !== 'function') return;

    var d = el('dialog', 'urlaub');
    d.setAttribute('aria-labelledby', 'urlaub-titel');
    d.setAttribute('aria-describedby', 'urlaub-text');

    var karte = el('div', 'urlaub__karte');
    var deko1 = el('span', 'urlaub__deko urlaub__deko--1'), deko2 = el('span', 'urlaub__deko urlaub__deko--2');
    deko1.setAttribute('aria-hidden', 'true'); deko2.setAttribute('aria-hidden', 'true');
    karte.appendChild(deko1); karte.appendChild(deko2);

    var x = el('button', 'urlaub__x');
    x.type = 'button';
    x.setAttribute('aria-label', 'Hinweis schließen');
    x.innerHTML = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true" focusable="false"><path d="M6 6l12 12M18 6L6 18"/></svg>';

    var logo = el('img', 'urlaub__logo');
    logo.src = '/images/tjorven-logo-gruen.png';
    logo.alt = 'Tjorven Bistro';
    logo.width = 500; logo.height = 364;
    logo.decoding = 'async';

    var linie = el('span', 'urlaub__linie'); linie.setAttribute('aria-hidden', 'true');

    var titel = mitBetonung(el('h2', 'urlaub__titel'), E.titel);
    titel.id = 'urlaub-titel';
    titel.tabIndex = -1;

    var text = el('div', 'urlaub__text');
    text.id = 'urlaub-text';
    E.zeilen.forEach(function (z) { text.appendChild(mitBetonung(el('p'), z)); });

    var gruss = el('p', 'urlaub__gruss', E.gruss);

    var knopf = el('button', 'btn btn--primary btn--lg urlaub__knopf', E.knopf);
    knopf.type = 'button';

    [logo, linie, titel, text, gruss, knopf].forEach(function (n) { karte.appendChild(n); });
    karte.appendChild(x);   /* zuletzt im DOM, aber oben rechts platziert: Tab-Reihenfolge Text → „Schließen“ → X */
    d.appendChild(karte);

    var vorher = document.activeElement;
    function schliessen() { if (d.open) d.close(); }
    x.addEventListener('click', schliessen);
    knopf.addEventListener('click', schliessen);
    /* Esc bzw. „Zurück“ auf Android schließt ebenfalls (bewusste Bedienung, Barrierefreiheit).
       Ein Klick auf den abgedunkelten Hintergrund schließt NICHT (Standard von showModal). */
    d.addEventListener('close', function () {
      try { sessionStorage.setItem(SPEICHER, E.kennung); } catch (e) { /* ohne Speicher: nur diese Seite */ }
      document.documentElement.classList.remove('urlaub-offen');
      if (d.parentNode) d.parentNode.removeChild(d);
      if (vorher && vorher !== document.body && typeof vorher.focus === 'function') vorher.focus();
    });

    document.body.appendChild(d);
    d.showModal();
    document.documentElement.classList.add('urlaub-offen');
    /* Fokus auf die Überschrift: Screenreader lesen Titel und Text vor,
       Tab führt danach zu „Schließen“ und zum X. */
    try { titel.focus({ preventScroll: true }); } catch (e) { titel.focus(); }
  }

  function start() {
    hinweiseEinfuegen();
    popupOeffnen();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start);
  else start();
})();
