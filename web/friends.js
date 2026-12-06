/* RoadDeck — pack « amis » : panneau Convoi et amis sur la carte (serveur : server/friends.js).
 *
 * Branchements dans web/app.js (deux lignes, rien d'autre) :
 *   - réception WebSocket : if (m.t === 'friends' && window.RDFriends) RDFriends.onMsg(m);
 *   - dessin : TraceMap.draw(), juste avant le camion : if (window.RDFriends) RDFriends.draw(ctx, this);
 *     draw() ne dépend que de l'objet carte (cx, cz, scale, dpr, w, h, mini, origin(), rot()) et dessine en pixels
 *     (setTransform), donc indépendamment du rendu du fond de carte (web/basemap.js).
 * Le bouton « Convoi » (colonne de boutons de la carte) et le panneau sont créés ici, dans la vue Navigation.
 * Pack : window.RDModules ? RDModules.on('amis') : true, mis à jour par l'événement « rd-modules ».
 * Les textes venant du réseau (pseudos, missions) ne passent jamais par innerHTML.
 */
(function () {
  'use strict';

  const COLORS = ['#3ddc97', '#5aa9ff', '#ff5c8a', '#ffd60a', '#b98cff', '#30c6d1', '#9bd84a'];
  const WORLD_NAME = { idf: 'Île-de-France', europe: 'Europe' };
  const STALE_S = 20;
  const nf1 = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 1 });
  const packOn = () => (window.RDModules ? window.RDModules.on('amis') : true);

  const F = { on: false, code: '', pseudo: '', status: 'off', error: '', world: null, list: [] };
  const M = new Map(); // id -> { pseudo, color, here, fx, fz, fh, v, at, x, z, h, job, world }
  let lastStep = 0;

  function colorOf(id) {
    let h = 0;
    for (const c of String(id)) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return COLORS[h % COLORS.length];
  }
  // couleur tirée de l'identifiant (la même chez tous si possible), sinon la première libre : jamais deux amis pareils
  function freeColor(id) {
    const used = new Set([...M.values()].map((m) => m.color));
    const i0 = COLORS.indexOf(colorOf(id));
    for (let k = 0; k < COLORS.length; k++) { const c = COLORS[(i0 + k) % COLORS.length]; if (!used.has(c)) return c; }
    return COLORS[i0];
  }
  function distTxt(m) {
    if (!Number.isFinite(m)) return '';
    return m < 1000 ? `${Math.round(m / 10) * 10} m` : `${nf1.format(m / 1000)} km`;
  }
  const el = (tag, cls, txt) => { const e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; };
  const truck = () => (typeof TRUCK !== 'undefined' && TRUCK.has ? TRUCK : null);

  // ------------------------------------------------------------------ données
  function apply(v) {
    if (!v || typeof v !== 'object') return;
    for (const k of ['on', 'code', 'pseudo', 'status', 'error', 'world']) if (k in v) F[k] = v[k];
    F.list = Array.isArray(v.list) ? v.list : [];
    const now = performance.now();
    const seen = new Set();
    for (const f of F.list) {
      seen.add(f.id);
      const at = now - (f.age || 0) * 1000;
      let m = M.get(f.id);
      if (!m) { m = { x: f.x, z: f.z, h: f.heading, color: freeColor(f.id) }; M.set(f.id, m); }
      Object.assign(m, { pseudo: f.pseudo, here: !!f.here, world: f.world, fx: f.x, fz: f.z, fh: f.heading, v: f.speed || 0, at, job: f.job || '' });
      if (Math.hypot(m.x - f.x, m.z - f.z) > 3000) { m.x = f.x; m.z = f.z; m.h = f.heading; } // saut (ferry, téléportation)
    }
    for (const id of [...M.keys()]) if (!seen.has(id)) M.delete(id);
    render();
  }

  // position estimée : dernière position + avance au cap et à la vitesse annoncés (8 s au plus), puis lissage
  function step() {
    const now = performance.now();
    const dt = Math.min(0.25, (now - (lastStep || now)) / 1000);
    lastStep = now;
    const k = 1 - Math.exp(-dt * 3.5);
    for (const m of M.values()) {
      const ahead = Math.min(8, Math.max(0, (now - m.at) / 1000)) * (m.v / 3.6);
      const a = (m.fh * Math.PI) / 180;
      const tx = m.fx + Math.sin(a) * ahead, tz = m.fz - Math.cos(a) * ahead;
      m.x += (tx - m.x) * k; m.z += (tz - m.z) * k;
      const dh = ((m.fh - m.h + 540) % 360) - 180;
      m.h = (m.h + dh * k + 360) % 360;
    }
  }

  // ------------------------------------------------------------------ dessin sur la carte
  function draw(ctx, map) {
    if (!F.on || !M.size || !map || !map.w) return;
    const now = performance.now();
    if (now - lastStep > 4) step();
    const [ox, oy] = map.origin();
    const phi = map.rot(), c = Math.cos(phi), sn = Math.sin(phi), s = map.scale;
    const W = map.w, H = map.h, mini = !!map.mini;
    const me = truck();
    ctx.save();
    ctx.setTransform(map.dpr, 0, 0, map.dpr, 0, 0);
    ctx.font = `650 ${mini ? 11 : 13}px Inter, system-ui, sans-serif`;
    ctx.textBaseline = 'middle';
    for (const m of M.values()) {
      if (!m.here) continue;
      const dx = (m.x - map.cx) * s, dz = (m.z - map.cz) * s;
      let x = ox + dx * c - dz * sn, y = oy + dx * sn + dz * c;
      const stale = (now - m.at) / 1000 > STALE_S;
      const pad = 26, padR = mini ? 26 : 84;
      const off = x < pad || y < pad || x > W - padR || y > H - pad;
      if (off && mini) continue;
      ctx.globalAlpha = stale ? 0.5 : 1;
      if (off) {
        // ami hors de l'écran : pastille au bord, dans sa direction, avec la distance
        x = Math.max(pad, Math.min(W - padR, x)); y = Math.max(pad, Math.min(H - pad, y));
        ctx.fillStyle = '#0b0d10';
        ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = m.color;
        ctx.beginPath(); ctx.arc(x, y, 6.5, 0, Math.PI * 2); ctx.fill();
        const d = me ? Math.hypot(m.x - me.x, m.z - me.z) : NaN;
        label(ctx, `${m.pseudo}${Number.isFinite(d) ? ' · ' + distTxt(d) : ''}`, x, y, m.color, W, H, false);
        continue;
      }
      const r = mini ? 7 : 10.5;
      ctx.fillStyle = '#0b0d10';
      ctx.beginPath(); ctx.arc(x, y, r + 1.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = m.color;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
      // cap : flèche sombre dans la pastille (0° = nord du monde, tourne avec la carte)
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate((m.h * Math.PI) / 180 + phi);
      const q = r / 10.5;
      ctx.fillStyle = '#0b0d10';
      ctx.beginPath(); ctx.moveTo(0, -6.5 * q); ctx.lineTo(5 * q, 5 * q); ctx.lineTo(0, 2.6 * q); ctx.lineTo(-5 * q, 5 * q); ctx.closePath(); ctx.fill();
      ctx.restore();
      if (!mini || s > 0.05) label(ctx, m.pseudo, x, y, m.color, W, H, mini);
    }
    ctx.restore();
  }
  function label(ctx, text, x, y, color, W, H, mini) {
    const w = Math.ceil(ctx.measureText(text).width) + (mini ? 12 : 16), h = mini ? 18 : 22;
    let lx = Math.round(x - w / 2), ly = Math.round(y - (mini ? 12 : 16) - h);
    if (ly < 4) ly = Math.round(y + (mini ? 12 : 16));
    lx = Math.max(4, Math.min(W - w - 4, lx));
    ctx.fillStyle = 'rgba(11,13,16,0.92)';
    rr(ctx, lx, ly, w, h, h / 2); ctx.fill();
    ctx.strokeStyle = color; ctx.lineWidth = 1.5;
    rr(ctx, lx + 0.75, ly + 0.75, w - 1.5, h - 1.5, h / 2 - 0.75); ctx.stroke();
    ctx.fillStyle = '#f4f6f8';
    ctx.textAlign = 'center';
    ctx.fillText(text, lx + w / 2, ly + h / 2 + 0.5);
  }
  function rr(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }

  // ------------------------------------------------------------------ panneau « Convoi »
  const ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.8 6.5-5.8s5.9 2.2 6.5 5.8"/><path d="M15.5 4.8a3.4 3.4 0 0 1 0 6.5"/><path d="M18 14.6c2 .8 3.2 2.6 3.5 5.4"/></svg>';
  const ui = {};

  function build() {
    const wrap = document.querySelector('.view-nav .map-wrap');
    const ctrl = wrap && wrap.querySelector('.map-ctrl');
    if (!wrap || !ctrl) return false;

    const btn = el('button', 'icon-btn rdf-btn hidden');
    btn.id = 'mapFriends';
    btn.setAttribute('aria-label', 'Convoi : amis sur la carte');
    btn.title = 'Convoi : amis sur la carte';
    btn.innerHTML = ICON;
    ui.badge = el('span', 'rdf-badge hidden');
    btn.appendChild(ui.badge);
    const hud = ctrl.querySelector('#mapHud');
    ctrl.insertBefore(btn, hud || null);
    btn.onclick = () => open(ui.sheet.classList.contains('hidden'));
    ui.btn = btn;

    const sh = el('div', 'sheet rdf-sheet hidden');
    sh.id = 'friendsSheet';
    const head = el('div', 'sheet-head');
    head.appendChild(el('b', null, 'Convoi'));
    const close = el('button', 'btn icon round');
    close.setAttribute('aria-label', 'Fermer');
    close.innerHTML = '<svg><use href="#i-close"/></svg>';
    close.onclick = () => open(false);
    head.appendChild(close);
    sh.appendChild(head);
    const body = el('div', 'sheet-body');
    sh.appendChild(body);

    // pseudo
    const secP = el('div', 'sheet-sec');
    secP.appendChild(el('div', 'lbl', 'Votre pseudo'));
    const gP = el('div', 'group');
    const rowP = el('div', 'row rdf-pseudo');
    ui.pseudo = el('input', 'rdf-input grow');
    Object.assign(ui.pseudo, { type: 'text', maxLength: 20, placeholder: 'Ex. Routier_59', autocomplete: 'off', spellcheck: false });
    ui.pseudo.setAttribute('aria-label', 'Votre pseudo');
    ui.pseudoSave = el('button', 'btn', 'Enregistrer');
    ui.pseudoSave.onclick = () => post({ pseudo: ui.pseudo.value }, 'Pseudo enregistré');
    ui.pseudo.addEventListener('keydown', (e) => { if (e.key === 'Enter') ui.pseudoSave.click(); });
    rowP.append(ui.pseudo, ui.pseudoSave);
    gP.appendChild(rowP);
    secP.appendChild(gP);
    secP.appendChild(el('div', 'hint', 'Visible par les membres du convoi seulement. Aucun compte, aucune adresse e-mail.'));
    body.appendChild(secP);

    // sans convoi : créer ou rejoindre
    ui.secJoin = el('div', 'sheet-sec');
    const create = el('button', 'btn wide primary big', 'Créer un convoi');
    create.onclick = () => post({ action: 'create', pseudo: ui.pseudo.value }, 'Convoi créé : donnez le code à vos amis');
    ui.secJoin.appendChild(create);
    ui.secJoin.appendChild(el('div', 'lbl rdf-or', 'Ou rejoindre avec un code'));
    const gJ = el('div', 'group');
    const rowJ = el('div', 'row rdf-join');
    ui.codeIn = el('input', 'rdf-input rdf-code-in grow');
    Object.assign(ui.codeIn, { type: 'text', maxLength: 8, placeholder: 'K7Q-4MX', autocomplete: 'off', spellcheck: false });
    ui.codeIn.setAttribute('autocapitalize', 'characters');
    ui.codeIn.setAttribute('aria-label', 'Code du convoi');
    ui.codeIn.addEventListener('input', () => {
      const raw = ui.codeIn.value.toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, 6);
      ui.codeIn.value = raw.length > 3 ? `${raw.slice(0, 3)}-${raw.slice(3)}` : raw;
    });
    const join = el('button', 'btn', 'Rejoindre');
    join.onclick = () => post({ action: 'join', code: ui.codeIn.value, pseudo: ui.pseudo.value }, 'Convoi rejoint');
    ui.codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') join.click(); });
    rowJ.append(ui.codeIn, join);
    gJ.appendChild(rowJ);
    ui.secJoin.appendChild(gJ);
    ui.secJoin.appendChild(el('div', 'hint', 'Le code se partage de vive voix ou par message. Jusqu’à 16 routiers par convoi.'));
    body.appendChild(ui.secJoin);

    // dans un convoi : code, état, membres, quitter
    ui.secIn = el('div', 'sheet-sec hidden');
    const card = el('div', 'rdf-card');
    const cl = el('div', 'grow');
    cl.appendChild(el('div', 'lbl', 'Code du convoi'));
    ui.code = el('div', 'rdf-code', '---');
    cl.appendChild(ui.code);
    card.appendChild(cl);
    const copy = el('button', 'btn', 'Copier');
    copy.onclick = () => {
      const t = F.code;
      const done = () => toastMsg('Code copié');
      if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(t).then(done, () => toastMsg(`Code : ${t}`));
      else toastMsg(`Code : ${t}`);
    };
    card.appendChild(copy);
    ui.secIn.appendChild(card);
    ui.status = el('div', 'rdf-status');
    ui.secIn.appendChild(ui.status);
    ui.secIn.appendChild(el('div', 'lbl', 'Membres'));
    ui.members = el('div', 'group rdf-members');
    ui.secIn.appendChild(ui.members);
    const leave = el('button', 'btn wide danger', 'Quitter le convoi');
    leave.onclick = () => post({ action: 'leave' }, 'Convoi quitté');
    ui.secIn.appendChild(leave);
    body.appendChild(ui.secIn);

    ui.off = el('div', 'hint hidden', 'Le pack « Amis sur la carte » est désactivé.');
    body.appendChild(ui.off);

    wrap.appendChild(sh);
    ui.sheet = sh;
    return true;
  }

  function toastMsg(t) { if (typeof toast === 'function') toast(t); }

  function open(on) {
    if (!ui.sheet) return;
    if (on) {
      const dest = document.getElementById('destSheet');
      if (dest) dest.classList.add('hidden');
      if (!ui.pseudo.value) ui.pseudo.value = F.pseudo || '';
      refresh();
    }
    ui.sheet.classList.toggle('hidden', !on);
    ui.btn.classList.toggle('active', !!on);
  }

  const STATUS = {
    ok: 'Connecté au convoi',
    waiting: 'En attente d’amis…',
    offline: 'Hors ligne',
    error: 'Problème',
    idle: '',
    off: '',
  };

  function render() {
    if (!ui.sheet && !build()) return;
    const on = F.on && packOn();
    ui.btn.classList.toggle('hidden', !on);
    if (!on && !ui.sheet.classList.contains('hidden')) open(false);
    ui.off.classList.toggle('hidden', on);
    const here = F.list.filter((f) => f.here).length;
    ui.badge.textContent = String(here);
    ui.badge.classList.toggle('hidden', !F.code || !here);
    ui.btn.classList.toggle('rdf-in', !!F.code);
    if (document.activeElement !== ui.pseudo && F.pseudo && !ui.pseudo.value) ui.pseudo.value = F.pseudo;
    ui.secJoin.classList.toggle('hidden', !on || !!F.code);
    ui.secIn.classList.toggle('hidden', !on || !F.code);
    if (!F.code) return;
    ui.code.textContent = F.code;
    ui.status.textContent = '';
    const dot = el('i', `rdf-dot s-${F.status}`);
    ui.status.appendChild(dot);
    ui.status.appendChild(el('span', null, [STATUS[F.status] || '', F.error].filter(Boolean).join(' · ')));
    // membres : soi-même puis les amis, du plus proche au plus loin
    ui.members.textContent = '';
    const me = truck();
    const self = el('div', 'row rdf-member rdf-self');
    self.appendChild(el('i', 'rdf-swatch'));
    const st = el('div', 'grow');
    st.appendChild(el('b', null, `${F.pseudo || 'Vous'} (vous)`));
    st.appendChild(el('small', null, F.world ? `Carte ${WORLD_NAME[F.world] || F.world}` : 'Carte inconnue'));
    self.appendChild(st);
    ui.members.appendChild(self);
    const rows = F.list.map((f) => {
      const m = M.get(f.id);
      const d = f.here && me && m ? Math.hypot(m.x - me.x, m.z - me.z) : f.dist;
      return { f, m, d: f.here && Number.isFinite(d) ? d : Infinity };
    }).sort((a, b) => a.d - b.d);
    for (const { f, m, d } of rows) {
      const row = el(f.here ? 'button' : 'div', 'row rdf-member');
      const sw = el('i', 'rdf-swatch');
      sw.style.background = (m && m.color) || colorOf(f.id);
      row.appendChild(sw);
      const t = el('div', 'grow');
      t.appendChild(el('b', null, f.pseudo));
      const bits = [];
      if (!f.here) bits.push(`Autre carte (${WORLD_NAME[f.world] || f.world})`);
      else if (Number.isFinite(d)) bits.push(distTxt(d));
      if (f.age > STALE_S) bits.push(`vu il y a ${f.age} s`);
      else if (f.speed > 2) bits.push(`${f.speed} km/h`);
      else bits.push('à l’arrêt');
      if (f.job) bits.push(f.job);
      t.appendChild(el('small', null, bits.join(' · ')));
      row.appendChild(t);
      if (f.here) {
        row.appendChild(el('span', 'rdf-go', 'Voir'));
        row.onclick = () => {
          if (typeof mainMap === 'undefined' || !m) return;
          mainMap.setFollow(false);
          mainMap.cx = m.x; mainMap.cz = m.z;
          open(false);
        };
      }
      ui.members.appendChild(row);
    }
    if (!rows.length) {
      const r = el('div', 'row rdf-empty');
      r.appendChild(el('small', null, 'Personne d’autre pour l’instant. Les amis apparaissent dès qu’ils roulent avec RoadDeck et ce code.'));
      ui.members.appendChild(r);
    }
  }

  // ------------------------------------------------------------------ échanges avec le serveur local
  let busy = false;
  function post(body, okMsg) {
    if (busy) return;
    busy = true;
    fetch('/api/friends', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      .then((r) => r.json().then((j) => ({ ok: r.ok && j.ok !== false, j })))
      .then(({ ok, j }) => {
        apply(j);
        if (ok && body.action === 'leave') ui.codeIn.value = '';
        if (ok && 'pseudo' in body && j.pseudo) ui.pseudo.value = j.pseudo;
        toastMsg(ok ? okMsg : j.error || 'Action impossible');
      })
      .catch(() => toastMsg('RoadDeck injoignable'))
      .finally(() => { busy = false; });
  }
  function refresh() {
    return fetch('/api/friends', { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).then((j) => { if (j) apply(j); }).catch(() => {});
  }

  window.addEventListener('rd-modules', () => { refresh(); render(); });
  // distances du panneau : rafraîchies pendant qu'il est ouvert
  setInterval(() => { if (ui.sheet && !ui.sheet.classList.contains('hidden')) render(); }, 2000);

  window.RDFriends = { onMsg: apply, draw, open, refresh, state: () => ({ ...F, list: F.list.slice() }) };
  render();
  refresh();
})();
