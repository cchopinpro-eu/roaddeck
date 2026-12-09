/* RoadDeck — packs « radars », « carnet », « livreur » et « autoecole » côté appli (sans dépendance).
   Serveur : server/extras.js (messages WebSocket { t: 'radars' | 'carnet' | 'livreur' | 'autoecole' | 'rdx-say' |
   'rdx-sound' | 'rdx-off' }, API /api/<pack>/...). Docs : docs/radars.md, carnet.md, livreur.md, autoecole.md.
   Les vues et les boutons du dock sont ajoutés ici ([data-go], .view-<pack>) : web/modules.js les masque quand un
   pack est coupé. Voix : say() de web/app.js (muette quand la voix du PC parle déjà), en direct seulement.
   Rendu plat : ni ombre, ni halo, ni flou. */
'use strict';

(function () {
  const PACKS = ['livreur', 'autoecole', 'radars', 'carnet'];
  const LABEL = { radars: 'Radars', carnet: 'Carnet', livreur: 'Livreur', autoecole: 'Auto-école' };
  const TITLE = { radars: 'Radars et alertes', carnet: 'Carnet de bord', livreur: 'RoadDeck Colis', autoecole: 'Auto-école' };
  const ICON = { radars: 'radar', carnet: 'book', livreur: 'box', autoecole: 'school' };
  const COLOR = { radars: 'c-radio', carnet: 'c-fuel', livreur: 'c-job', autoecole: 'c-clock' };
  const SVG = {
    box: '<path d="M3.5 7.5L12 3.5l8.5 4v9L12 20.5l-8.5-4z"/><path d="M3.5 7.5L12 11.5l8.5-4M12 11.5v9"/><path d="M7.8 5.5l8.4 4"/>',
    radar: '<rect x="3.5" y="5" width="11" height="8" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M14.5 7.5l5-1.8v6.6l-5-1.8"/><path d="M9 13v7.5M5.5 20.5h7"/>',
    book: '<path d="M5 17.5V6.5a2 2 0 0 1 2-2h11v13"/><path d="M5 17.5a2 2 0 0 0 2 2h11v-4H7a2 2 0 0 0-2 2z"/><path d="M9 8.5h5"/>',
    school: '<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.6v4.1c1.5 1.4 3.4 2.1 5.5 2.1s4-.7 5.5-2.1v-4.1"/><path d="M21.5 9.5v5"/>',
    download: '<path d="M12 4v10.5M7.5 10L12 14.5 16.5 10"/><path d="M5 19.5h14"/>',
  };
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = (v) => `${(Math.round((+v || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
  const n1 = (v) => (Math.round((+v || 0) * 10) / 10).toFixed(1).replace('.', ',');
  const km = (m) => (!Number.isFinite(m) ? '--' : m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)} m` : `${n1(m / 1000)} km`);
  const dur = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`; };
  const mmss = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const hm = (iso) => { const d = new Date(iso); return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; };
  // heure du jeu (minutes depuis minuit, champ gt) si connue, sinon heure réelle : comme l'en-tête de l'appli
  const gameHm = (a) => { if (!(a && Number.isFinite(a.gt))) return hm(a && a.at); const m = Math.floor(a.gt) % 1440; return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; };
  const DAYS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  const dayLbl = (iso) => { const d = new Date(iso); const t = new Date(); const y = new Date(Date.now() - 86400000); return d.toDateString() === t.toDateString() ? 'Aujourd’hui' : d.toDateString() === y.toDateString() ? 'Hier' : `${DAYS[d.getDay()]} ${d.getDate()}/${d.getMonth() + 1}`; };
  const ico = (n) => `<svg aria-hidden="true"><use href="#i-${n}"/></svg>`;
  const packOn = (id) => (window.RDModules ? window.RDModules.on(id) : true);
  const toastMsg = (t) => { if (typeof toast === 'function') toast(t); };
  const isLocal = () => typeof VOICE !== 'undefined' && VOICE.local;
  const V = {};          // dernière vue de chaque pack
  let S = null;          // dernier état du camion (message « state »)
  const UI = {};         // état local de l'interface (onglets, filtres, formulaires)

  // ---------------------------------------------------------------- mise en place (dock, vues, icônes)
  function inject() {
    const defs = document.querySelector('svg defs');
    if (defs) for (const [k, d] of Object.entries(SVG)) {
      if (document.getElementById(`i-${k}`)) continue;
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'symbol');
      s.setAttribute('id', `i-${k}`); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = d;
      defs.appendChild(s);
    }
    try { if (typeof TITLES === 'object' && TITLES) for (const id of PACKS) TITLES[id] = TITLE[id]; } catch {}
    const dock = el('dock');
    if (dock) {
      for (const id of PACKS) {
        if (dock.querySelector(`[data-go="${id}"]`)) continue;
        const b = document.createElement('button');
        b.dataset.go = id; b.dataset.pack = id; b.setAttribute('aria-label', LABEL[id]);
        b.innerHTML = `${ico(ICON[id])}<span>${LABEL[id]}</span><i class="dock-live hidden" id="rdxDot-${id}"></i>`;
        dock.appendChild(b);
      }
    }
    const views = document.querySelector('main.views') || document.querySelector('.views');
    if (views) for (const id of PACKS) {
      if (views.querySelector(`.view-${id}`)) continue;
      const s = document.createElement('section');
      s.className = `view view-${id} rdx-view`; s.dataset.view = id; s.dataset.pack = id;
      s.innerHTML = `<div class="rdx-wrap" id="rdx-${id}"></div>`;
      views.appendChild(s);
    }
    if (!el('rdxAlert')) {
      const a = document.createElement('div');
      a.id = 'rdxAlert'; a.className = 'rdx-alert hidden'; a.setAttribute('role', 'status'); a.dataset.pack = 'radars';
      document.body.appendChild(a);
    }
    for (const id of PACKS) { const w = el(`rdx-${id}`); if (w) w.addEventListener('click', (e) => onClick(id, e)); }
    // vue mémorisée (rd.view) restituée par app.js avant que nos vues existent : on la rouvre
    const want = (location.hash || '').slice(1) || (() => { try { return localStorage.getItem('rd.view'); } catch { return ''; } })();
    if (PACKS.includes(want) && packOn(want) && typeof go === 'function') setTimeout(() => go(want), 0);
    for (const id of PACKS) if (packOn(id)) fetchView(id);
    setInterval(() => { for (const id of PACKS) if (document.body.dataset.view === id) render(id); }, 1000);
  }

  async function fetchView(id) {
    try { const r = await fetch(`/api/${id}`); if (r.ok) onMsg(await r.json()); } catch {}
  }
  async function act(id, path, body) {
    try {
      const r = await fetch(`/api/${id}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      const j = await r.json().catch(() => ({}));
      if (j && j.view) onMsg(j.view);
      if (!r.ok && j && j.error) toastMsg(j.error);
      return j;
    } catch { toastMsg('Serveur RoadDeck injoignable'); return null; }
  }

  // ---------------------------------------------------------------- sons (WebAudio, si la voix du PC ne les joue pas)
  let AC = null;
  function tone(f, t0, d, amp) {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; } }
    if (AC.state === 'suspended') AC.resume().catch(() => {});
    const o = AC.createOscillator(), g = AC.createGain();
    o.type = 'sine'; o.frequency.value = f;
    const t = AC.currentTime + t0;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(AC.destination); o.start(t); o.stop(t + d + 0.05);
  }
  const pcPlays = () => typeof VOICE !== 'undefined' && VOICE.pc && VOICE.pc.on && VOICE.pc.available && (VOICE.local || !VOICE.also);
  function sound(name) {
    if (pcPlays() || (typeof VOICE !== 'undefined' && !VOICE.on)) return;
    if (name === 'radar') for (const t of [0, 0.16, 0.32]) tone(1568, t, 0.12, 0.16);
    else if (name === 'alerte') { tone(880, 0, 0.22, 0.18); tone(659, 0.24, 0.32, 0.18); }
    else if (name === 'colis') { tone(784, 0, 0.5, 0.12); tone(1175, 0.14, 0.7, 0.1); }
    else if (name === 'scan') tone(2794, 0, 0.11, 0.12);
    else if (name === 'carton') { tone(96, 0, 0.25, 0.3); tone(180, 0, 0.08, 0.15); }
    else if (name === 'portes' || name === 'claque') { tone(140, 0, 0.18, 0.25); tone(90, 0.03, 0.25, 0.2); }
  }

  // ---------------------------------------------------------------- messages
  function onMsg(m) {
    if (!m || !m.t) return;
    if (m.t === 'state') { S = m; return; }
    if (m.t === 'rdx-say') { if (m.live && packOn(m.pack) && typeof say === 'function') say(m.text, m.urgent); return; }
    if (m.t === 'rdx-sound') { if (m.live && packOn(m.pack)) sound(m.name); return; }
    if (m.t === 'rdx-off') { delete V[m.pack]; render(m.pack); return; }
    if (!PACKS.includes(m.t)) return;
    const prev = V[m.t];
    V[m.t] = m;
    if (m.t === 'radars') banner(m, prev);
    if (m.t === 'livreur' && m.offer) UI.offerExp = Date.now() + m.offer.expiresIn;
    dots();
    if (document.body.dataset.view === m.t) render(m.t);
  }
  // pastilles du dock : tournée ou séance en cours
  function dots() {
    const L = V.livreur, A = V.autoecole;
    const set = (id, on) => { const d = el(`rdxDot-${id}`); if (d) d.classList.toggle('hidden', !on); };
    set('livreur', !!(L && (L.phase === 'offer' || L.tour)));
    set('autoecole', !!(A && A.session));
    set('radars', !!(V.radars && (V.radars.next || V.radars.speeding)));
  }
  // bandeau d'alerte (toutes les vues) : radar devant, excès, dernière alerte pendant 6 s
  let bannerTimer = 0;
  function banner(v, prev) {
    const b = el('rdxAlert');
    if (!b || !packOn('radars')) return;
    // mode démo : pas de bandeau (il recouvrirait le haut de la page pour une conduite simulée)
    if (v.live === false) { clearTimeout(bannerTimer); b.classList.add('hidden'); return; }
    let txt = '', lvl = 'warn';
    if (v.next) { txt = `Radar à ${km(v.next.d)}${v.next.lim ? ` · ${v.next.lim} km/h` : ''}`; lvl = v.speeding ? 'danger' : 'warn'; }
    else if (v.speeding && v.alert) { txt = v.alert.text; lvl = 'danger'; }
    else if (v.alert && (!prev || !prev.alert || prev.alert.at !== v.alert.at) && Date.now() - v.alert.at < 8000) {
      txt = v.alert.text; lvl = v.alert.level || 'warn';
      clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => { if (!(V.radars && (V.radars.next || V.radars.speeding))) b.classList.add('hidden'); }, 6000);
    } else if (!b.classList.contains('hidden') && (v.next == null && !v.speeding) && prev && (prev.next || prev.speeding)) { b.classList.add('hidden'); return; }
    if (!txt) return;
    b.className = `rdx-alert ${lvl}`;
    b.innerHTML = `${v.next ? ico('radar') : ''}<span>${esc(txt)}</span>`;
  }

  // ---------------------------------------------------------------- actions (clics)
  function onClick(id, e) {
    const b = e.target.closest('[data-a]');
    if (!b) return;
    const a = b.dataset.a;
    if (id === 'radars') {
      if (a === 'report') act('radars', 'report', { bothWays: !!(el('rdxBoth') && el('rdxBoth').checked) }).then((j) => { if (j && j.ok) toastMsg('Radar enregistré à votre position'); });
      else if (a === 'remove') { if (UI.armDel === b.dataset.id) { UI.armDel = null; act('radars', 'remove', { id: b.dataset.id }); } else { UI.armDel = b.dataset.id; render('radars'); } }
      else if (a === 'set') { const k = b.dataset.k; act('radars', 'settings', { [k]: !(V.radars && V.radars.settings[k]) }); }
      else if (a === 'seuil') act('radars', 'settings', { seuil: Math.max(0, Math.min(30, ((V.radars && V.radars.settings.seuil) || 0) + +b.dataset.d)) });
      else if (a === 'station') act('radars', 'station').then((j) => { if (j && j.ok) { toastMsg('Guidage vers la station-service'); if (typeof go === 'function') go('nav'); } });
    } else if (id === 'carnet') {
      if (a === 'filter') { UI.filter = b.dataset.f; if (UI.more) loadEntries(); else render('carnet'); }
      else if (a === 'more') { UI.more = true; loadEntries(); }
      else if (a === 'price') { const i = el('rdxPrice'); if (i) act('carnet', 'settings', { prixLitre: i.value }).then((j) => { if (j && j.ok) toastMsg('Prix du litre enregistré'); }); }
    } else if (id === 'livreur') {
      const L = V.livreur || {};
      if (a === 'service') act('livreur', 'service', { on: !L.on });
      else if (a === 'accept') act('livreur', 'accept', { id: L.offer && L.offer.id });
      else if (a === 'decline') act('livreur', 'decline', { id: L.offer && L.offer.id });
      else if (a === 'guide') act('livreur', 'guide').then((j) => { if (j && j.ok && typeof go === 'function') go('nav'); });
      else if (a === 'nav') { if (typeof go === 'function') go('nav'); }
      else if (a === 'request') act('livreur', 'request', b.dataset.kind ? { kind: b.dataset.kind } : {});
      else if (a === 'cancel') {
        if (Date.now() - (UI.cancelArm || 0) > 3000) { UI.cancelArm = Date.now(); b.textContent = 'Confirmer l’annulation'; b.classList.add('armed'); return; }
        UI.cancelArm = 0; act('livreur', 'cancel');
      }
    } else if (id === 'autoecole') {
      if (a === 'lecon') act('autoecole', 'lecon');
      else if (a === 'examen') act('autoecole', 'examen').then((j) => { if (j && j.ok) toastMsg(`Parcours d’examen : ${km(j.length)}`); });
      else if (a === 'freinage') act('autoecole', 'freinage').then((j) => { if (j && j.ok) toastMsg('Exercice prêt : il sera demandé au-dessus de 40 km/h'); });
      else if (a === 'fermer') act('autoecole', 'fermer');
      else if (a === 'nav') { if (typeof go === 'function') go('nav'); }
      else if (a === 'stop') {
        if (Date.now() - (UI.stopArm || 0) > 3000) { UI.stopArm = Date.now(); b.textContent = 'Confirmer l’arrêt'; b.classList.add('armed'); return; }
        UI.stopArm = 0; act('autoecole', 'stop');
      }
    }
  }

  // ---------------------------------------------------------------- rendu
  function render(id) {
    const w = el(`rdx-${id}`);
    if (!w) return;
    const v = V[id];
    let html;
    if (!packOn(id)) html = '';
    else if (!v) html = '<div class="rdx-empty">Chargement…</div>';
    else html = id === 'radars' ? radarsHtml(v) : id === 'carnet' ? carnetHtml(v) : id === 'livreur' ? livreurHtml(v) : autoecoleHtml(v);
    if (html !== w._html) {
      // préserve la saisie en cours (prix du litre) et le défilement
      const focus = document.activeElement && w.contains(document.activeElement) && document.activeElement.id;
      const keep = focus ? document.activeElement.value : null;
      const scrolls = [...w.querySelectorAll('[data-scroll]')].map((n) => [n.dataset.scroll, n.scrollTop]);
      w.innerHTML = html;
      w._html = html;
      for (const [k, t] of scrolls) { const n = w.querySelector(`[data-scroll="${k}"]`); if (n) n.scrollTop = t; }
      if (focus && el(focus)) { el(focus).value = keep; el(focus).focus(); }
    }
  }
  const head = (icon, color, title, extra = '') => `<div class="panel-title"><span class="app-ico ${color}" aria-hidden="true">${ico(icon)}</span>${title}<span class="grow"></span>${extra}</div>`;
  const toggleRow = (k, label, on, sub) => `<button class="rdx-toggle" data-a="set" data-k="${k}" role="switch" aria-checked="${on ? 'true' : 'false'}"><span><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span><span class="switch" aria-checked="${on ? 'true' : 'false'}"><i></i></span></button>`;

  // ---------------------------------------------------------------- radars
  function radarsHtml(v) {
    const st = v.settings || {};
    const spd = S ? Math.round(S.speedKmh || 0) : 0, lim = S ? S.limitKmh || 0 : 0;
    const over = lim > 0 && spd > lim + (st.seuil || 0);
    const nx = v.next;
    const main = nx
      ? `<div class="rdx-radar-next ${v.speeding ? 'danger' : ''}"><div class="lbl">Radar devant</div><b>${km(nx.d)}</b><span>${nx.lim ? `Limité à ${nx.lim} km/h` : 'Limite inconnue'}</span></div>`
      : `<div class="rdx-radar-next calm"><div class="lbl">Radars</div><b>${v.count ? 'Rien devant' : 'Aucun radar connu'}</b><span>${v.count ? `${v.count} radar${v.count > 1 ? 's' : ''} sur cette carte · alerte à 400 m dans le sens de la marche` : 'Les données de carte n’en contiennent pas : signalez-les en roulant'}</span></div>`;
    const recent = (v.recent || []).slice(0, 6).map((a) => `<div class="rdx-line ${esc(a.level || '')}"><i></i><span>${esc(a.text)}</span><small>${gameHm(a)}</small></div>`).join('') || '<div class="rdx-muted">Aucune alerte pour l’instant. Bonne route !</div>';
    const station = v.station ? `<div class="rdx-box warn"><b>Carburant bas</b><span>Station la plus proche : ${km(v.station.dist)}${v.station.city ? `, ${esc(v.station.city)}` : ''}</span><button class="btn" data-a="station">${ico('fuel')}Guider vers la station</button></div>` : '';
    const list = (v.radars || []).map((r) => `<div class="rdx-line"><i class="rdx-dot"></i><span>${r.d != null ? km(r.d) : ''}${r.lim ? ` · ${r.lim} km/h` : ''} · ${r.hd == null ? 'deux sens' : 'un sens'}<small> ajouté ${dayLbl(r.added).toLowerCase()}</small></span><button class="btn ghost-btn ${UI.armDel === r.id ? 'armed' : ''}" data-a="remove" data-id="${esc(r.id)}">${UI.armDel === r.id ? 'Confirmer' : 'Retirer'}</button></div>`).join('') || '<div class="rdx-muted">Aucun radar enregistré.</div>';
    const s = v.stats || {};
    return `<div class="rdx-grid">
      <div class="rdx-col">
        <div class="panel rdx-panel">${head('radar', 'c-radio', 'Radars et alertes')}
          ${main}
          <div class="rdx-speed ${over ? 'over' : ''}"><div><div class="lbl">Vitesse</div><b>${spd}</b><small>km/h</small></div><div class="rdx-sign">${lim || '–'}</div><div><div class="lbl">Seuil d’alerte</div><b>+${st.seuil || 0}</b><small>km/h</small></div></div>
          <button class="btn primary big wide rdx-report" data-a="report">${ico('radar')}Radar ici</button>
          <label class="rdx-check"><input type="checkbox" id="rdxBoth"${UI.both ? ' checked' : ''}> Radar dans les deux sens de circulation</label>
        </div>
        ${station}
        <div class="panel rdx-panel">${head('clock', 'c-clock', 'Alertes récentes')}${recent}</div>
      </div>
      <div class="rdx-col">
        <div class="panel rdx-panel">${head('voice', 'c-nav', 'Réglages')}
          <div class="rdx-seuil"><span><b>Seuil d’excès de vitesse</b><small>alerte au-delà de la limite + ${st.seuil || 0} km/h</small></span><button class="btn icon" data-a="seuil" data-d="-1" aria-label="Moins">${ico('minus')}</button><b class="rdx-seuil-v">${st.seuil || 0}</b><button class="btn icon" data-a="seuil" data-d="1" aria-label="Plus">${ico('plus')}</button></div>
          ${toggleRow('voix', 'Voix', st.voix, 'annonces parlées')}${toggleRow('son', 'Sons', st.son, 'bips d’alerte')}
          ${toggleRow('radars', 'Radars', st.radars, 'alerte à 400 m')}${toggleRow('limite', 'Changement de limitation', st.limite)}
          ${toggleRow('carburant', 'Carburant bas', st.carburant, 'avec la station la plus proche')}${toggleRow('pause', 'Pause', st.pause, 'repos obligatoire du jeu')}
          ${toggleRow('degats', 'Dégâts importants', st.degats)}${toggleRow('feux', 'Feux éteints la nuit', st.feux)}
        </div>
        <div class="panel rdx-panel">${head('flag', 'c-drive', `Radars connus <small>${v.count || 0}</small>`)}
          <div class="rdx-kpis"><div><b>${s.radarPasses || 0}</b><small>passages</small></div><div><b>${s.flashed || 0}</b><small>flashé${(s.flashed || 0) > 1 ? 's' : ''}</small></div><div><b>${s.infractions || 0}</b><small>infraction${(s.infractions || 0) > 1 ? 's' : ''}</small></div></div>
          <div class="rdx-list" data-scroll="radars">${list}</div>
        </div>
      </div>
    </div>`;
  }

  // ---------------------------------------------------------------- carnet
  const TYPES = { trajet: 'Trajet', livraison: 'Livraison', vtc: 'Course VTC', tournee: 'Tournée', examen: 'Examen', lecon: 'Leçon', plein: 'Plein', infraction: 'Infraction', choc: 'Choc', amende: 'Amende' };
  const FILTERS = [['', 'Tout'], ['trajet', 'Trajets'], ['livraison', 'Livraisons'], ['vtc', 'VTC'], ['tournee', 'Tournées'], ['plein', 'Pleins'], ['infraction', 'Infractions'], ['examen', 'Auto-école']];
  async function loadEntries() {
    try { const r = await fetch(`/api/carnet/entries?limit=500${UI.filter ? `&type=${UI.filter}` : ''}`); const j = await r.json(); UI.entries = j.entries || []; render('carnet'); } catch {}
  }
  function entryHtml(e) {
    const t = TYPES[e.type] || e.type;
    let main = '', sub = '', right = '';
    if (e.type === 'trajet') { main = `${e.from || '?'} → ${e.to || '?'}`; sub = `${dur(e.durS)} · moy. ${Math.round(e.avgKmh || 0)} km/h · max ${e.maxKmh || 0} km/h${e.l100 ? ` · ${n1(e.l100)} L/100` : ''}`; right = `${n1(e.km)} km`; }
    else if (e.type === 'livraison') { main = `${e.cargo || 'Cargaison'} · ${e.to || ''}`; sub = `${e.from || ''}${e.damage ? ` · dégâts ${n1(e.damage)} %` : ''}${e.status === 'interrompue' ? ' · interrompue' : ''}`; right = e.income ? eur(e.income) : '–'; }
    else if (e.type === 'vtc') { main = `${e.from || ''} → ${e.to || ''}`; sub = `${e.client || ''}${e.stars ? ` · ${e.stars} ★` : ''}${e.status === 'annulée' ? ' · annulée' : ''}`; right = eur(e.income); }
    else if (e.type === 'tournee') { main = `${e.label || ''}`; sub = `${e.from || ''} · ${n1(e.km)} km${e.stars ? ` · ${n1(e.stars)} ★` : ''}`; right = eur(e.income); }
    else if (e.type === 'plein') { main = `${n1(e.litres)} L`; sub = e.place || ''; right = e.cost ? `−${eur(e.cost)}` : ''; }
    else if (e.type === 'examen' || e.type === 'lecon') { main = e.label || ''; sub = `${n1(e.km)} km · ${dur(e.durS)}`; right = e.result || ''; }
    else { main = e.label || t; sub = e.place || ''; right = e.amount ? `−${eur(e.amount)}` : ''; }
    return `<div class="rdx-entry t-${esc(e.type)}"><span class="rdx-tag">${esc(t)}</span><div class="rdx-entry-m"><b>${esc(main)}</b><small>${esc(dayLbl(e.at))} ${hm(e.at)}${sub ? ` · ${esc(sub)}` : ''}</small></div><span class="rdx-entry-r">${esc(right)}</span></div>`;
  }
  // largeur utile des graphiques : celle de la page carnet (le texte du SVG n'est jamais étiré)
  function chartW() { const el = document.getElementById('rdx-carnet'); const w = el && el.clientWidth ? el.clientWidth : 0; return w ? Math.max(260, Math.min(900, Math.round((w > 900 ? w / 2 : w) - 44))) : 560; }
  function barsSvg(days) {
    const W = chartW(), H = 150, pad = 22, n = days.length, bw = (W - 8) / n;
    const max = Math.max(10, ...days.map((d) => d.km));
    const top = Math.ceil(max / 10) * 10;
    let g = '';
    for (const f of [0.5, 1]) { const y = H - pad - (H - pad - 12) * f; g += `<line x1="0" x2="${W}" y1="${y}" y2="${y}" class="grid"/><text x="0" y="${y - 3}" class="ax">${Math.round(top * f)} km</text>`; }
    days.forEach((d, i) => {
      const h = ((H - pad - 12) * d.km) / top;
      const x = 4 + i * bw + bw * 0.18, w = bw * 0.64;
      const today = i === n - 1;
      if (d.km > 0) g += `<rect x="${x.toFixed(1)}" y="${(H - pad - h).toFixed(1)}" width="${w.toFixed(1)}" height="${Math.max(2, h).toFixed(1)}" rx="3" class="${today ? 'bar today' : 'bar'}"><title>${d.key} : ${n1(d.km)} km</title></rect>`;
      if (i % 2 === (n - 1) % 2) { const dd = new Date(d.key + 'T12:00:00'); g += `<text x="${(x + w / 2).toFixed(1)}" y="${H - 5}" class="ax mid">${today ? 'auj.' : `${dd.getDate()}/${dd.getMonth() + 1}`}</text>`; }
    });
    return `<svg class="rdx-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Kilomètres par jour">${g}</svg>`;
  }
  function consSvg(list) {
    if (list.length < 2) return '<div class="rdx-muted">Il faut au moins deux trajets pour tracer la consommation.</div>';
    const W = chartW(), H = 130, pad = 18;
    const vals = list.map((c) => c.l100);
    const lo = Math.floor(Math.min(...vals) * 0.9), hi = Math.ceil(Math.max(...vals) * 1.1) || 1;
    const X = (i) => 6 + (i * (W - 12)) / (list.length - 1), Y = (v) => H - pad - ((H - pad - 10) * (v - lo)) / Math.max(1, hi - lo);
    const pts = list.map((c, i) => `${X(i).toFixed(1)},${Y(c.l100).toFixed(1)}`).join(' ');
    const avg = vals.reduce((s, v) => s + v, 0) / vals.length;
    let g = `<line x1="0" x2="${W}" y1="${Y(avg).toFixed(1)}" y2="${Y(avg).toFixed(1)}" class="grid dash"/><text x="${W}" y="${(Y(avg) - 4).toFixed(1)}" class="ax end">moyenne ${n1(avg)} L/100</text>`;
    g += `<polyline points="${pts}" class="line"/>`;
    list.forEach((c, i) => { g += `<circle cx="${X(i).toFixed(1)}" cy="${Y(c.l100).toFixed(1)}" r="3.2" class="pt"><title>${n1(c.l100)} L/100 km (${n1(c.km)} km)</title></circle>`; });
    g += `<text x="0" y="${H - 3}" class="ax">${lo} L/100</text>`;
    return `<svg class="rdx-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Consommation des derniers trajets">${g}</svg>`;
  }
  function aggHtml(lbl, a) {
    return `<div class="panel rdx-agg"><div class="lbl">${lbl}</div><b>${n1(a.km)} <small>km</small></b><div class="rdx-agg-f"><span>${dur(a.durS)}</span><span>${a.trips} trajet${a.trips > 1 ? 's' : ''}</span><span>${a.l100 ? `${n1(a.l100)} L/100` : '– L/100'}</span>${a.income ? `<span>${eur(a.income)}</span>` : ''}</div></div>`;
  }
  function carnetHtml(v) {
    const list = UI.more && UI.entries ? UI.entries : (v.recent || []).filter((e) => !UI.filter || e.type === UI.filter || (UI.filter === 'examen' && e.type === 'lecon') || (UI.filter === 'infraction' && (e.type === 'choc' || e.type === 'amende')));
    const T = v.trip;
    const live = T ? `<div class="rdx-trip"><span class="rdx-live-dot"></span><div><div class="lbl">Trajet en cours${T.from ? ` · depuis ${esc(T.from)}` : ''}</div><b>${n1(T.km)} km · ${dur(T.durS)}</b></div><small>max ${T.maxKmh} km/h${T.fuelL ? ` · ${n1(T.fuelL)} L` : ''}</small></div>` : '';
    const tot = v.total || {};
    return `<div class="rdx-carnet">
      <div class="rdx-aggs">${aggHtml('Aujourd’hui', v.today || {})}${aggHtml('Cette semaine', v.week || {})}${aggHtml('Total', tot)}</div>
      <div class="rdx-grid">
        <div class="rdx-col">
          ${live}
          <div class="panel rdx-panel">${head('route', 'c-nav', 'Kilomètres par jour', '<small>14 derniers jours</small>')}${barsSvg(v.days || [])}</div>
          <div class="panel rdx-panel">${head('fuel', 'c-fuel', 'Consommation', '<small>20 derniers trajets</small>')}${consSvg(v.cons || [])}</div>
          <div class="panel rdx-panel">${head('coin', 'c-drive', 'Totaux')}
            <div class="rdx-kpis four"><div><b>${tot.deliveries || 0}</b><small>livraisons</small></div><div><b>${tot.rides || 0}</b><small>courses VTC</small></div><div><b>${tot.tours || 0}</b><small>tournées</small></div><div><b>${tot.refuels || 0}</b><small>pleins</small></div>
            <div><b>${n1(tot.fuelL)}</b><small>litres consommés</small></div><div><b>${Math.round(tot.maxKmh || 0)}</b><small>km/h max</small></div><div><b>${tot.infractions || 0}</b><small>infractions</small></div><div><b>${eur(tot.income)}</b><small>revenus</small></div></div>
            <div class="rdx-price"><label for="rdxPrice">Prix du litre (pleins)</label><input id="rdxPrice" inputmode="decimal" value="${esc(String((v.settings || {}).prixLitre ?? '').replace('.', ','))}"><span>€</span><button class="btn" data-a="price">Enregistrer</button></div>
          </div>
        </div>
        <div class="rdx-col">
          <div class="panel rdx-panel rdx-journal">${head('book', 'c-fuel', 'Journal', `<a class="btn ghost-btn" href="/api/carnet/export.csv" download>${ico('download')}Export CSV</a>`)}
            <div class="rdx-filters">${FILTERS.map(([f, l]) => `<button class="chip ${UI.filter === f || (!UI.filter && !f) ? 'on' : 'ghost'}" data-a="filter" data-f="${f}">${l}</button>`).join('')}</div>
            <div class="rdx-entries" data-scroll="journal">${list.map(entryHtml).join('') || '<div class="rdx-muted">Rien pour l’instant : le carnet se remplit tout seul quand vous roulez (en direct).</div>'}
            ${!UI.more && v.count > (v.recent || []).length ? `<button class="btn ghost-btn wide" data-a="more">Tout afficher (${v.count})</button>` : ''}</div>
          </div>
        </div>
      </div>
    </div>`;
  }

  // ---------------------------------------------------------------- livreur
  const KCLS = { urgent: 'k-urgent', fragile: 'k-fragile', standard: '' };
  const kchip = (p) => `<span class="rdx-k ${KCLS[p.kind] || ''}">${esc(p.kindLabel || p.kind)}</span>`;
  function parcelRow(p, cur) {
    const st = p.state === 'delivered' ? `<span class="rdx-ok">${p.lateMin ? `${p.lateMin} min de retard` : 'Livré'}${p.stars ? ` · ${p.stars} ★` : ''}</span>` : p.state === 'absent' ? '<span class="rdx-muted">Absent · avis de passage</span>' : `<span>${esc(p.slotLabel || '')}</span>`;
    return `<div class="rdx-parcel ${p.state} ${cur ? 'cur' : ''}"><span class="rdx-num">${p.n}</span><div class="rdx-parcel-m"><b>${esc(p.to)}</b><small>${esc(p.item)} · ${n1(p.weightKg)} kg${p.damage ? ` · <em>abîmé ${p.damage} %</em>` : ''}</small></div>${kchip(p)}<div class="rdx-parcel-r">${st}<small>${eur(p.earned || p.pay)}</small></div></div>`;
  }
  function livreurHtml(v) {
    const c = v.career || {};
    const frac = c.next ? Math.min(1, (c.xp - c.from) / (c.next.xp - c.from)) : 1;
    const today = v.today || {};
    const T = v.totals || {};
    let stage = '';
    if (v.phase === 'offline' || v.phase === 'idle') {
      const on = v.phase === 'idle';
      stage = `<div class="rdx-idle"><div class="vtc-ring ${on ? 'on' : 'off'}">${on ? '<i></i><i></i>' : ''}${ico('box')}</div><h2>${on ? 'En attente d’une tournée…' : 'Vous êtes hors service'}</h2>
        <p>${on ? 'Une tournée va vous être proposée : plusieurs colis, des créneaux horaires, parfois de l’urgent ou du fragile.' : 'Prenez votre service pour recevoir des tournées de livraison en Île-de-France : chargement au dépôt, puis guidage automatique d’arrêt en arrêt.'}</p>
        <p class="rdx-muted">À chaque arrêt : moins de 30 m, à l’arrêt, feux de détresse allumés${v.hazardKnown === false ? ' (télémétrie sans feux de détresse : 5 s d’arrêt suffisent)' : ''}.</p>
        ${on ? '' : '<button class="btn primary lg" data-a="service">Prendre mon service</button>'}
        ${on && isLocal() ? '<div class="vtc-test"><span class="lbl">Test</span><button class="btn ghost-btn" data-a="request">Tournée</button><button class="btn ghost-btn" data-a="request" data-kind="urgent">Urgent</button><button class="btn ghost-btn" data-a="request" data-kind="fragile">Fragile</button></div>' : ''}</div>`;
    } else if (v.phase === 'offer' && v.offer) {
      const o = v.offer;
      const left = Math.max(0, (UI.offerExp || 0) - Date.now());
      stage = `<div class="rdx-offer"><div class="rdx-offer-h"><span class="vtc-step pickup">Nouvelle tournée</span><span class="grow"></span><b>${Math.ceil(left / 1000)} s</b></div>
        <div class="vtc-in-bar"><i style="width:${Math.round((left / o.ttl) * 100)}%"></i></div>
        <div class="rdx-offer-b"><div><div class="rdx-price-big">${eur(o.estimate)}</div><small>${o.parcels.length} colis · ${km(o.lengthM)} de tournée · dépôt à ${km(o.approachM)}</small><div class="rdx-depot">${ico('pin')}<span><small>Dépôt</small><b>${esc(o.depot.name)}</b></span></div></div>
        <div class="rdx-parcels">${o.parcels.map((p) => parcelRow(p)).join('')}</div></div>
        <div class="rdx-btns"><button class="btn vtc-decline" data-a="decline">Refuser</button><button class="btn primary vtc-accept" data-a="accept">Accepter</button></div></div>`;
    } else if ((v.phase === 'loading' || v.phase === 'route') && v.tour) {
      const t = v.tour, tg = t.target || {};
      const cur = v.phase === 'route' ? t.parcels[t.si] : null;
      const dist = tg.rem != null ? tg.rem : tg.dist;
      const hint = { approach: 'Ralentissez : arrêt à moins de 30 m', stop: 'Arrêtez-vous', hazard: 'Allumez les feux de détresse', wait: v.phase === 'loading' ? 'Chargement…' : 'Livraison…', loading: 'Chargement des colis…' }[t.hint] || '';
      const step = v.phase === 'loading' ? (t.step === 'loading' ? 'Chargement' : 'Direction le dépôt') : `Livraison ${t.si + 1} / ${t.parcels.length}`;
      stage = `<div class="rdx-ride"><div class="vtc-ride-head"><span class="vtc-step ${v.phase === 'loading' ? 'pickup' : 'ride'}">${step}</span>${cur ? kchip(cur) : ''}<span class="grow"></span><span class="vtc-price">${eur(t.earned)}</span></div>
        <div class="vtc-box"><small>${v.phase === 'loading' ? 'Dépôt' : cur ? `${esc(cur.item)} pour ${esc(cur.to)}` : ''}</small><b>${esc(tg.name || '')}</b><div class="rdx-box-f"><span class="rdx-dist">${km(dist)}</span>${tg.remT ? `<span>${Math.max(1, Math.round(tg.remT / 60))} min</span>` : ''}${cur && cur.slotLabel ? `<span>Créneau ${esc(cur.slotLabel)}</span>` : ''}</div></div>
        ${hint ? `<div class="rdx-hint ${t.hint}">${esc(hint)}</div>` : ''}
        ${t.lastDone && Date.now() - t.lastDone.at < 15000 ? `<div class="rdx-box ${t.lastDone.state === 'delivered' ? 'ok' : 'warn'}"><b>${t.lastDone.state === 'delivered' ? `Colis livré · ${eur(t.lastDone.earned)}` : 'Destinataire absent'}</b><span>${esc(t.lastDone.review || '')}</span></div>` : ''}
        <div class="rdx-parcels" data-scroll="tour">${t.parcels.map((p, i) => parcelRow(p, v.phase === 'route' && i === t.si)).join('')}</div>
        <div class="rdx-btns">${t.guided ? '<button class="btn" data-a="nav">Voir la carte</button>' : '<button class="btn primary" data-a="guide">Relancer le guidage</button>'}<button class="btn danger" data-a="cancel">Annuler la tournée</button></div></div>`;
    } else if (v.phase === 'done' && v.last) {
      const r = v.last;
      stage = `<div class="rdx-ride"><div class="vtc-done-head"><span class="vtc-step ${r.cancelled ? 'pickup' : 'ride'}">${r.cancelled ? 'Tournée annulée' : 'Tournée terminée'}</span>${r.perfect ? '<span class="rdx-k k-ok">Parfaite</span>' : ''}<span class="grow"></span><span class="vtc-price">${eur(r.earned)}</span></div>
        <div class="rdx-kpis four"><div><b>${r.delivered}/${r.parcels}</b><small>livrés</small></div><div><b>${r.late}</b><small>en retard</small></div><div><b>${r.damaged}</b><small>abîmés</small></div><div><b>${r.rating ? n1(r.rating) + ' ★' : '–'}</b><small>avis moyen</small></div></div>
        ${r.levelUp ? `<div class="rdx-box ok"><b>Nouveau niveau : ${esc(r.levelUp)}</b><span>Tournées plus longues et mieux payées.</span></div>` : ''}
        <div class="rdx-parcels">${(r.items || []).map((it) => `<div class="rdx-parcel ${it.state}"><span class="rdx-num">${it.n}</span><div class="rdx-parcel-m"><b>${esc(it.to)}</b><small>${esc(it.review || '')}</small></div><div class="rdx-parcel-r"><span>${it.stars ? `${it.stars} ★` : it.state === 'absent' ? 'Absent' : '–'}</span><small>${eur(it.earned)}</small></div></div>`).join('')}</div>
        <p class="rdx-muted">+${r.xp} XP · ${n1(r.km)} km · ${r.ev ? `${r.ev.brake} freinage${r.ev.brake > 1 ? 's' : ''} brusque${r.ev.brake > 1 ? 's' : ''}` : ''}</p></div>`;
    }
    const hist = (v.history || []).map((h) => `<div class="rdx-line"><i class="${h.cancelled ? 'warn' : 'ok'}"></i><span>${esc(dayLbl(h.at))} ${hm(h.at)} · ${h.delivered}/${h.parcels} colis · ${esc(h.depot)}</span><small>${eur(h.earned)}</small></div>`).join('') || '<div class="rdx-muted">Aucune tournée pour l’instant.</div>';
    return `<div class="rdx-top"><button class="vtc-switch ${v.on ? 'on' : ''}" data-a="service" aria-pressed="${v.on ? 'true' : 'false'}"><i></i><span>${v.on ? 'En service' : 'Hors service'}</span></button><span class="grow"></span><div class="vtc-today"><div class="lbl">Aujourd’hui</div><b>${eur(today.earnings)}</b><small>${today.parcels} colis · ${today.tours} tournée${today.tours > 1 ? 's' : ''}</small></div></div>
      <div class="rdx-grid main">
        <div class="panel rdx-stage">${stage}</div>
        <div class="rdx-col">
          <div class="panel rdx-panel">${head('star', 'c-job', 'Progression')}<div class="rdx-level"><b>${esc(c.label || '')}</b><small>niveau ${c.level || 1} · ${c.xp || 0} XP</small></div><div class="vtc-mini-bar"><i style="width:${Math.round(frac * 100)}%"></i></div><p class="rdx-muted">${c.next ? `${c.next.xp - c.xp} XP avant « ${esc(c.next.label)} »` : 'Niveau maximal atteint'} · ${c.parcels ? `${c.parcels[0]} à ${c.parcels[1]} colis par tournée` : ''}, gains × ${n1(c.payK || 1)}</p></div>
          <div class="panel rdx-panel">${head('coin', 'c-drive', 'Bilan')}<div class="rdx-kpis four"><div><b>${T.delivered || 0}</b><small>colis livrés</small></div><div><b>${T.tours || 0}</b><small>tournées</small></div><div><b>${T.rating ? n1(T.rating) : '–'}</b><small>avis moyen</small></div><div><b>${eur(T.earnings)}</b><small>gagnés</small></div></div></div>
          <div class="panel rdx-panel">${head('clock', 'c-clock', 'Dernières tournées')}<div class="rdx-list" data-scroll="lhist">${hist}</div></div>
        </div>
      </div>`;
  }

  // ---------------------------------------------------------------- auto-école
  function catsHtml(cats) {
    return `<div class="rdx-cats">${cats.map((c) => `<div class="rdx-cat"><span>${esc(c.label)}</span><b>${c.pts}/${c.max}</b><div class="vtc-mini-bar ${c.pts === c.max ? 'ok' : c.pts < c.max / 2 ? 'bad' : ''}"><i style="width:${Math.round((c.pts / c.max) * 100)}%"></i></div></div>`).join('')}</div>`;
  }
  function autoecoleHtml(v) {
    const S2 = v.session, R = v.result;
    let stage;
    if (S2) {
      const sc = S2.score;
      const legs = S2.legs && S2.legs.length ? `<div class="rdx-legs">${S2.legs.map((l) => `<div class="rdx-leg ${l.done ? 'done' : ''} ${l.cur ? 'cur' : ''}"><i></i><span>${esc(l.name)}</span></div>`).join('')}${S2.parking ? '<div class="rdx-hint hazard">Arrêtez-vous et serrez le frein de stationnement</div>' : ''}</div>` : '';
      const em = S2.emergency || {};
      const emHtml = em.state === 'run' ? '<div class="rdx-hint danger">Freinage d’urgence !</div>' : em.result ? `<div class="rdx-box ${em.result.react <= 1.2 && em.result.dist <= em.result.theo * 1.15 ? 'ok' : 'warn'}"><b>Freinage d’urgence : ${em.result.dist} m depuis ${em.result.v0} km/h</b><span>Réaction ${n1(em.result.react)} s · distance de référence ${em.result.theo} m</span></div>` : '';
      stage = `<div class="rdx-ride"><div class="vtc-ride-head"><span class="vtc-step ${S2.mode === 'examen' ? 'pickup' : 'ride'}">${S2.mode === 'examen' ? 'Examen en cours' : 'Leçon en cours'}</span><span class="grow"></span><span class="rdx-muted">${n1(S2.km)} km · ${dur(S2.durS)}</span></div>
        <div class="rdx-score"><b class="${sc.elim ? 'bad' : sc.total >= sc.pass ? '' : 'warn'}">${sc.total}</b><span>/ ${sc.max}</span><small>${sc.elim ? 'Faute éliminatoire' : `Reçu à partir de ${sc.pass} points, sans faute éliminatoire`}</small></div>
        ${!S2.started ? `<div class="rdx-hint">${S2.mode === 'examen' ? 'Démarrez quand vous êtes prêt : le GPS vous guide.' : 'Démarrez quand vous êtes prêt.'}</div>` : ''}
        ${S2.remark ? `<div class="rdx-quote"><small>${S2.mode === 'examen' ? 'L’examinateur' : 'Le moniteur'}</small><b>« ${esc(S2.remark.text)} »</b></div>` : ''}
        ${emHtml}${legs}
        <div class="rdx-faults" data-scroll="faults">${S2.faults.map((f) => `<div class="rdx-fault ${f.elim ? 'elim' : f.info ? 'info' : ''}"><b>${f.elim ? 'Élim.' : f.info ? 'Subi' : `−${f.pts}`}</b><span>${esc(f.label)}</span><small>il y a ${mmss(f.ago)}</small></div>`).join('') || '<div class="rdx-muted">Aucune faute pour l’instant.</div>'}</div>
        <div class="rdx-btns">${S2.mode === 'examen' ? '<button class="btn" data-a="nav">Voir le parcours</button>' : `<button class="btn" data-a="freinage"${em.state === 'armed' || em.state === 'run' ? ' disabled' : ''}>Exercice de freinage</button>`}<button class="btn danger" data-a="stop">${S2.mode === 'examen' ? 'Abandonner l’examen' : 'Terminer la leçon'}</button></div></div>`;
    } else if (R) {
      const exam = R.mode === 'examen';
      const cls = !exam ? '' : R.verdict === 'Reçu' ? 'ok' : R.verdict === 'Ajourné' ? 'bad' : 'warn';
      stage = `<div class="rdx-ride"><div class="rdx-verdict ${cls}"><small>${exam ? 'Résultat de l’examen' : 'Bilan de la leçon'}</small><b>${exam ? esc(R.verdict) : `${R.score} / ${R.max}`}</b><span>${exam ? `${R.score} / ${R.max} points${R.elim ? ' · faute éliminatoire' : ''}` : `${R.faults.filter((f) => !f.info).length} faute${R.faults.filter((f) => !f.info).length > 1 ? 's' : ''} · ${n1(R.km)} km`}</span></div>
        ${catsHtml(R.cats || [])}
        ${(R.advice || []).length ? `<div class="rdx-advice">${R.advice.map((a) => `<div>${esc(a)}</div>`).join('')}</div>` : ''}
        ${R.emergency ? `<p class="rdx-muted">Freinage d’urgence : ${R.emergency.dist} m depuis ${R.emergency.v0} km/h, réaction ${n1(R.emergency.react)} s (référence ${R.emergency.theo} m).</p>` : ''}
        <div class="rdx-faults">${(R.faults || []).map((f) => `<div class="rdx-fault ${f.elim ? 'elim' : f.info ? 'info' : ''}"><b>${f.elim ? 'Élim.' : f.info ? 'Subi' : `−${f.pts}`}</b><span>${esc(f.label)}</span></div>`).join('')}</div>
        <div class="rdx-btns"><button class="btn" data-a="fermer">Fermer</button><button class="btn primary" data-a="${exam ? 'examen' : 'lecon'}">${exam ? 'Repasser l’examen' : 'Nouvelle leçon'}</button></div></div>`;
    } else {
      stage = `<div class="rdx-choose">
        <div class="rdx-choice"><span class="app-ico big c-clock">${ico('school')}</span><h3>Leçon de conduite</h3><p>Roulez librement : le moniteur commente clignotants, vitesse, feux, feux rouges, souplesse et ronds-points. Exercice de freinage d’urgence à la demande.</p><button class="btn primary" data-a="lecon">Commencer la leçon</button></div>
        <div class="rdx-choice"><span class="app-ico big c-drive">${ico('flag')}</span><h3>Examen du permis</h3><p>Un parcours de 3 à 9 km autour de vous, guidé par le GPS, avec freinage d’urgence et arrêt final. Reçu à partir de ${v.pass} points sur ${v.max}, sans faute éliminatoire.</p><button class="btn primary" data-a="examen">Passer l’examen</button></div>
        <p class="rdx-muted">Non évalué : ${esc((v.notEvaluated || []).join(' · ').toLowerCase())}.</p></div>`;
    }
    const T = v.totals || {};
    const hist = (v.history || []).map((h) => `<div class="rdx-line"><i class="${h.verdict === 'Reçu' ? 'ok' : h.verdict ? 'bad' : ''}"></i><span>${esc(dayLbl(h.at))} ${hm(h.at)} · ${h.mode === 'examen' ? `Examen : ${esc(h.verdict)}` : 'Leçon'}</span><small>${h.score}/${h.max}</small></div>`).join('') || '<div class="rdx-muted">Aucune séance pour l’instant.</div>';
    const bareme = (v.cats || []).map((c) => `<div class="rdx-line"><span>${esc(c.label)}</span><small>${c.max} pts</small></div>`).join('');
    return `<div class="rdx-grid main">
        <div class="panel rdx-stage">${stage}</div>
        <div class="rdx-col">
          <div class="panel rdx-panel">${head('star', 'c-clock', 'Vos résultats')}<div class="rdx-kpis four"><div><b>${T.lessons || 0}</b><small>leçons</small></div><div><b>${T.exams || 0}</b><small>examens</small></div><div><b>${T.passed || 0}</b><small>réussis</small></div><div><b>${T.best || 0}</b><small>meilleure note</small></div></div></div>
          <div class="panel rdx-panel">${head('clock', 'c-job', 'Dernières séances')}<div class="rdx-list" data-scroll="ahist">${hist}</div></div>
          <div class="panel rdx-panel">${head('flag', 'c-drive', 'Barème', `<small>${v.max} points</small>`)}${bareme}<p class="rdx-muted">Éliminatoire : grand excès de vitesse (plus de 25 km/h au-dessus), choc pendant l’examen.</p></div>
        </div>
      </div>`;
  }

  // ---------------------------------------------------------------- démarrage
  window.addEventListener('rd-modules', (e) => {
    for (const id of PACKS) { if (packOn(id) && !V[id]) fetchView(id); render(id); }
    if (!packOn('radars')) { const b = el('rdxAlert'); if (b) b.classList.add('hidden'); }
  });
  document.addEventListener('change', (e) => { if (e.target && e.target.id === 'rdxBoth') UI.both = e.target.checked; });
  // rendu à l'ouverture d'une vue (app.js : go() pose body[data-view])
  new MutationObserver(() => { const id = document.body.dataset.view; if (PACKS.includes(id)) { render(id); if (id === 'carnet' && UI.more) loadEntries(); } }).observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', inject); else inject();
  window.RDX = { onMsg, views: V };
})();
