// RoadDeck - bandeau « Mise à jour x.y.z disponible » et réglage « Vérifier les mises à jour ».
// Indépendant de app.js, comme mapgen-banner.js dont il reprend l'apparence : interroge /api/update (le serveur
// interroge GitHub au plus toutes les 6 h, server/updates.js) et affiche un bandeau discret en haut de l'écran, sous
// celui de la carte s'il est là, avec le lien vers la release. « × » l'ignore pour cette version (sur cet appareil).
// Rien n'est téléchargé ni installé par l'appli : le bandeau donne le lien de l'installeur RoadDeck-Setup.exe de la
// release (champ « download » de /api/update) ; un double-clic dessus met RoadDeck à jour en gardant les réglages.
// Release sans installeur : lien vers la page de la release (zip, puis Installer.bat).
(function () {
  'use strict';
  if (/[?&]embed=/.test(location.search)) return; // GPS de l'overlay : pas de bandeau
  const DISMISS_KEY = 'rd.updateDismissed';
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let el = null, timer = null, last = null;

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
    const how = s.download ? ' · téléchargez RoadDeck-Setup.exe puis double-cliquez dessus (réglages gardés)'
      : s.source === 'release' ? ' · téléchargez le zip, puis lancez Installer.bat' : '';
    el.innerHTML = `<span style="flex:1">${title}<br><small style="color:#a4acb7;font-weight:500">Version installée : ${esc(s.current)}${how}</small></span>` +
      (s.download ? `<a href="${esc(s.download)}" rel="noopener" style="color:#ffa64a;white-space:nowrap">Télécharger</a>`
        : s.url ? `<a href="${esc(s.url)}" target="_blank" rel="noopener" style="color:#ffa64a;white-space:nowrap">Voir</a>` : '') +
      '<button type="button" aria-label="Ignorer cette mise à jour" title="Ignorer cette mise à jour" style="background:none;border:0;color:#a4acb7;font-size:18px;cursor:pointer;padding:0 4px">×</button>';
    el.querySelector('button').onclick = () => { try { localStorage.setItem(DISMISS_KEY, keyOf(s)); } catch {} hide(); };
    place();
  }

  // réglage dans le panneau de la carte (index.html : #updateCheckToggle, #updateInfo)
  function settingsUi(s) {
    const t = document.getElementById('updateCheckToggle'), info = document.getElementById('updateInfo');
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
    if (s && s.enabled && s.available && keyOf(s) !== dismissed) show(s); else hide();
  }

  async function poll() {
    let s = null;
    try { s = await fetch('/api/update', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)); } catch {}
    if (s) render(s);
    clearTimeout(timer);
    // le serveur garde le résultat en cache : relecture toutes les 30 min (1 min juste après le démarrage)
    timer = setTimeout(poll, s && s.checkedAt ? 30 * 60 * 1000 : 60 * 1000);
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
    // le bandeau de la carte apparaît ou disparaît : on se replace dessous
    try { new MutationObserver(place).observe(document.body, { childList: true }); } catch {}
    addEventListener('resize', place);
    poll();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
