/* RoadDeck — overlay OBS (pack « obs »). Source navigateur 1920 × 1080, fond transparent : docs/obs.md.
   Paramètres d'URL :
     w=speed,maneuver,map,vtc,today   widgets affichés (défaut : tous) ; alias : widgets
     speed=bl maneuver=tl map=br vtc=tr today=tr   coin de chaque widget (tl, tc, tr, bl, bc, br)
     scale=1      taille des widgets (0.5 à 2)        op=0.88   opacité des fonds (0.3 à 1)
     demo=1       afficher aussi en mode Démo (sinon : seulement quand le jeu envoie ses données)
     zoom=1       échelle de la mini-carte (1 = 250 m de rayon environ)
   Données : WebSocket /ws du serveur RoadDeck (mêmes messages que l'appli : state, route, trace, vtc, modules). */
'use strict';

(function () {
  const $ = (id) => document.getElementById(id);
  const q = new URLSearchParams(location.search);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = (v) => `${(Math.round((+v || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
  const nf1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

  // ---------------------------------------------------------------- réglages
  const ALL = ['maneuver', 'speed', 'map', 'vtc', 'today'];
  const POS = { maneuver: 'tl', speed: 'bl', map: 'br', vtc: 'tr', today: 'tr' };
  const ALIAS = { vitesse: 'speed', manoeuvre: 'maneuver', gps: 'maneuver', carte: 'map', minicarte: 'map', course: 'vtc', gains: 'today' };
  const wanted = (q.get('w') || q.get('widgets') || ALL.join(',')).split(',').map((s) => s.trim().toLowerCase()).map((s) => ALIAS[s] || s).filter((s) => ALL.includes(s));
  const SHOW = new Set(wanted.length ? wanted : ALL);
  const DEMO = q.get('demo') === '1';
  const SCALE = clamp(parseFloat(q.get('scale')) || 1, 0.5, 2);
  const ZOOM = clamp(parseFloat(q.get('zoom')) || 1, 0.25, 4);
  document.documentElement.style.setProperty('--op', String(clamp(parseFloat(q.get('op')) || 0.88, 0.3, 1)));
  // widgets rangés dans leur coin, dans l'ordre de « w »
  for (const id of wanted.length ? wanted : ALL) {
    const p = String(q.get(id) || POS[id]).toLowerCase();
    const corner = document.querySelector(`.corner[data-corner="${/^(tl|tc|tr|bl|bc|br)$/.test(p) ? p : POS[id]}"]`);
    const w = document.querySelector(`.w[data-w="${id}"]`);
    if (corner && w) corner.appendChild(w);
  }
  for (const c of document.querySelectorAll('.corner')) c.style.zoom = String(SCALE);
  function fit() {
    const k = Math.min(innerWidth / 1920, innerHeight / 1080);
    $('stage').style.transform = `scale(${k})`;
  }
  addEventListener('resize', fit);
  fit();

  // ---------------------------------------------------------------- état
  let S = null, V = null, ON = { obs: true, vtc: true }, lastMsg = 0, ws = null, retry = 0;
  const ROUTE = { active: false, pts: null, cum: null, mans: [], dest: null };
  let TRACE = [];

  function connect() {
    try { ws && ws.close(); } catch {}
    ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
    ws.onopen = () => { retry = 0; };
    ws.onmessage = (ev) => {
      lastMsg = Date.now();
      let m; try { m = JSON.parse(ev.data); } catch { return; }
      if (m.t === 'hello') { if (m.modules) ON = m.modules; }
      else if (m.t === 'modules' || m.type === 'modules') { ON = m.on || ON; }
      else if (m.t === 'state') { S = m; if (m.trace) addTrace(m.trace); }
      else if (m.t === 'route') onRoute(m);
      else if (m.t === 'trace') { if (m.reset) TRACE = []; addTrace(m.pts || []); }
      else if (m.t === 'vtc') V = m;
      dirty = true;
    };
    ws.onclose = () => { ws = null; setTimeout(connect, Math.min(5000, 500 * 2 ** retry++)); dirty = true; };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }
  function addTrace(list) {
    for (const p of list) { if (p && p.reset) { TRACE = []; continue; } TRACE.push(p); }
    if (TRACE.length > 4000) TRACE = TRACE.slice(-3000);
  }
  function onRoute(m) {
    ROUTE.active = !!m.active;
    ROUTE.pts = m.active ? m.pts : null;
    ROUTE.cum = m.active ? m.cum : null;
    ROUTE.mans = m.active ? m.maneuvers || [] : [];
    ROUTE.dest = m.active ? m.dest : null;
  }

  // ---------------------------------------------------------------- pictogrammes de manœuvre (repris de web/app.js : manSvg)
  function manSvg(m, color = '#ffffff') {
    if (!m) return '';
    const t = m.type || '';
    const left = /left/.test(t);
    const head = (x, y, dx, dy) => {
      const l = Math.hypot(dx, dy) || 1; dx /= l; dy /= l;
      const px = -dy, py = dx;
      return `<path d="M${x + dx * 7} ${y + dy * 7} L${x + px * 7.5} ${y + py * 7.5} L${x - px * 7.5} ${y - py * 7.5}Z" fill="${color}"/>`;
    };
    const line = (d, w = 6, op = 1) => `<path d="${d}" fill="none" stroke="${color}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" opacity="${op}"/>`;
    let body = '';
    switch (t.replace(/left|right/, 'R')) {
      case 'R': body = line('M18 42 V27 Q18 17 28 17 H33') + head(33, 17, 1, 0); break;
      case 'slight-R': body = line('M19 42 V28 L31 16') + head(31, 16, 1, -1); break;
      case 'sharp-R': body = line('M16 42 V14 L31 29') + head(31, 29, 1, 1); break;
      case 'keep-R': body = line('M19 42 V30', 5.5) + line('M19 30 V9', 4, 0.35) + line('M19 30 Q19 23 29 17 V14') + head(29, 13, 0, -1); break;
      case 'uturn': body = line('M31 42 V20 A8.5 8.5 0 0 0 14 20 V29') + head(14, 29, 0, 1); break;
      case 'roundabout': {
        const C = 24, CY = 22, R = 9.5, RT = 19, HL = 7, HW = 6;
        let deg = m.angle || 0;
        if (Math.abs(deg) >= 178) deg = -135;
        deg = clamp(deg, -135, 135);
        const a = (deg * Math.PI) / 180, sx = Math.sin(a), sy = -Math.cos(a);
        const P = (r) => `${(C + sx * r).toFixed(2)} ${(CY + sy * r).toFixed(2)}`;
        const travel = 180 - deg;
        const ex = (C + sx * R).toFixed(2), ey = (CY + sy * R).toFixed(2);
        body = `<circle cx="${C}" cy="${CY}" r="${R}" fill="none" stroke="${color}" stroke-width="3.5" opacity=".38"/>` +
          line(`M${C} 42 V${CY + R}`) + line(`M${C} ${CY + R} A${R} ${R} 0 ${travel > 180 ? 1 : 0} 0 ${ex} ${ey}`, 4.5) +
          line(`M${ex} ${ey} L${P(RT - HL + 0.5)}`, 4.5) +
          `<path d="M${P(RT)} L${(C + sx * (RT - HL) - sy * HW).toFixed(2)} ${(CY + sy * (RT - HL) + sx * HW).toFixed(2)} L${(C + sx * (RT - HL) + sy * HW).toFixed(2)} ${(CY + sy * (RT - HL) - sx * HW).toFixed(2)}Z" fill="${color}"/>`;
        if (m.exit) {
          const tx = String(m.exit).slice(0, 2), fs = tx.length > 1 ? 9 : 11.5;
          body += `<text x="${C}" y="${(CY + fs * 0.36).toFixed(2)}" text-anchor="middle" font-size="${fs}" font-weight="800" fill="${color}" font-family="Inter RD,system-ui,sans-serif">${esc(tx)}</text>`;
        }
        return `<svg viewBox="0 0 48 48" overflow="hidden">${body}</svg>`;
      }
      case 'arrive': body = `<path d="M24 43s-11-10.5-11-19a11 11 0 0 1 22 0c0 8.5-11 19-11 19z" fill="${color}"/><circle cx="24" cy="23.5" r="4.2" fill="#0c6e4a"/>`; break;
      default: body = line('M24 42 V12') + head(24, 12, 0, -1);
    }
    return `<svg viewBox="0 0 48 48">${left ? `<g transform="translate(48 0) scale(-1 1)">${body}</g>` : body}</svg>`;
  }
  const gpsDist = (m) => (m < 15 ? 'Maintenant' : m < 1000 ? `${m < 200 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50} m` : `${nf1.format(m / 1000)} km`);
  const kmTxt = (m) => (m < 1000 ? `${Math.round(m / 10) * 10} m` : m < 100000 ? `${nf1.format(m / 1000)} km` : `${Math.round(m / 1000)} km`);
  const minTxt = (s) => { const m = Math.max(1, Math.round(s / 60)); return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')}`; };
  const set = (el, html) => { if (typeof el === 'string') el = $(el); if (el && el.innerHTML !== html) el.innerHTML = html; };
  const show = (id, on) => { const el = document.querySelector(`.w[data-w="${id}"]`); if (el) el.classList.toggle('hidden', !on || !SHOW.has(id)); };

  // ---------------------------------------------------------------- rendu
  function render() {
    const online = ws && ws.readyState === 1 && Date.now() - lastMsg < 5000;
    const live = !!S && (S.mode === 'live' || DEMO);
    const notice = !online ? 'RoadDeck : serveur injoignable (lancez RoadDeck sur ce PC)'
      : ON.obs === false ? 'RoadDeck : activez le pack « Overlay OBS » dans l’appli (Packs)' : '';
    set('oNotice', esc(notice));
    $('oNotice').classList.toggle('hidden', !notice);
    const on = online && ON.obs !== false && live;
    if (!on) { for (const id of ALL) show(id, false); return; }

    // vitesse et limite
    const spd = Math.round(S.speedKmh || 0), lim = S.limitKmh || 0;
    set('oSpeed', String(spd));
    $('oLimit').classList.toggle('hidden', !(lim > 0));
    set('oLimitV', String(lim));
    $('oCruise').classList.toggle('hidden', !(S.cruiseKmh > 1));
    set('oCruise', `${Math.round(S.cruiseKmh || 0)} km/h`);
    document.querySelector('.w-speed').classList.toggle('over', lim > 0 && spd > lim + 4);
    show('speed', true);

    // prochaine manœuvre
    const gd = S.gd;
    let man = null;
    if (ROUTE.active && gd && ROUTE.mans.length) {
      const i = clamp(gd.ni, 0, ROUTE.mans.length - 1);
      man = { m: ROUTE.mans[i], d: Math.max(0, ROUTE.mans[i].s - gd.s) };
    }
    if (man) {
      const arrived = gd.st === 'arrived';
      const box = document.querySelector('.w-maneuver');
      box.classList.toggle('arrived', arrived);
      const k = `${man.m.type}:${man.m.exit || ''}:${man.m.angle || 0}`;
      const ar = $('oManArrow');
      if (ar.dataset.k !== k) { ar.dataset.k = k; ar.innerHTML = manSvg(man.m); }
      set('oManDist', arrived ? 'Arrivée' : esc(gpsDist(man.d)));
      set('oManText', esc(arrived ? (ROUTE.dest && ROUTE.dest.name) || 'Vous êtes arrivé' : gd.st === 'off' || gd.st === 'recalc' ? 'Nouvel itinéraire…' : man.m.text || ''));
      $('oManDir').classList.toggle('hidden', !man.m.dir || arrived);
      set('oManDir', esc(man.m.dir ? `Direction ${man.m.dir}` : ''));
      set('oManFoot', arrived ? '' : `<span>Reste <b>${esc(kmTxt(gd.rem || 0))}</b></span><span><b>${esc(minTxt(gd.remT || 0))}</b></span>`);
    }
    show('maneuver', !!man);

    // course VTC
    const vtcOn = ON.vtc !== false && V;
    const r = vtcOn && V.ride, o = vtcOn && V.phase === 'request' && V.offer;
    if (r || o) {
      const box = document.querySelector('.w-vtc');
      box.classList.toggle('request', !!o && !r);
      box.classList.toggle('pickup', !!r && r.step === 'pickup');
      const clients = (r ? r.clients : o.clients) || [];
      const fare = r ? clients.reduce((a, c) => a + (+c.price || 0), 0) : o.price;
      set('oVtcStep', esc(o && !r ? 'Nouvelle demande' : r.step === 'pickup' ? 'Vers le client' : 'Course VTC'));
      set('oVtcFare', fare > 0 ? esc(eur(fare)) : '');
      const star = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/></svg>';
      set('oVtcClient', clients.slice(0, 2).map((c) => `<div class="vtc-cl"><span class="vtc-av">${esc((c.name || '?')[0])}</span><b>${esc(c.name)}</b><span class="vtc-rate">${star}${c.rating != null ? esc(String((+c.rating).toFixed(1)).replace('.', ',')) : '–'}</span></div>`).join(''));
      const next = r ? r.next : null;
      const dest = next ? `${next.type === 'pickup' ? 'Prise en charge' : 'Dépose'} : <b>${esc(next.name)}</b>` : o ? `Vers <b>${esc((o.dest && o.dest.name) || '')}</b>` : '';
      set('oVtcDest', dest);
    }
    show('vtc', !!(r || o));

    // gains du jour (VTC)
    if (vtcOn && V.today) {
      const net = V.today.net != null ? V.today.net : V.today.earnings;
      set('oToday', esc(eur(net)));
      $('oToday').classList.toggle('neg', net < 0);
      const n = V.today.rides || 0;
      set('oTodaySub', esc(`${n} course${n > 1 ? 's' : ''}${V.today.rating ? ` · ${String(V.today.rating.toFixed(1)).replace('.', ',')} ★` : ''}`));
    }
    show('today', !!(vtcOn && V.today));

    // mini-carte
    show('map', true);
    if (SHOW.has('map')) drawMap();
  }

  // ---------------------------------------------------------------- mini-carte (cap en haut, camion aux 2/3 bas)
  const cv = $('oMap'), cx2 = cv.getContext('2d');
  function drawMap() {
    const W = cv.width, H = cv.height;
    const p = S.pos || {};
    cx2.clearRect(0, 0, W, H);
    cx2.fillStyle = '#121519';
    cx2.fillRect(0, 0, W, H);
    const mpp = 1.6 / ZOOM;                                  // mètres par pixel
    const a = 2 * Math.PI * (p.hd || 0);
    const fx = -Math.sin(a), fz = -Math.cos(a), rx = -fz, rz = fx;
    const ox = W / 2, oy = H * 0.66;
    const proj = (x, z) => { const dx = x - p.x, dz = z - p.z; return [ox + (dx * rx + dz * rz) / mpp, oy - (dx * fx + dz * fz) / mpp]; };
    const R = Math.hypot(W, H) * mpp;
    // quadrillage discret (repère de mouvement)
    cx2.strokeStyle = 'rgba(255,255,255,.05)'; cx2.lineWidth = 1;
    const g = 100, gx0 = Math.floor((p.x - R) / g) * g, gz0 = Math.floor((p.z - R) / g) * g;
    cx2.beginPath();
    for (let x = gx0; x <= p.x + R; x += g) { const [a1, b1] = proj(x, p.z - R), [a2, b2] = proj(x, p.z + R); cx2.moveTo(a1, b1); cx2.lineTo(a2, b2); }
    for (let z = gz0; z <= p.z + R; z += g) { const [a1, b1] = proj(p.x - R, z), [a2, b2] = proj(p.x + R, z); cx2.moveTo(a1, b1); cx2.lineTo(a2, b2); }
    cx2.stroke();
    cx2.lineCap = 'round'; cx2.lineJoin = 'round';
    // trace parcourue
    cx2.strokeStyle = 'rgba(164,172,183,.55)'; cx2.lineWidth = 7;
    cx2.beginPath();
    let pen = false;
    for (let i = Math.max(0, TRACE.length - 1500); i < TRACE.length; i++) {
      const t = TRACE[i];
      if (!t) { pen = false; continue; }
      if (Math.abs(t[0] - p.x) > R * 1.5 || Math.abs(t[1] - p.z) > R * 1.5) { pen = false; continue; }
      const [sx, sy] = proj(t[0], t[1]);
      if (pen) cx2.lineTo(sx, sy); else cx2.moveTo(sx, sy);
      pen = true;
    }
    cx2.stroke();
    // itinéraire
    if (ROUTE.active && ROUTE.pts) {
      const P = ROUTE.pts;
      const draw = (col, w) => {
        cx2.strokeStyle = col; cx2.lineWidth = w; cx2.beginPath(); let pn = false;
        const s0 = S.gd && ROUTE.cum ? S.gd.s - 5 : -Infinity;
        for (let i = 0; i < P.length; i += 2) {
          if (ROUTE.cum && ROUTE.cum[i / 2] < s0 && ROUTE.cum[i / 2 + 1] < s0) continue;
          if (Math.abs(P[i] - p.x) > R * 2 || Math.abs(P[i + 1] - p.z) > R * 2) { pn = false; continue; }
          const [sx, sy] = proj(P[i], P[i + 1]);
          if (pn) cx2.lineTo(sx, sy); else cx2.moveTo(sx, sy);
          pn = true;
        }
        cx2.stroke();
      };
      draw('#170c04', 15);
      draw('#ff8a1e', 10);
      const end = proj(P[P.length - 2], P[P.length - 1]);
      cx2.fillStyle = '#fff'; cx2.beginPath(); cx2.arc(end[0], end[1], 10, 0, Math.PI * 2); cx2.fill();
      cx2.fillStyle = '#0c6e4a'; cx2.beginPath(); cx2.arc(end[0], end[1], 5.5, 0, Math.PI * 2); cx2.fill();
    }
    // camion : pastille sombre + flèche blanche (plat)
    cx2.fillStyle = '#0b0d10'; cx2.beginPath(); cx2.arc(ox, oy, 22, 0, Math.PI * 2); cx2.fill();
    cx2.fillStyle = '#ffffff'; cx2.beginPath(); cx2.arc(ox, oy, 19, 0, Math.PI * 2); cx2.fill();
    cx2.fillStyle = '#ff8a1e'; cx2.beginPath(); cx2.moveTo(ox, oy - 12); cx2.lineTo(ox + 9, oy + 10); cx2.lineTo(ox, oy + 5); cx2.lineTo(ox - 9, oy + 10); cx2.closePath(); cx2.fill();
    // nord : la pastille « N » tourne avec la carte
    $('oMapNeedle').style.transform = `rotate(${(a * 180 / Math.PI).toFixed(1)}deg)`;
  }

  let dirty = true;
  setInterval(() => { render(); dirty = false; }, 100);
  connect();
})();
