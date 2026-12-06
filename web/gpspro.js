/* RoadDeck — pack « GPS de pro » (appli web). Serveur : server/gpspro.js.
   - flèches de voies sous la manœuvre (manœuvre.lanes : voies à prendre en blanc vif, les autres en gris), affichées
     seulement s'il y a au moins 2 voies et au moins une voie à éviter ;
   - cartouche de direction façon panneau français aux sorties et entrées d'autoroute / voie rapide : bleu (autoroute),
     vert (route principale ou voie rapide), blanc (route locale), avec le numéro de la route quand la carte le donne ;
   - route actuelle (numéro, sinon type de route) et ville, en bas de la carte ;
   - recherche plein texte, favoris (Maison, Dépôt, étoiles) et destinations récentes, enregistrés sur le serveur
     (data/favoris.json : les mêmes sur tous les appareils).
   Branchements : app.js appelle GPSPRO.onMsg(m) (WebSocket) et GPSPRO.banner(nm) (bandeau de manœuvre). Utilise les
   globales de app.js : ROUTE, GD, navigateTo, startPick, endPick, pickTarget, toast, dist, TRUCK, PICK.
   Rendu plat : ni ombre, ni halo, ni flou. */
'use strict';

(function () {
  const PACK = 'gpspro';
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const enabled = () => !window.RDModules || RDModules.on(PACK);
  const say = (t) => { if (typeof toast === 'function') toast(t); };
  const fmtDist = (m) => (typeof dist === 'function' ? dist(m) : `${Math.round(m)} m`);

  const GP = { route: null, fav: { items: [], recents: [], world: null }, pickKind: null, q: '', results: [], seq: 0 };

  // ------------------------------------------------------------------ pictogrammes de voie (SVG 32 × 44)
  // kind : straight, slight, turn, sharp, exit ; side : 1 droite, -1 gauche
  function laneSvg(kind, side) {
    const p = (d, w = 4.6) => `<path d="${d}" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
    const head = (x, y, dx, dy) => {
      const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
      const px = -dy, py = dx;
      return `<path d="M${(x + dx * 6).toFixed(1)} ${(y + dy * 6).toFixed(1)} L${(x + px * 6.4).toFixed(1)} ${(y + py * 6.4).toFixed(1)} L${(x - px * 6.4).toFixed(1)} ${(y - py * 6.4).toFixed(1)}Z" fill="currentColor"/>`;
    };
    let b;
    switch (kind) {
      case 'slight': b = p('M14 41 V25 L23 13') + head(23, 13, 0.6, -0.8); break;
      case 'turn': b = p('M12 41 V22 Q12 15 19 15 H22') + head(22, 15, 1, 0); break;
      case 'sharp': b = p('M11 41 V12 L22 25') + head(22, 25, 0.7, 0.75); break;
      case 'exit': b = p('M12 41 V8', 3.4).replace('stroke-width', 'opacity=".35" stroke-width') + p('M12 34 Q12 25 22 19 V15') + head(22, 13, 0, -1); break;
      default: b = p('M16 41 V13') + head(16, 12, 0, -1);
    }
    return `<svg viewBox="0 0 32 44" aria-hidden="true">${side < 0 ? `<g transform="translate(32 0) scale(-1 1)">${b}</g>` : b}</svg>`;
  }
  const kindOfAngle = (a) => { const A = Math.abs(a); return A < 15 ? 'straight' : A < 50 ? 'slight' : A < 125 ? 'turn' : 'sharp'; };
  // pictogramme de chaque voie : voies à prendre = la manœuvre ; autres voies = cap de leur branche
  function laneKinds(m) {
    const L = m.lanes;
    const side = /left/.test(m.type) ? -1 : 1;
    return L.use.map((u, j) => {
      const a = L.ang && Number.isFinite(L.ang[j]) ? L.ang[j] : 0;
      if (u) {
        if (m.ramp) return { kind: 'exit', side };
        if (/^(keep|slight)-/.test(m.type)) return { kind: 'slight', side };
        if (/^sharp-/.test(m.type)) return { kind: 'sharp', side };
        if (m.type === 'left' || m.type === 'right') return { kind: 'turn', side };
        return { kind: kindOfAngle(a), side: a < 0 ? -1 : 1 };
      }
      return { kind: kindOfAngle(a), side: a < 0 ? -1 : 1 };
    });
  }
  const lanesUseful = (m) => !!(m && m.lanes && m.lanes.n >= 2 && Array.isArray(m.lanes.use) && m.lanes.use.length === m.lanes.n && m.lanes.use.some(Boolean) && m.lanes.use.some((u) => !u));

  // ------------------------------------------------------------------ numéros et panneaux
  const CLS_LABEL = { 1: 'Autoroute', 2: 'Voie rapide', 3: 'Route principale', 4: 'Route locale', 5: 'Petite route', 6: 'Voie privée' };
  // couleur d'un numéro (cartouche rouge pour A et N, jaune pour D, comme sur les panneaux français)
  const refStyle = (ref) => (/^D\s?\d/.test(ref) ? 'd' : /^(A|N|E)\s?\d/.test(ref) ? 'an' : 'o');
  const refBadge = (ref) => (ref ? `<span class="gp-ref gp-ref-${refStyle(ref)}">${esc(ref)}</span>` : '');
  const signColor = (cls) => (cls === 1 ? 'blue' : cls === 2 || cls === 3 ? 'green' : 'white');

  function roadsOf(i) {
    const gp = GP.route;
    if (!gp || !gp.man || !gp.man[i]) return { from: null, to: null };
    return { from: gp.roads[gp.man[i].from] || null, to: gp.roads[gp.man[i].to] || null };
  }

  // ------------------------------------------------------------------ éléments ajoutés au bandeau et à la carte
  function ensureBannerParts() {
    const ban = el('gpsBanner');
    if (!ban) return null;
    if (!el('gpSign')) {
      const sign = document.createElement('div');
      sign.id = 'gpSign'; sign.className = 'gp-sign hidden';
      const card = ban.querySelector('.gb-card');
      if (card && card.nextSibling) ban.insertBefore(sign, card.nextSibling); else ban.appendChild(sign);
      const lanes = document.createElement('div');
      lanes.id = 'gpLanes'; lanes.className = 'gp-lanes hidden'; lanes.setAttribute('aria-label', 'Voies conseillées');
      ban.insertBefore(lanes, sign.nextSibling);
    }
    if (!el('gpRoad')) {
      const wrap = ban.parentElement;
      const chip = document.createElement('div');
      chip.id = 'gpRoad'; chip.className = 'gp-road hidden';
      wrap.appendChild(chip);
    }
    return ban;
  }
  const show = (node, on) => { if (node) node.classList.toggle('hidden', !on); };
  const setHtml = (node, key, html) => { if (node && node.dataset.k !== key) { node.dataset.k = key; node.innerHTML = html; } };

  // Appelé par renderGpsBanner (app.js) à chaque mise à jour du guidage
  function banner(nm) {
    const ban = ensureBannerParts();
    if (!ban) return;
    const sign = el('gpSign'), lanes = el('gpLanes'), chip = el('gpRoad');
    const pick = typeof PICK !== 'undefined' && PICK.on;
    if (!enabled() || !nm || typeof GD === 'undefined' || !GD) {
      show(sign, false); show(lanes, false); show(chip, false); ban.classList.remove('gp-has-sign');
      return;
    }
    const m = nm.m;
    const arrived = GD.st === 'arrived', offr = GD.st === 'off';
    const near = !arrived && !offr && nm.d <= 2000 && m.type !== 'arrive';
    // --- panneau de direction (sorties et entrées d'autoroute ou de voie rapide)
    const { from, to } = roadsOf(nm.i);
    const fast = (r) => r && (r.cls === 1 || r.cls === 2);
    const wantSign = near && m.type !== 'roundabout' && (m.ramp || fast(from) || fast(to)) && !!((to && to.ref) || m.dir);
    if (wantSign) {
      const col = signColor(to ? to.cls : 4);
      const key = `${col}|${to && to.ref}|${m.dir || ''}|${m.type}`;
      const side = /left/.test(m.type) ? 'l' : 'r';
      setHtml(sign, key, `<div class="gp-plate gp-${col} gp-side-${side}">${refBadge(to && to.ref)}<b>${esc(m.dir || (to && to.ref ? '' : ''))}</b>${m.ramp ? `<span class="gp-exit">${side === 'l' ? '← ' : ''}Sortie${side === 'r' ? ' →' : ''}</span>` : ''}</div>`);
    }
    show(sign, wantSign);
    ban.classList.toggle('gp-has-sign', wantSign);
    // --- flèches de voies
    const wantLanes = near && nm.d <= 1500 && lanesUseful(m);
    if (wantLanes) {
      const ks = laneKinds(m);
      const key = `${m.s}|${m.lanes.use.join('')}|${ks.map((k) => k.kind + k.side).join(',')}`;
      setHtml(lanes, key, ks.map((k, j) => `<span class="gp-lane${m.lanes.use[j] ? ' on' : ''}">${laneSvg(k.kind, k.side)}</span>`).join(''));
    }
    show(lanes, wantLanes);
    // --- route actuelle
    const gp = GP.route;
    let cur = null;
    if (gp && gp.roads && gp.roads.length) cur = gp.roads.find((o) => GD.s >= o.s0 && GD.s < o.s1) || gp.roads[gp.roads.length - 1];
    const wantChip = !!cur && !arrived && !pick && (cur.ref || CLS_LABEL[cur.cls]);
    if (wantChip) {
      const key = `${cur.ref}|${cur.cls}|${cur.city}`;
      setHtml(chip, key, `${cur.ref ? refBadge(cur.ref) : `<b>${esc(CLS_LABEL[cur.cls] || '')}</b>`}${cur.city ? `<span>${esc(cur.city)}</span>` : ''}`);
    }
    show(chip, wantChip);
  }

  // ------------------------------------------------------------------ favoris, récents, recherche (feuille Destination)
  async function api(path, body) {
    const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
    let j = null;
    try { j = await r.json(); } catch {}
    if (!r.ok || (j && j.ok === false)) throw new Error((j && j.error) || `HTTP ${r.status}`);
    return j;
  }
  function setFav(f) {
    if (!f) return;
    GP.fav = { items: f.items || [], recents: f.recents || [], world: f.world || null };
    renderFav();
  }
  async function loadFav() {
    if (!enabled()) return;
    try { setFav(await api('api/gpspro/favoris')); await importLocal(); } catch {}
  }
  // anciens favoris enregistrés sur l'appareil (avant le pack) : copiés une fois sur le serveur
  async function importLocal() {
    let list = [];
    try { list = JSON.parse(localStorage.getItem('rd.favs') || '[]'); } catch {}
    if (!list.length || localStorage.getItem('rd.favs.gpspro') === '1') return;
    try {
      const r = await api('api/gpspro/favoris', { op: 'import', items: list });
      localStorage.setItem('rd.favs.gpspro', '1');
      setFav(r);
      if (r.imported) say(`${r.imported} favori(s) de cet appareil partagé(s) avec les autres`);
    } catch {}
  }
  async function favOp(body, msg) {
    try { const r = await api('api/gpspro/favoris', body); setFav(r); if (msg) say(msg); return r; } catch (e) { say(e.message); return null; }
  }

  const HOUSE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"><path d="M3.5 11 12 4l8.5 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5.5h4V20"/></svg>';
  const KIND_ICON = { city: 'i-map', quarter: 'i-map', depot: 'i-job', road: 'i-route', poi: 'i-pin', depotfav: 'i-job', star: 'i-star', recent: 'i-clock' };
  const POI_ICON = { fuel: 'i-fuel', service: 'i-wrench', garage: 'i-wrench', dealer: 'i-truck', parking: 'i-pin', toll: 'i-coin', rest: 'i-pin', port: 'i-route', train: 'i-route' };
  const truckD = (x, z) => (typeof TRUCK !== 'undefined' && TRUCK.has ? ` · ${fmtDist(Math.hypot(x - TRUCK.x, z - TRUCK.z))}` : '');
  const row = (icon, title, sub, attrs, extra = '') =>
    `<div class="gp-row"><button class="gp-go" ${attrs}><span class="gp-ico" aria-hidden="true"><svg><use href="#${icon}"/></svg></span><span class="gp-txt"><b>${esc(title)}</b><small>${esc(sub)}</small></span></button>${extra}</div>`;

  function ensureSheetParts() {
    const body = document.querySelector('#destSheet .sheet-body');
    if (!body || el('gpSearch')) return body;
    const pickSec = el('pickStart') ? el('pickStart').closest('.sheet-sec') : null;
    const search = document.createElement('div');
    search.className = 'sheet-sec gp-sec'; search.dataset.pack = PACK; search.id = 'gpSearchSec';
    search.innerHTML = `<label class="gp-search"><svg aria-hidden="true" viewBox="0 0 24 24"><circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="2.2"/><path d="M15.5 15.5 21 21" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>` +
      `<input id="gpSearch" type="search" placeholder="Ville, dépôt, station, A86…" autocomplete="off" autocapitalize="off" spellcheck="false" enterkeyhint="search" aria-label="Rechercher une destination">` +
      `<button class="gp-clear hidden" id="gpClear" aria-label="Effacer"><svg><use href="#i-close"/></svg></button></label>` +
      `<div class="group gp-list hidden" id="gpResults"></div>`;
    const quick = document.createElement('div');
    quick.className = 'sheet-sec gp-sec'; quick.dataset.pack = PACK;
    quick.innerHTML = `<div class="gp-quick"><button class="gp-q" id="gpHome"></button><button class="gp-q" id="gpDepot"></button></div>`;
    const favs = document.createElement('div');
    favs.className = 'sheet-sec gp-sec'; favs.dataset.pack = PACK;
    favs.innerHTML = `<div class="lbl">Favoris <small>partagés entre vos appareils</small></div><div class="group gp-list" id="gpFavs"></div>`;
    const rec = document.createElement('div');
    rec.className = 'sheet-sec gp-sec'; rec.dataset.pack = PACK; rec.id = 'gpRecSec';
    rec.innerHTML = `<div class="lbl gp-lbl-row"><span>Destinations récentes</span><button class="gp-link" id="gpRecClear">Effacer</button></div><div class="group gp-list" id="gpRecents"></div>`;
    if (pickSec) { body.insertBefore(search, pickSec); body.insertBefore(quick, pickSec.nextSibling); body.insertBefore(favs, quick.nextSibling); body.insertBefore(rec, favs.nextSibling); }
    else { body.prepend(rec); body.prepend(favs); body.prepend(quick); body.prepend(search); }
    // ancienne liste de favoris (sur l'appareil) : masquée quand le pack est actif
    const old = el('favList') && el('favList').closest('.sheet-sec');
    if (old) old.classList.add('gp-oldfav');

    const inp = el('gpSearch');
    let timer = 0;
    inp.addEventListener('input', () => {
      GP.q = inp.value;
      show(el('gpClear'), !!inp.value);
      clearTimeout(timer);
      timer = setTimeout(runSearch, 140);
    });
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { const r = GP.results[0]; if (r) go(r, r.name); inp.blur(); } });
    el('gpClear').onclick = (e) => { e.preventDefault(); inp.value = ''; GP.q = ''; GP.results = []; show(el('gpClear'), false); renderResults(); inp.focus(); };
    el('gpRecClear').onclick = () => favOp({ op: 'clear-recents' }, 'Destinations récentes effacées');
    body.addEventListener('click', onSheetClick);
    return body;
  }

  async function runSearch() {
    const q = GP.q.trim();
    const n = ++GP.seq;
    if (!q) { GP.results = []; renderResults(); return; }
    try {
      const r = await api(`api/gpspro/search?q=${encodeURIComponent(q)}&limit=12`);
      if (n !== GP.seq) return;
      GP.results = r.results || [];
    } catch (e) { GP.results = []; if (n === GP.seq) say(e.message); }
    renderResults();
  }
  function renderResults() {
    const box = el('gpResults');
    if (!box) return;
    const q = GP.q.trim();
    show(box, !!q);
    if (!q) { box.innerHTML = ''; return; }
    box.innerHTML = GP.results.length ? GP.results.map((r, i) => row(r.kind === 'poi' ? POI_ICON[r.poi] || 'i-pin' : KIND_ICON[r.kind] || 'i-pin', r.name, `${r.sub}${r.d != null ? ` · ${fmtDist(r.d)}` : ''}`, `data-res="${i}"`,
      `<button class="btn icon gp-star" data-resfav="${i}" aria-label="Ajouter aux favoris" title="Ajouter aux favoris"><svg><use href="#i-star"/></svg></button>`)).join('')
      : `<div class="gp-empty">Aucun résultat pour « ${esc(q)} ». Essayez une ville, une société ou un numéro de route.</div>`;
  }
  function renderFav() {
    if (!el('gpFavs')) return;
    const items = GP.fav.items || [];
    const home = items.find((i) => i.kind === 'home'), depot = items.find((i) => i.kind === 'depot');
    const q = (b, it, label, icon) => {
      const ico = icon === 'house' ? HOUSE : `<svg><use href="#${icon}"/></svg>`;
      const sub = it ? [it.name !== label ? esc(it.name) : '', typeof TRUCK !== 'undefined' && TRUCK.has ? fmtDist(Math.hypot(it.x - TRUCK.x, it.z - TRUCK.z)) : ''].filter(Boolean).join(' · ') || 'Y aller' : 'Définir sur la carte';
      b.innerHTML = `<span class="gp-ico" aria-hidden="true">${ico}</span><span class="gp-txt"><b>${label}</b><small>${sub}</small></span>` +
        (it ? `<span class="gp-x" data-favdel="${esc(it.id)}" role="button" aria-label="Oublier ${label}" title="Oublier"><svg><use href="#i-close"/></svg></span>` : '');
      b.classList.toggle('unset', !it);
    };
    q(el('gpHome'), home, 'Maison', 'house');
    q(el('gpDepot'), depot, 'Dépôt', 'i-job');
    const stars = items.filter((i) => i.kind === 'star');
    el('gpFavs').innerHTML = stars.length ? stars.map((f) => row('i-star', f.name, `Favori${truckD(f.x, f.z)}`, `data-fav="${esc(f.id)}"`,
      `<button class="btn icon gp-del" data-favdel="${esc(f.id)}" aria-label="Supprimer ${esc(f.name)}" title="Supprimer"><svg><use href="#i-close"/></svg></button>`)).join('')
      : '<div class="gp-empty">Aucun favori. Touchez l’étoile d’un résultat de recherche, ou choisissez un point sur la carte puis l’étoile.</div>';
    const rec = GP.fav.recents || [];
    show(el('gpRecSec'), rec.length > 0);
    el('gpRecents').innerHTML = rec.map((r, i) => row('i-clock', r.name, `${r.source === 'mission' ? 'Mission' : 'Récent'}${truckD(r.x, r.z)}`, `data-rec="${i}"`,
      `<button class="btn icon gp-star" data-recfav="${i}" aria-label="Ajouter aux favoris" title="Ajouter aux favoris"><svg><use href="#i-star"/></svg></button>`)).join('');
  }
  function closeSheet() { const s = el('destSheet'); if (s) s.classList.add('hidden'); }
  function go(pt, name) { closeSheet(); if (typeof navigateTo === 'function') navigateTo(pt, name); }
  function onSheetClick(e) {
    const t = e.target.closest('[data-res],[data-resfav],[data-fav],[data-favdel],[data-rec],[data-recfav],#gpHome,#gpDepot');
    if (!t) return;
    const items = GP.fav.items || [];
    if (t.dataset.favdel) {
      e.stopPropagation();
      const it = items.find((i) => i.id === t.dataset.favdel);
      if (it) favOp({ op: 'remove', id: it.id }, `« ${it.name} » retiré`);
      return;
    }
    if (t.dataset.resfav !== undefined) { const r = GP.results[+t.dataset.resfav]; if (r) favOp({ op: 'add', kind: 'star', name: r.name, x: r.x, z: r.z }, `« ${r.name} » ajouté aux favoris`); return; }
    if (t.dataset.recfav !== undefined) { const r = GP.fav.recents[+t.dataset.recfav]; if (r) favOp({ op: 'add', kind: 'star', name: r.name, x: r.x, z: r.z }, `« ${r.name} » ajouté aux favoris`); return; }
    if (t.dataset.res !== undefined) { const r = GP.results[+t.dataset.res]; if (r) go(r, r.kind === 'depot' || r.kind === 'poi' ? `${r.name}${r.sub ? ', ' + r.sub.split(' · ').pop() : ''}` : r.name); return; }
    if (t.dataset.fav) { const f = items.find((i) => i.id === t.dataset.fav); if (f) go(f, f.name); return; }
    if (t.dataset.rec !== undefined) { const r = GP.fav.recents[+t.dataset.rec]; if (r) go(r, r.name); return; }
    if (t.id === 'gpHome' || t.id === 'gpDepot') {
      const kind = t.id === 'gpHome' ? 'home' : 'depot';
      const it = items.find((i) => i.kind === kind);
      if (it) go(it, it.name);
      else if (typeof startPick === 'function') { GP.pickKind = kind; startPick(null); pickLabel(); }
    }
  }

  // Barre « choisir sur la carte » : l'étoile enregistre sur le serveur (Maison / Dépôt si on vient de ces boutons)
  function pickLabel() {
    const t = el('pickTxt');
    if (t && GP.pickKind) t.textContent = `Placez ${GP.pickKind === 'home' ? 'la Maison' : 'le Dépôt'} (viseur ou appui long), puis touchez l’étoile`;
  }
  function hookPick() {
    const b = el('pickFav');
    if (!b || b.dataset.gp) return;
    b.dataset.gp = '1';
    const orig = b.onclick;
    b.onclick = async (e) => {
      if (!enabled()) { if (orig) orig.call(b, e); return; }
      const pt = typeof pickTarget === 'function' ? pickTarget() : null;
      if (!pt) return;
      let body;
      if (GP.pickKind) body = { op: 'add', kind: GP.pickKind, name: GP.pickKind === 'home' ? 'Maison' : 'Dépôt', x: pt.x, z: pt.z };
      else {
        const n = (GP.fav.items || []).filter((i) => i.kind === 'star').length + 1;
        const name = (prompt('Nom du favori :', `Favori ${n}`) || '').trim();
        if (!name) return;
        body = { op: 'add', kind: 'star', name, x: pt.x, z: pt.z };
      }
      const r = await favOp(body, `« ${body.name} » enregistré${GP.pickKind ? '' : ' dans les favoris'}`);
      if (r) { GP.pickKind = null; if (typeof endPick === 'function') endPick(); }
    };
    const cancel = el('pickCancel');
    if (cancel) cancel.addEventListener('click', () => { GP.pickKind = null; });
    const goBtn = el('pickGo');
    if (goBtn) goBtn.addEventListener('click', () => { GP.pickKind = null; });
  }

  function apply() {
    document.documentElement.classList.toggle('gp-on', enabled());
    ensureSheetParts();
    hookPick();
    renderFav();
    if (enabled()) loadFav();
    if (typeof renderGpsBanner === 'function') { try { renderGpsBanner(); } catch {} }
  }

  function onMsg(m) {
    if (!m) return;
    if (m.t === 'route') GP.route = m.active && m.gp ? m.gp : null;
    else if (m.t === 'gpspro' && m.favoris) setFav(m.favoris);
    else if (m.t === 'hello' && enabled()) loadFav();   // reconnexion : favoris peut-être changés entre-temps
  }

  window.addEventListener('rd-modules', (e) => { if (e.detail && (e.detail.changed || []).includes(PACK)) apply(); else document.documentElement.classList.toggle('gp-on', enabled()); });
  // ouverture de la feuille Destination : liste à jour, champ de recherche prêt
  const mapDest = el('mapDest');
  if (mapDest) mapDest.addEventListener('click', () => { if (enabled()) { renderFav(); renderResults(); } });

  window.GPSPRO = { onMsg, banner, laneSvg, laneKinds, lanesUseful, state: GP };
  apply();
})();
