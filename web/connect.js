// RoadDeck : page /connect. Lit /api/connect (server/connect.js) : QR code, adresse à taper, autres adresses.
// Les textes reçus du serveur ne sont insérés qu'en textContent (sauf le SVG du QR code, produit par le serveur).
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && 'ontouchend' in document)) document.body.classList.add('is-ios');
  else if (/Android/.test(ua)) document.body.classList.add('is-android');

  // Adresses à proposer, de la plus simple à taper à la plus sûre
  function choices(c) {
    var out = [];
    var bare = function (u) { return String(u || '').replace(/^https?:\/\//, '').replace(/\/$/, ''); };
    if (c.go && c.go.enabled && c.go.ok) out.push({ tag: 'Partout', text: bare(c.go.url), url: c.go.url, note: 'trouve ce PC automatiquement (Internet requis)' });
    if (c.mdns && c.mdns.ok && c.nameUrl) out.push({ tag: 'Sur ce Wi-Fi', text: bare(c.nameUrl), url: c.nameUrl, note: c.mdns.heard ? 'iPhone, iPad, Android 12+' : 'si la box laisse passer le multicast', weak: !c.mdns.heard });
    out.push({ tag: 'Adresse directe', text: bare(c.ipUrl), url: c.ipUrl, note: 'marche toujours sur ce réseau' });
    return out;
  }

  function render(c) {
    // ?vue=telephone : affichage du téléphone (aperçu depuis le PC)
    var local = !!c.local && !/[?&]vue=telephone\b/.test(location.search);
    $('heroPc').classList.toggle('hidden', !local);
    $('heroPhone').classList.toggle('hidden', local);
    $('openHere').textContent = local ? 'Ouvrir sur ce PC' : 'Ouvrir l’écran de bord';
    if (c.qr && c.qr.svg) { var img = new Image(); img.alt = 'QR code : ' + c.qr.text; img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(c.qr.svg); $('qr').textContent = ''; $('qr').appendChild(img); }
    var list = choices(c);
    // adresse principale : la plus courte qui a de bonnes chances de marcher
    var main = list.filter(function (x) { return !x.weak; })[0] || list[list.length - 1];
    $('addrMain').textContent = main.text;
    $('copyMain').onclick = function () {
      var b = $('copyMain');
      var done = function () { b.textContent = 'Copié'; setTimeout(function () { b.textContent = 'Copier'; }, 1600); };
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(main.text).then(done, function () {});
      else { var t = document.createElement('textarea'); t.value = main.text; document.body.appendChild(t); t.select(); try { document.execCommand('copy'); done(); } catch (e) {} t.remove(); }
    };
    var alt = $('addrAlt');
    alt.textContent = '';
    list.forEach(function (x) {
      if (x === main) return;
      var li = document.createElement('li');
      var tag = document.createElement('span'); tag.className = 'tag'; tag.textContent = x.tag;
      var code = document.createElement('code'); code.textContent = x.text;
      var note = document.createElement('span'); note.textContent = x.note;
      li.appendChild(tag); li.appendChild(code); li.appendChild(note);
      alt.appendChild(li);
    });
    if (c.httpsUrl) $('httpsLink').href = c.httpsUrl; else $('httpsBox').classList.add('hidden');
    var other = $('other');
    other.textContent = '';
    (c.addresses || []).forEach(function (a) {
      var li = document.createElement('li');
      var code = document.createElement('code'); code.textContent = a.url;
      li.appendChild(code); li.appendChild(document.createTextNode(' (' + a.iface + ')'));
      other.appendChild(li);
    });
    $('otherTitle').classList.toggle('hidden', !(c.addresses && c.addresses.length > 1));
    $('foot').textContent = 'RoadDeck ' + (c.version || '') + (c.go && c.go.enabled ? ' · ce PC apparaît sur roaddeck.digi-nord.eu/go sous le nom ' + c.go.name : '');
  }

  function load() {
    fetch('/api/connect', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(render).catch(function () {
      $('addrMain').textContent = location.host;
    });
  }
  load();
  setInterval(load, 15000); // le lien /go devient disponible quelques secondes après le démarrage
})();
