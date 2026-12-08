// RoadDeck - bandeau « préparation de la carte » (premier lancement, jeu ou mods de carte modifiés).
// Indépendant de app.js : interroge /api/mapgen et affiche en haut de l'écran l'avancement de la génération,
// ou un lien vers carte.html si le jeu est introuvable ou si la génération a échoué. Génération lancée toute seule
// parce que le jeu a chargé un profil avec d'autres mods (server/mapwatch.js) : « Nouvelle carte détectée », puis
// « Carte à jour » une fois la carte rechargée (sans redémarrage, basemap.js suit la nouvelle version).
(function () {
  'use strict';
  if (/[?&]embed=/.test(location.search)) return; // GPS de l'overlay : pas de bandeau
  const HIDE_KEY = 'rd.mapgenHidden';
  let el = null, timer = null;
  const show = (html, tone) => {
    if (sessionStorage.getItem(HIDE_KEY) === tone) return hide();
    if (!el) {
      el = document.createElement('div');
      el.id = 'rd-mapgen';
      el.setAttribute('role', 'status');
      el.style.cssText = 'position:fixed;left:50%;top:max(8px,env(safe-area-inset-top));transform:translateX(-50%);z-index:9999;max-width:min(560px,94vw);' +
        'display:flex;align-items:center;gap:10px;padding:10px 12px 10px 14px;border-radius:14px;background:#1b1f24;border:1px solid rgba(255,255,255,.12);' +
        'color:#f4f6f8;font:600 14px/1.35 "Inter RD",Inter,system-ui,sans-serif;';
      document.body.appendChild(el);
    }
    el.dataset.tone = tone;
    el.style.borderColor = tone === 'err' ? 'rgba(255,69,58,.6)' : tone === 'ok' ? 'rgba(48,209,88,.6)' : 'rgba(255,138,30,.6)';
    el.innerHTML = html + '<a href="carte.html" style="color:#ffa64a;white-space:nowrap">Détails</a>' +
      '<button type="button" aria-label="Masquer" style="background:none;border:0;color:#a4acb7;font-size:18px;cursor:pointer;padding:0 4px">×</button>';
    el.querySelector('button').onclick = () => { sessionStorage.setItem(HIDE_KEY, tone); hide(); };
  };
  const hide = () => { if (el) { el.remove(); el = null; } };
  async function poll() {
    let s = null;
    try { s = await fetch('/api/mapgen', { cache: 'no-store' }).then((r) => r.json()); } catch {}
    let next = 15000;
    if (!s) hide();
    else if (s.state === 'running') {
      show(`<span style="flex:1">${s.autoRun ? 'Nouvelle carte détectée : génération en cours…' : 'Préparation de la carte depuis les fichiers du jeu…'} <b>${s.pct} %</b><br><small style="color:#a4acb7;font-weight:500">${String(s.detail || '').replace(/</g, '&lt;')}</small></span>`, 'run');
      next = 1500;
    } else if (s.state === 'done' && s.restartPending) {
      show(`<span style="flex:1">Carte prête. ${s.launcher ? 'Redémarrage de RoadDeck…' : 'Redémarrez RoadDeck pour l’utiliser.'}</span>`, 'ok');
      if (s.launcher) setTimeout(() => location.reload(), 7000);
      next = 3000;
    } else if (s.state === 'done' && s.hot && s.finishedAt && s.now - s.finishedAt < 60000) {
      show('<span style="flex:1">Carte à jour : la nouvelle carte est chargée.</span>', 'ok');
      next = 5000;
    } else if (s.state === 'nogame' && !s.mapAvailable) {
      show('<span style="flex:1">Euro Truck Simulator 2 introuvable : indiquez son dossier pour générer la carte.</span>', 'err');
    } else if (s.state === 'error') {
      show(`<span style="flex:1">La génération de la carte a échoué.</span>`, 'err');
    } else if (s.state === 'needed') {
      show('<span style="flex:1">Le jeu ou les mods de carte ont changé : la carte peut être régénérée.</span>', 'warn');
    } else if (s.state === 'checking') next = 1500;
    else hide();
    clearTimeout(timer);
    timer = setTimeout(poll, next);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', poll); else poll();
})();
