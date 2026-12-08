// RoadDeck - bandeau « Mise à jour x.y.z disponible » et réglage « Vérifier les mises à jour ».
// Indépendant de app.js, comme mapgen-banner.js dont il reprend l'apparence : interroge /api/update (le serveur
// interroge GitHub au plus toutes les 6 h, server/updates.js) et affiche un bandeau discret en haut de l'écran, sous
// celui de la carte s'il est là, avec le lien vers la release. « × » l'ignore pour cette version (sur cet appareil).
// Version installée avec RoadDeck-Setup.exe (champ « install » de /api/update, managed = true) : le lanceur RoadDeck.exe
// télécharge et vérifie l'installeur, puis l'installe tout seul quand le jeu est fermé (server/autoinstall.js) ; le
// bandeau suit son avancement et propose « Installer maintenant » (désactivé tant que le jeu tourne).
// Installation depuis les sources (ou release sans installeur vérifiable) : le bandeau donne seulement le lien de
// l'installeur RoadDeck-Setup.exe (champ « download ») ou de la page de la release (zip, puis Installer.bat).
(function () {
  'use strict';
  if (/[?&]embed=/.test(location.search)) return; // GPS de l'overlay : pas de bandeau
  const DISMISS_KEY = 'rd.updateDismissed';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let el = null, timer = null, last = null, sending = false, sendError = null;

  // sous le bandeau de la carte (#rd-mapgen) s'il est affiché
  const place = () => {
    if (!el) return;
    const mg = document.getElementById('rd-mapgen');
    el.style.top = mg ? `${Math.round(mg.getBoundingClientRect().bottom + 8)}px` : 'max(8px,env(safe-area-inset-top))';
  };
  const hide = () => { if (el) { el.remove(); el = null; } };
  const keyOf = (s) => s.tag || s.latest || '';
  function show(s) {
    if (!el) {
      el = document.createElement('div');
      el.id = 'rd-update';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);z-index:9998;max-width:min(560px,94vw);' +
        'display:flex;align-items:center;gap:10px;padding:10px 12px 10px 14px;border-radius:14px;background:#1b1f24;border:1px solid rgba(10,132,255,.6);' +
        'color:#f4f6f8;font:600 14px/1.35 "Inter RD",Inter,system-ui,sans-serif;';
      document.body.appendChild(el);
    }
    const title = s.source === 'commit'
      ? `Mise à jour disponible : ${s.ahead} nouveau${s.ahead > 1 ? 'x' : ''} changement${s.ahead > 1 ? 's' : ''} sur GitHub`
      : `Mise à jour ${esc(s.latest)} disponible`;
    const link = s.download ? `<a href="${esc(s.download)}" rel="noopener" style="color:#ffa64a;white-space:nowrap">Télécharger</a>`
      : s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener" style="color:#ffa64a;white-space:nowrap">Voir</a>` : '';
    const close = '<button type="button" data-act="dismiss" aria-label="Ignorer cette mise à jour" title="Ignorer cette mise à jour" style="background:none;border:0;color:#a4acb7;font-size:18px;cursor:pointer;padding:0 4px">×</button>';
    const ins = s.install && s.install.managed && s.setup ? s.install : null;
    if (ins) {
      // installation par le lanceur RoadDeck.exe
      const busy = ins.phase === 'installing';
      let how;
      if (sendError) how = sendError;
      else if (busy) how = 'Installation en cours : RoadDeck redémarre tout seul dans un instant.';
      else if (ins.gameRunning) how = ins.auto ? 'Jeu lancé : la mise à jour s\'installera toute seule à la fermeture du jeu.' : 'Fermez le jeu pour installer la mise à jour.';
      else if (ins.phase === 'failed' && ins.error) how = ins.error;
      else if (ins.requested || sending) how = 'Installation demandée : RoadDeck s\'en occupe.';
      else if (ins.phase === 'downloading') how = `Téléchargement${ins.progress != null ? ` (${ins.progress} %)` : ''}…`;
      else if (!ins.launcher) how = ins.why || 'RoadDeck.exe ne répond pas.';
      else how = ins.auto ? 'Elle s\'installe toute seule quand le jeu est fermé (réglages gardés).' : 'Réglages et données gardés.';
      const can = ins.canInstall && !busy && !sending && !ins.requested;
      const label = ins.phase === 'failed' ? 'Réessayer' : 'Installer maintenant';
      const btn = busy ? '' : `<button type="button" data-act="install"${can ? '' : ' disabled'} title="${esc(can ? 'Installer la mise à jour maintenant' : (ins.why || how))}" ` +
        `style="font:inherit;white-space:nowrap;border-radius:10px;padding:7px 12px;border:1px solid ${can ? '#0a84ff' : '#3a4048'};` +
        `background:${can ? '#0a84ff' : 'transparent'};color:${can ? '#fff' : '#7d8591'};cursor:${can ? 'pointer' : 'not-allowed'}">${label}</button>`;
      el.innerHTML = `<span style="flex:1">${title}<br><small style="color:#a4acb7;font-weight:500">Version installée : ${esc(s.current)} · ${esc(how)}</small></span>` +
        btn + (ins.phase === 'failed' ? link : '') + (busy ? '' : close);
    } else {
      const how = s.download ? ' · téléchargez RoadDeck-Setup.exe puis double-cliquez dessus (réglages gardés)'
        : s.source === 'release' ? ' · téléchargez le zip, puis lancez Installer.bat' : '';
      el.innerHTML = `<span style="flex:1">${title}<br><small style="color:#a4acb7;font-weight:500">Version installée : ${esc(s.current)}${how}</small></span>` + link + close;
    }
    const x = el.querySelector('[data-act="dismiss"]');
    if (x) x.onclick = () => { try { localStorage.setItem(DISMISS_KEY, keyOf(s)); } catch {} hide(); };
    const b = el.querySelector('[data-act="install"]');
    if (b) b.onclick = install;
    place();
  }

  // « Installer maintenant » : le serveur prévient le lanceur RoadDeck.exe (refusé si le jeu tourne)
  async function install() {
    if (sending) return;
    sending = true; sendError = null;
    if (last) render(last);
    let r = null;
    try { r = await fetch('/api/update/install', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }).then((x) => x.json()); } catch {}
    sending = false;
    if (!r) sendError = 'RoadDeck ne répond pas : réessayez.';
    else if (!r.ok) sendError = r.error || 'Installation impossible pour le moment.';
    if (r && r.current) render(r); else if (last) render(last);
    clearTimeout(timer);
    timer = setTimeout(poll, 3000);
  }

  // réglage dans le panneau de la carte (index.html : #updateCheckToggle, #updateInfo)
  function settingsUi(s) {
    const t = document.getElementById('updateCheckToggle'), info = document.getElementById('updateInfo');
    // installation automatique : seulement pour une version installée (lanceur RoadDeck.exe)
    const row = document.getElementById('updateAutoRow'), a = document.getElementById('updateAutoToggle');
    const ins = s && s.install;
    if (row) row.style.display = ins && ins.managed ? '' : 'none';
    if (a && ins && ins.managed) a.setAttribute('aria-checked', ins.auto ? 'true' : 'false');
    if (t) {
      t.setAttribute('aria-checked', s && s.enabled ? 'true' : 'false');
      t.disabled = !!(s && s.allowed === false);
    }
    if (info && s) {
      let txt = `Version installée : ${s.current}`;
      if (s.allowed === false) txt += ' · vérification coupée (ROADDECK_UPDATE_CHECK=0)';
      else if (!s.enabled) txt += ' · vérification désactivée';
      else if (s.available) txt += s.source === 'commit' ? ' · changements disponibles' : ` · ${s.latest} disponible`;
      else if (s.checkedAt && !s.error) txt += ' · à jour';
      info.textContent = txt;
    }
  }

  function render(s) {
    last = s;
    settingsUi(s);
    let dismissed = null;
    try { dismissed = localStorage.getItem(DISMISS_KEY); } catch {}
    // une installation en cours ou demandée reste affichée même si la version a été ignorée
    const ins = s && s.install;
    const busy = ins && ins.managed && (ins.phase === 'installing' || ins.requested);
    if (s && s.enabled && s.available && (keyOf(s) !== dismissed || busy)) show(s); else hide();
  }

  async function poll() {
    let s = null;
    try { s = await fetch('/api/update', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)); } catch {}
    if (s) render(s);
    clearTimeout(timer);
    // le serveur garde le résultat en cache : relecture toutes les 30 min (1 min juste après le démarrage) ; toutes les
    // 3 s pendant une installation (le serveur redémarre), 20 s quand une mise à jour est proposée par le lanceur
    const ins = s && s.install;
    const active = ins && ins.managed && s.available;
    const fast = active && (ins.phase === 'installing' || ins.phase === 'downloading' || ins.requested);
    timer = setTimeout(poll, !s || fast ? 3000 : active ? 20000 : s.checkedAt ? 30 * 60 * 1000 : 60 * 1000);
  }

  function init() {
    const t = document.getElementById('updateCheckToggle');
    if (t) t.addEventListener('click', async () => {
      const on = t.getAttribute('aria-checked') !== 'true';
      t.setAttribute('aria-checked', on ? 'true' : 'false');
      try {
        const r = await fetch('/api/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: on }) }).then((x) => x.json());
        if (r && r.ok) render(r);
      } catch { if (last) settingsUi(last); }
    });
    const a = document.getElementById('updateAutoToggle');
    if (a) a.addEventListener('click', async () => {
      const on = a.getAttribute('aria-checked') !== 'true';
      a.setAttribute('aria-checked', on ? 'true' : 'false');
      try {
        const r = await fetch('/api/update', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ autoInstall: on }) }).then((x) => x.json());
        // le lanceur applique le réglage en 2 s environ : relecture juste après
        if (r && r.ok) setTimeout(poll, 2500); else if (last) settingsUi(last);
      } catch { if (last) settingsUi(last); }
    });
    // le bandeau de la carte apparaît ou disparaît : on se replace dessous
    try { new MutationObserver(place).observe(document.body, { childList: true }); } catch {}
    addEventListener('resize', place);
    poll();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
