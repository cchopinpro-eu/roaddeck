// RoadDeck : section « Classement VTC ». Lit GET /v1/leaderboard de l'API (data-api de la section).
// Repli « Classement bientôt disponible » si l'API ne répond pas. Les données reçues ne sont jamais injectées en HTML
// (textContent seulement).
(function () {
  'use strict';
  var root = document.getElementById('classement');
  if (!root || !window.fetch) return;
  var api = (root.getAttribute('data-api') || '').replace(/\/+$/, '');
  var tabs = root.querySelectorAll('.lb-tabs button');
  var table = root.querySelector('.lb-table');
  var tbody = root.querySelector('tbody');
  var empty = root.querySelector('.lb-empty');
  var meta = root.querySelector('.lb-meta');
  var cache = {};
  var current = 'week';
  var seq = 0;

  var euros = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR' });
  var dec1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
  var dec2 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  var dayFmt = new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  var EMPTY_TXT = {
    day: 'Aucune journée partagée aujourd’hui pour l’instant.',
    week: 'Aucune journée partagée ces 7 derniers jours.',
    all: 'Aucune journée partagée pour l’instant.'
  };

  function num(v) { return typeof v === 'number' && isFinite(v); }
  function fmtDay(d) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || '');
    return m ? dayFmt.format(new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]))) : '';
  }
  function cell(tr, text, cls) {
    var td = document.createElement('td');
    td.textContent = text;
    if (cls) td.className = cls;
    tr.appendChild(td);
    return td;
  }

  function showFallback(text) {
    table.hidden = true;
    empty.hidden = false;
    empty.textContent = text;
    meta.textContent = '';
  }

  function render(period, data) {
    var list = data && Array.isArray(data.entries) ? data.entries : [];
    tbody.textContent = '';
    if (!list.length) { showFallback(EMPTY_TXT[period]); return; }
    list.slice(0, 20).forEach(function (e, i) {
      var tr = document.createElement('tr');
      var rank = num(e.rank) ? e.rank : i + 1;
      if (rank <= 3) tr.className = 'top' + rank;
      cell(tr, String(rank), 'rk');
      var name = document.createElement('td');
      name.className = 'ps';
      name.textContent = String(e.pseudo || '').slice(0, 20);
      tr.appendChild(name);
      cell(tr, num(e.net) ? euros.format(e.net) : '', 'num net');
      cell(tr, num(e.rides) ? String(e.rides) : '', 'num');
      cell(tr, num(e.rating) ? dec2.format(e.rating) + ' ★' : '–', 'num');
      cell(tr, num(e.km) ? dec1.format(e.km) : '', 'num opt');
      cell(tr, fmtDay(e.day), 'opt');
      tbody.appendChild(tr);
    });
    empty.hidden = true;
    table.hidden = false;
    meta.textContent = list.length + (list.length > 1 ? ' joueurs' : ' joueur') + ' · une journée par joueur, la meilleure';
  }

  function load(period) {
    current = period;
    for (var i = 0; i < tabs.length; i++) tabs[i].setAttribute('aria-pressed', tabs[i].getAttribute('data-period') === period ? 'true' : 'false');
    var hit = cache[period];
    if (hit && Date.now() - hit.at < 60000) { render(period, hit.data); return; }
    if (!api) { showFallback('Classement bientôt disponible.'); return; }
    var my = ++seq;
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, 6000);
    root.setAttribute('aria-busy', 'true');
    fetch(api + '/v1/leaderboard?period=' + encodeURIComponent(period) + '&limit=20', {
      credentials: 'omit', referrerPolicy: 'no-referrer', signal: ctrl ? ctrl.signal : undefined
    })
      .then(function (r) { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(function (data) {
        if (my !== seq) return;
        cache[period] = { at: Date.now(), data: data };
        render(period, data);
      })
      .catch(function () { if (my === seq) showFallback('Classement bientôt disponible.'); })
      .then(function () { clearTimeout(timer); if (my === seq) root.removeAttribute('aria-busy'); });
  }

  for (var i = 0; i < tabs.length; i++) {
    tabs[i].addEventListener('click', function (ev) { load(ev.currentTarget.getAttribute('data-period')); });
  }

  // chargement quand la section approche de l'écran (pas d'appel à l'API pour qui ne descend pas jusque-là)
  if ('IntersectionObserver' in window) {
    var io = new IntersectionObserver(function (entries) {
      if (entries.some(function (e) { return e.isIntersecting; })) { io.disconnect(); load(current); }
    }, { rootMargin: '400px 0px' });
    io.observe(root);
  } else {
    load(current);
  }
})();
