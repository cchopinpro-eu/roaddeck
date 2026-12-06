/* RoadDeck — packs activables (côté appli web). Serveur : server/modules.js, GET/POST /api/modules.
   Contrat :
     window.RDModules.on(id)      -> true / false (le GPS est toujours actif ; avant la première réponse du serveur :
                                     dernier état connu, sinon l'état par défaut)
     window.RDModules.state()     -> { id: bool } de tous les packs
     window.addEventListener('rd-modules', (e) => e.detail.on / e.detail.changed)   à chaque changement
   Masquage automatique quand un pack est coupé : éléments [data-pack="id"], boutons [data-go="id"], vue .view-id
   (classe html.rd-off-<id>). Écran « Packs » (bouton de la barre d'état) : un interrupteur par pack, installation
   de l'appli (PWA), Application ID Discord, adresse de l'overlay OBS. Rendu plat : ni ombre, ni halo, ni flou. */
'use strict';

(function () {
  // état par défaut avant la réponse du serveur (même liste que server/modules.js ; les autres : coupés)
  const DEF = { gps: true, vtc: true, gpspro: true, radars: true, carnet: true, classement: true, obs: true };
  const KEY = 'rd.modules';
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const say = (t) => { if (typeof window.toast === 'function') window.toast(t); };

  let ON = {};
  try { ON = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { ON = {}; }
  let LIST = null;                 // [{ id, label, desc, icon, on, core, blocked? }]
  let DISCORD = { clientId: '', status: { state: 'off' } };
  let httpPort = 8080, httpsUrl = '';
  const busy = new Set();

  // PEND : choix fait sur la page Packs, pas encore confirmé par le serveur (affichage immédiat). L'événement
  // « rd-modules » n'est envoyé qu'à la confirmation : sinon les modules relisent leur API avant que le serveur ait
  // changé d'état (404 / 409 dans la console).
  const PEND = {};
  const has = (o, id) => Object.prototype.hasOwnProperty.call(o, id);
  function confirmed(id) {
    if (id === 'gps') return true;
    if (has(ON, id)) return !!ON[id];
    return !!DEF[id];
  }
  function on(id) {
    if (id !== 'gps' && has(PEND, id)) return PEND[id];
    return confirmed(id);
  }

  // ---------------------------------------------------------------- application d'un nouvel état
  function apply(next, from) {
    if (!next || typeof next !== 'object') return;
    const changed = [];
    for (const [id, v] of Object.entries(next)) { if (confirmed(id) !== !!v) changed.push(id); ON[id] = !!v; if (PEND[id] === !!v) delete PEND[id]; }
    try { localStorage.setItem(KEY, JSON.stringify(ON)); } catch {}
    classes();
    if (LIST) for (const p of LIST) if (has(ON, p.id)) p.on = on(p.id);
    if (changed.length || from === 'init') {
      // vue d'un pack coupé ouverte : retour à l'accueil
      const v = document.body.dataset.view;
      if (v && v !== 'packs' && Object.prototype.hasOwnProperty.call(ON, v) && !ON[v] && typeof window.go === 'function') window.go('home');
      try { window.dispatchEvent(new CustomEvent('rd-modules', { detail: { on: { ...ON }, changed } })); } catch {}
    }
    render();
  }
  let styleEl = null;
  function classes() {
    const ids = new Set([...Object.keys(ON), ...(LIST || []).map((p) => p.id)]);
    const root = document.documentElement;
    let css = '';
    for (const id of ids) {
      if (!/^[a-z][a-z0-9_-]*$/.test(id) || id === 'gps') continue;
      root.classList.toggle(`rd-off-${id}`, !on(id));
      css += `html.rd-off-${id} [data-pack="${id}"], html.rd-off-${id} [data-go="${id}"], html.rd-off-${id} .view-${id} { display: none !important; }\n`;
    }
    if (!styleEl) { styleEl = document.createElement('style'); styleEl.id = 'rdModulesCss'; document.head.appendChild(styleEl); }
    if (styleEl.textContent !== css) styleEl.textContent = css;
  }

  function onMsg(m) {
    if (!m) return;
    if (m.t === 'hello') {
      if (m.url) { try { httpPort = +new URL(m.url).port || 80; } catch {} }
      if (m.https) httpsUrl = m.https;
      if (m.modules) apply(m.modules, 'init');
    } else if (m.t === 'modules' || m.type === 'modules') {
      apply(m.on);
      if (document.body.dataset.view === 'packs') load();
    }
  }

  // ---------------------------------------------------------------- serveur
  function load() {
    return fetch('/api/modules', { cache: 'no-store' }).then((r) => r.json()).then((j) => {
      LIST = j.modules || [];
      DISCORD = j.discord || DISCORD;
      const st = {};
      for (const p of LIST) st[p.id] = !!p.on;
      apply(st);
    }).catch(() => {});
  }
  function post(body) {
    return fetch('/api/modules', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => r.json().then((j) => ({ ok: r.ok && j.ok !== false, j })));
  }
  function toggle(id) {
    const p = (LIST || []).find((x) => x.id === id);
    if (!p || p.core || busy.has(id)) return;
    const want = !on(id);
    if (want && p.blocked) { say(p.blocked); const i = el('pkDiscordId'); if (i) i.focus(); return; }
    busy.add(id);
    PEND[id] = want;                             // réponse immédiate à l'écran ; l'événement suit la confirmation
    classes(); render();
    post({ id, on: want }).then(({ ok, j }) => {
      busy.delete(id);
      delete PEND[id];
      if (j && j.modules) { LIST = j.modules; DISCORD = j.discord || DISCORD; }
      if (!ok) { say((j && j.error) || 'Impossible de changer ce pack'); }
      const st = {}; for (const x of LIST || []) st[x.id] = !!x.on; apply(st);
    }).catch(() => { busy.delete(id); delete PEND[id]; classes(); render(); say('Serveur RoadDeck injoignable'); });
  }
  function saveDiscordId(v) {
    post({ discordClientId: String(v || '').trim() }).then(({ ok, j }) => {
      if (j && j.modules) { LIST = j.modules; DISCORD = j.discord || DISCORD; }
      say(ok ? (String(v || '').trim() ? 'Application ID enregistré' : 'Application ID effacé') : (j && j.error) || 'Application ID refusé');
      const st = {}; for (const x of LIST || []) st[x.id] = !!x.on; apply(st);
    }).catch(() => say('Serveur RoadDeck injoignable'));
  }

  // ---------------------------------------------------------------- installation de l'appli (PWA)
  let installEvt = null;
  const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const standalone = () => (window.matchMedia && (matchMedia('(display-mode: standalone)').matches || matchMedia('(display-mode: fullscreen)').matches)) || navigator.standalone === true;
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; render(); });
  window.addEventListener('appinstalled', () => { installEvt = null; say('RoadDeck est installé'); render(); });
  function installState() {
    if (standalone()) return { k: 'done', t: 'Appli installée', s: 'RoadDeck s’ouvre en plein écran depuis son icône.' };
    if (installEvt) return { k: 'ready', t: 'Installer l’appli', s: 'Icône sur l’écran d’accueil, plein écran, sans barre du navigateur.' };
    if (isIos()) return { k: 'ios', t: 'Installer sur iPhone ou iPad', s: 'Dans Safari : touchez Partager, puis « Sur l’écran d’accueil ».' };
    if (!window.isSecureContext) return { k: 'https', t: 'Installer l’appli', s: 'L’installation demande la connexion sécurisée (HTTPS).' };
    return { k: 'menu', t: 'Installer l’appli', s: 'Menu du navigateur, puis « Installer l’application » ou « Ajouter à l’écran d’accueil ».' };
  }
  function install() {
    const st = installState();
    if (st.k === 'ready' && installEvt) {
      const e = installEvt;
      installEvt = null;
      e.prompt();
      (e.userChoice || Promise.resolve()).then(() => render()).catch(() => {});
    } else if (st.k === 'https') {
      const u = httpsUrl ? (() => { try { const h = new URL(httpsUrl); return `https://${location.hostname}:${h.port}${location.pathname}?packs#packs`; } catch { return httpsUrl; } })() : '';
      if (u) location.href = u; else say('Adresse HTTPS inconnue : voyez la page /connect');
    } else if (st.k === 'ios') {
      const h = el('pkIosHelp'); if (h) h.classList.toggle('hidden');
    }
  }

  // ---------------------------------------------------------------- écran « Packs »
  const ICONS = {
    school: '<path d="M2.5 9.5L12 5l9.5 4.5L12 14z"/><path d="M6.5 11.6v4.1c1.5 1.4 3.4 2.1 5.5 2.1s4-.7 5.5-2.1v-4.1"/><path d="M21.5 9.5v5"/>',
    radar: '<rect x="3.5" y="5" width="11" height="8" rx="2"/><circle cx="9" cy="9" r="2"/><path d="M14.5 7.5l5-1.8v6.6l-5-1.8"/><path d="M9 13v7.5M5.5 20.5h7"/>',
    book: '<path d="M5 17.5V6.5a2 2 0 0 1 2-2h11v13"/><path d="M5 17.5a2 2 0 0 0 2 2h11v-4H7a2 2 0 0 0-2 2z"/><path d="M9 8.5h5"/>',
    chat: '<path d="M4 6.5a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4.5 3.5v-3.5H6a2 2 0 0 1-2-2z"/><path d="M8.5 10.5h.01M12 10.5h.01M15.5 10.5h.01"/>',
    users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3 19.5c.6-3.2 3-5 6-5s5.4 1.8 6 5"/><circle cx="16.8" cy="9.5" r="2.5"/><path d="M16.6 14.6c2.4.1 4 1.6 4.4 4.4"/>',
    packs: '<rect x="3.5" y="3.5" width="7" height="7" rx="2"/><rect x="13.5" y="3.5" width="7" height="7" rx="2"/><rect x="3.5" y="13.5" width="7" height="7" rx="2"/><path d="M17 13.5v7M13.5 17h7"/>',
    download: '<path d="M12 4v10.5M7.5 10L12 14.5 16.5 10"/><path d="M5 19.5h14"/>',
    share: '<path d="M12 3.5v11M8 7.5l4-4 4 4"/><path d="M8 10.5H6v10h12v-10h-2"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="2.5"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="2"/><path d="M15.5 8.5V6.5a2 2 0 0 0-2-2h-7a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2"/>',
  };
  const COLORS = { gps: 'c-nav', vtc: 'c-drive', livreur: 'c-job', autoecole: 'c-clock', radars: 'c-radio', carnet: 'c-fuel', obs: 'c-truck', discord: 'pk-c-discord', classement: 'pk-c-gold', amis: 'pk-c-friends' };
  const ico = (name) => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  function injectIcons() {
    const defs = document.querySelector('svg defs');
    if (!defs) return;
    for (const [k, d] of Object.entries(ICONS)) {
      if (document.getElementById(`i-${k}`)) continue;
      const s = document.createElementNS('http://www.w3.org/2000/svg', 'symbol');
      s.setAttribute('id', `i-${k}`); s.setAttribute('viewBox', '0 0 24 24'); s.innerHTML = d;
      defs.appendChild(s);
    }
  }
  function injectUi() {
    injectIcons();
    try { if (typeof TITLES === 'object' && TITLES) TITLES.packs = 'Packs'; } catch {}   // titre de la vue (web/app.js)
    const right = document.querySelector('.sb-right');
    if (right && !el('btnPacks')) {
      const b = document.createElement('button');
      b.className = 'icon-btn ghost'; b.id = 'btnPacks'; b.dataset.go = 'packs'; b.title = 'Packs et installation'; b.setAttribute('aria-label', 'Packs');
      b.innerHTML = ico('packs');
      right.insertBefore(b, el('btnAwake') || right.firstChild);
    }
    const views = document.querySelector('.views');
    if (views && !el('viewPacks')) {
      const s = document.createElement('section');
      s.className = 'view view-packs'; s.dataset.view = 'packs'; s.id = 'viewPacks';
      s.innerHTML = '<div class="pk-wrap" id="pkWrap"></div>';
      views.appendChild(s);
      s.addEventListener('click', onClick);
      s.addEventListener('submit', (e) => { e.preventDefault(); if (e.target.id === 'pkDiscordForm') saveDiscordId(el('pkDiscordId').value); });
    }
  }
  function onClick(e) {
    const t = e.target.closest('[data-pk]');
    if (!t) return;
    const a = t.dataset.pk;
    if (a === 'toggle') toggle(t.dataset.id);
    else if (a === 'install') install();
    else if (a === 'copy') {
      const txt = t.dataset.text || '';
      const done = () => say('Adresse copiée');
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(txt).then(done).catch(() => say(txt));
      else say(txt);
    } else if (a === 'discord-clear') { el('pkDiscordId').value = ''; saveDiscordId(''); }
  }

  function discordStatus() {
    const s = (DISCORD && DISCORD.status) || { state: 'off' };
    if (!DISCORD.clientId) return ['', 'Pas encore d’Application ID : voir docs/discord.md'];
    if (s.state === 'connected') return ['ok', 'Connecté à Discord : statut affiché'];
    if (s.state === 'waiting') return ['warn', `${s.error || 'Discord non détecté'} · nouvel essai toutes les 30 s`];
    return ['', 'Pack coupé'];
  }
  function extra(p) {
    if (p.id === 'discord') {
      const [cls, txt] = discordStatus();
      const focused = document.activeElement && document.activeElement.id === 'pkDiscordId';
      const val = focused ? document.activeElement.value : DISCORD.clientId || '';
      return `<form class="pk-extra" id="pkDiscordForm" autocomplete="off">
        <label class="lbl" for="pkDiscordId">Application ID</label>
        <div class="pk-field"><input id="pkDiscordId" inputmode="numeric" pattern="[0-9]*" maxlength="22" placeholder="19 chiffres environ" value="${esc(val)}"><button class="btn" type="submit">Enregistrer</button></div>
        <small class="pk-status ${cls}">${esc(txt)}</small></form>`;
    }
    if (p.id === 'obs') {
      const u = `http://localhost:${httpPort}/obs.html`;
      return `<div class="pk-extra"><span class="lbl">Source navigateur dans OBS</span>
        <div class="pk-field"><code>${esc(u)}</code><button class="btn icon" type="button" data-pk="copy" data-text="${esc(u)}" aria-label="Copier l’adresse" title="Copier">${ico('copy')}</button></div>
        <small class="pk-status">1920 × 1080, widgets au choix : voir docs/obs.md</small></div>`;
    }
    return '';
  }
  function card(p) {
    const isOn = p.core ? true : on(p.id);
    const sw = p.core
      ? `<span class="pk-lock">${ico('lock')}Toujours actif</span>`
      : `<button class="switch" role="switch" aria-checked="${isOn}" aria-label="${esc(p.label)}" data-pk="toggle" data-id="${esc(p.id)}"${busy.has(p.id) ? ' disabled' : ''}><i></i></button>`;
    const note = !p.core && p.blocked ? `<small class="pk-note">${esc(p.blocked)}</small>` : '';
    return `<article class="pk-card${isOn ? ' on' : ''}${p.core ? ' core' : ''}" data-id="${esc(p.id)}">
      <div class="pk-head"><span class="app-ico big ${COLORS[p.id] || 'c-truck'}">${ico(p.icon || 'layers')}</span>
        <div class="pk-name"><b>${esc(p.label)}</b><small>${p.core ? 'Base de RoadDeck' : isOn ? 'Activé' : 'Désactivé'}</small></div>${sw}</div>
      <p class="pk-desc">${esc(p.desc)}</p>${note}${extra(p)}</article>`;
  }
  function render() {
    const w = el('pkWrap');
    if (!w || document.body.dataset.view !== 'packs') return;
    if (document.activeElement && document.activeElement.id === 'pkDiscordId') return;   // saisie en cours : on ne redessine pas
    const st = installState();
    const list = LIST || [];
    const n = list.filter((p) => !p.core && on(p.id)).length, tot = list.filter((p) => !p.core).length;
    const btn = st.k === 'done' ? '' : st.k === 'ios'
      ? `<button class="btn" data-pk="install">${ico('share')}Comment faire</button>`
      : st.k === 'https' ? `<button class="btn primary" data-pk="install">${ico('lock')}Passer en HTTPS</button>`
      : st.k === 'ready' ? `<button class="btn primary" data-pk="install">${ico('download')}Installer</button>` : '';
    w.innerHTML = `
      <div class="pk-top">
        <div class="pk-title"><h1>Packs</h1><p>Activez seulement ce qui vous sert. Un pack coupé disparaît de l’appli, de l’écran en cabine et des annonces.${tot ? ` <b>${n} sur ${tot} activé${n > 1 ? 's' : ''}.</b>` : ''}</p></div>
        <div class="pk-install${st.k === 'done' ? ' done' : ''}">
          <span class="app-ico big c-drive">${ico(st.k === 'done' ? 'awake' : 'download')}</span>
          <div class="pk-name"><b>${esc(st.t)}</b><small>${esc(st.s)}</small></div>${btn}
          <ol class="pk-ios hidden" id="pkIosHelp"><li>Ouvrez RoadDeck dans <b>Safari</b>.</li><li>Touchez <b>Partager</b> ${ico('share')} en bas de l’écran.</li><li>Choisissez <b>Sur l’écran d’accueil</b>, puis <b>Ajouter</b>.</li></ol>
        </div>
      </div>
      ${list.length ? `<div class="pk-grid">${list.map(card).join('')}</div>` : '<div class="pk-empty">Chargement des packs…</div>'}`;
  }

  // vue ouverte : liste et état de Discord à jour
  let poll = 0;
  const obs = new MutationObserver(() => {
    const open = document.body.dataset.view === 'packs';
    if (open) { render(); load(); if (!poll) poll = setInterval(load, 5000); }
    else if (poll) { clearInterval(poll); poll = 0; }
  });

  window.RDModules = { on, state: () => { const o = { ...DEF, ...ON }; o.gps = true; return o; }, onMsg, list: () => LIST, reload: load };
  injectUi();
  classes();
  obs.observe(document.body, { attributes: true, attributeFilter: ['data-view'] });
  load();
  if (/[?&]packs\b/.test(location.search) && typeof window.go === 'function') window.go('packs');   // retour de « Passer en HTTPS »
})();
