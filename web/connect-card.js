// RoadDeck : encart « Connecter le téléphone » (QR code + adresse) sur l'accueil, quand l'appli est ouverte SUR LE PC.
// Données : /api/connect (server/connect.js). Masquable (mémorisé) ; un petit bouton QR permet de le rouvrir.
(function () {
  'use strict';
  if (!window.fetch) return;
  var KEY = 'rd.connectCard';
  var card = null, fab = null, data = null;

  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function bare(u) { return String(u || '').replace(/^https?:\/\//, '').replace(/\/$/, ''); }
  function mainAddress(c) {
    if (c.go && c.go.enabled && c.go.ok) return { text: bare(c.go.url), sub: 'ou ' + bare(c.ipUrl) };
    if (c.mdns && c.mdns.ok && c.mdns.heard && c.nameUrl) return { text: bare(c.nameUrl), sub: 'ou ' + bare(c.ipUrl) };
    return { text: bare(c.ipUrl), sub: '' };
  }
  function hidden() { try { return localStorage.getItem(KEY) === '0'; } catch (e) { return false; } }
  function setHidden(h) { try { localStorage.setItem(KEY, h ? '0' : '1'); } catch (e) {} show(); }

  function build() {
    card = el('aside', 'rd-cc');
    card.setAttribute('aria-label', 'Connecter le téléphone');
    var head = el('div', 'rd-cc-head');
    head.appendChild(el('b', null, 'Connecter le téléphone'));
    var close = el('button', 'rd-cc-x');
    close.type = 'button';
    close.setAttribute('aria-label', 'Masquer');
    close.innerHTML = '<svg viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>';
    close.onclick = function () { setHidden(true); };
    head.appendChild(close);
    card.appendChild(head);
    card.appendChild(el('div', 'rd-cc-qr'));
    card.appendChild(el('div', 'rd-cc-hint', 'Même Wi-Fi, appareil photo du téléphone, ou tapez :'));
    card.appendChild(el('code', 'rd-cc-addr'));
    card.appendChild(el('div', 'rd-cc-sub'));
    var help = el('a', 'rd-cc-help', 'Aide à la connexion');
    help.href = '/connect';
    help.target = '_blank';
    card.appendChild(help);
    fab = el('button', 'rd-cc-fab');
    fab.type = 'button';
    fab.title = 'Connecter le téléphone (QR code)';
    fab.setAttribute('aria-label', fab.title);
    fab.innerHTML = '<svg viewBox="0 0 24 24"><path d="M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4z"/><path d="M14 14h2.5v2.5H14zM17.5 17.5H20V20h-2.5zM14 18.5h1.5M18.5 14H20"/></svg>';
    fab.onclick = function () { setHidden(false); };
    document.body.appendChild(card);
    document.body.appendChild(fab);
  }

  function show() {
    if (!data || !data.local) return;
    if (!card) build();
    // en <img> : les styles des pictogrammes de l'appli (svg { stroke... }) ne touchent pas le QR code
    var qr = card.querySelector('.rd-cc-qr');
    if (data.qr && data.qr.svg && qr.dataset.text !== data.qr.text) {
      qr.dataset.text = data.qr.text;
      qr.innerHTML = '';
      var img = el('img');
      img.alt = 'QR code : ' + data.qr.text;
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(data.qr.svg);
      qr.appendChild(img);
    }
    var a = mainAddress(data);
    card.querySelector('.rd-cc-addr').textContent = a.text;
    card.querySelector('.rd-cc-sub').textContent = a.sub;
    var h = hidden();
    card.classList.toggle('rd-cc-off', h);
    fab.classList.toggle('rd-cc-off', !h);
  }

  function load() {
    fetch('/api/connect', { cache: 'no-store' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (c) {
      if (c) { data = c; show(); }
    }).catch(function () {});
  }
  load();
  setInterval(load, 30000);
})();
