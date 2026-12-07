/* RoadDeck VTC — page « appli chauffeur » de l'appli web (sans dépendance).
   Onglets : Course (demande, course en cours, carte de chaleur de la demande), Gains (comptes, 7 jours, réglages),
   Carrière (palier, catégories, objectifs de la semaine, records, badges), Historique.
   État reçu du serveur par le WebSocket (message { t: 'vtc', ... } : voir docs/vtc.md), actions par POST /api/vtc/*.
   Sons : les mêmes WAV que la voix PC (GET /api/vtc/sound/<nom>.wav), joués ici par WebAudio, sauf sur le PC quand
   la voix PC les joue déjà. Rendu plat : ni ombre, ni halo, ni flou. */
'use strict';

(function () {
  const el = (id) => document.getElementById(id);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const eur = (v) => `${(Math.round((+v || 0) * 100) / 100).toFixed(2).replace('.', ',')} €`;
  const eur0 = (v) => eur(v).replace(',00 €', ' €');
  const num = (v, d = 1) => (Math.round((+v || 0) * 10 ** d) / 10 ** d).toFixed(d).replace('.', ',');
  const rate = (v) => (v == null || !Number.isFinite(+v) ? '–' : (+v).toFixed(1).replace('.', ','));
  const km = (m) => (!Number.isFinite(m) ? '--' : m < 1000 ? `${Math.max(0, Math.round(m / 10) * 10)} m` : `${(Math.round(m / 100) / 10).toFixed(1).replace('.', ',')} km`);
  const mins = (s) => (!Number.isFinite(s) ? '' : `${Math.max(1, Math.round(s / 60))} min`);
  const dur = (s) => { s = Math.max(0, Math.round(s || 0)); const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60); return h ? `${h} h ${String(m).padStart(2, '0')}` : `${m} min`; };
  const mmss = (s) => { s = Math.max(0, Math.round(s || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const star = '<svg class="vtc-star" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2.8l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L12 17.2l-5.7 3.1 1.2-6.4-4.7-4.4 6.4-.8z"/></svg>';
  const stars = (n) => `<span class="vtc-stars" aria-label="${n} étoiles sur 5">${[1, 2, 3, 4, 5].map((i) => `<i class="${i <= n ? 'on' : ''}">${star}</i>`).join('')}</span>`;
  const KIND = { normal: '', shared: 'Partagée', booking: 'Réservation', long: 'Longue course', return: 'Objet oublié' };
  const CAT = { standard: 'Standard', confort: 'Confort', van: 'Van', premium: 'Premium' };
  const PROF = { classique: 'Classique', presse: 'Pressé', touriste: 'Touriste', soiree: 'Soirée', business: 'Business', senior: 'Senior', famille: 'Famille', etudiant: 'Étudiant' };
  const DAYS = ['dim.', 'lun.', 'mar.', 'mer.', 'jeu.', 'ven.', 'sam.'];
  const chip = (txt, cls = '') => (txt ? `<span class="vtc-chip ${cls}">${esc(txt)}</span>` : '');
  const catChip = (c) => { const id = c && (c.id || c); return id && id !== 'standard' ? chip(CAT[id] || id, `cat-${id}`) : ''; };
  const profChip = (p) => { const id = p && (p.id || p); return id && id !== 'classique' ? chip((p && p.label) || PROF[id] || id, 'prof') : ''; };

  let V = null;           // dernière vue reçue
  let expiresAt = 0;      // fin du compte à rebours de la demande (horloge locale)
  let lastPhase = null, lastRide = null;
  let cancelArm = 0;
  let tab = 'course';

  // ---------------------------------------------------------------- sons (WebAudio)
  let AC = null;
  const buffers = {};
  function ac() {
    if (!AC) { try { AC = new (window.AudioContext || window.webkitAudioContext)(); } catch { AC = null; } }
    if (AC && AC.state === 'suspended') AC.resume().catch(() => {});
    return AC;
  }
  document.addEventListener('pointerdown', () => { if (AC || (V && V.on)) { ac(); loadSounds(); } }, { passive: true });
  // WAV du serveur (portière : vrais enregistrements CC0 de server/sounds/vtc/, ouverture puis fermeture ; door-open
  // absent (404) : la portière synthétique du serveur contient déjà l'ouverture)
  function loadSounds() {
    const a = ac(); if (!a) return;
    for (const k of ['ring', 'door-open', 'door', 'done']) {
      if (buffers[k] !== undefined) continue;
      buffers[k] = null;
      fetch(`/api/vtc/sound/${k}.wav`).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject())).then((b) => new Promise((ok, ko) => a.decodeAudioData(b, ok, ko)))
        .then((buf) => { buffers[k] = buf; }).catch(() => { buffers[k] = false; });
    }
  }
  function tone(f, t0, d, amp) {
    const a = ac(); if (!a) return;
    const o = a.createOscillator(), g = a.createGain();
    o.type = 'sine'; o.frequency.value = f;
    const t = a.currentTime + t0;
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + d + 0.05);
  }
  // Sur le PC où tourne RoadDeck, la voix PC joue déjà sonnerie et portière : pas de doublon
  const pcPlays = () => typeof VOICE !== 'undefined' && VOICE.local && VOICE.pc && VOICE.pc.on && VOICE.pc.available;
  function sound(kind, delayS = 0) {
    if (pcPlays()) return;
    const a = ac(); if (!a) return;
    const b = buffers[kind];
    if (b) {
      const s = a.createBufferSource(), g = a.createGain();
      s.buffer = b; g.gain.value = kind === 'door' || kind === 'door-open' ? 0.9 : 0.7;
      s.connect(g).connect(a.destination); s.start(a.currentTime + delayS);
      return;
    }
    if (kind === 'door-open') return;
    loadSounds();
    if (kind === 'ring') for (const t of [0, 0.62]) { tone(988, delayS + t, 0.5, 0.18); tone(1319, delayS + t + 0.16, 0.6, 0.16); }
    else if (kind === 'done') { tone(784, delayS, 0.5, 0.16); tone(988, delayS + 0.12, 0.5, 0.15); tone(1175, delayS + 0.24, 0.8, 0.15); }
    // portière : pas de repli synthétique ici (l'ancien bruit était désagréable) ; le WAV arrive au prochain coup
  }

  // Portière comme sur le PC : ouverture, petit délai (le client monte ou descend), fermeture ; renvoie la fin (s)
  const DOOR_GAP_S = 0.45;
  function doorSeq(delayS = 0) {
    const o = buffers['door-open'], d = buffers.door;
    let t = delayS;
    if (o) { sound('door-open', t); t += o.duration + DOOR_GAP_S; }
    sound('door', t);
    return t + (d ? d.duration : 0.5);
  }

  // ---------------------------------------------------------------- actions
  async function act(name, body) {
    try {
      const r = await fetch(`/api/vtc/${name}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
      const j = await r.json().catch(() => ({}));
      if (j && j.vtc) onMsg(j.vtc);
      if (!r.ok && j && j.error && typeof toast === 'function') toast(j.error);
      return j;
    } catch { if (typeof toast === 'function') toast('Serveur RoadDeck injoignable'); return null; }
  }
  el('vOnline').addEventListener('click', () => { ac(); loadSounds(); act('online', { on: !(V && V.on && !V.afterRide) }); });
  el('vAccept').addEventListener('click', () => act('accept', { id: V && V.offer ? V.offer.id : undefined, source: 'appli' }));
  el('vDecline').addEventListener('click', () => act('decline', { id: V && V.offer ? V.offer.id : undefined, source: 'appli' }));
  document.querySelector('.view-vtc').addEventListener('click', (e) => {
    const b = e.target.closest('[data-vtc]');
    if (!b) return;
    const a = b.dataset.vtc;
    if (a === 'nav') { if (typeof go === 'function') go('nav'); }
    else if (a === 'guide') act('guide');
    else if (a === 'request') act('request', b.dataset.kind ? { kind: b.dataset.kind } : {});
    else if (a === 'online') { ac(); loadSounds(); act('online', { on: true }); }
    else if (a === 'pause') act('pause', { on: b.dataset.on !== '0' });
    else if (a === 'bcancel') act('booking/cancel', { id: b.dataset.id });
    else if (a === 'cat') act('settings', { cats: { [b.dataset.id]: b.dataset.on !== '1' } });
    else if (a === 'cancel') {
      if (Date.now() - cancelArm > 3000) { cancelArm = Date.now(); b.textContent = 'Confirmer l’annulation'; b.classList.add('armed'); return; }
      cancelArm = 0; act('cancel');
    }
  });
  // onglets
  el('vTabs').addEventListener('click', (e) => {
    const b = e.target.closest('[data-tab]');
    if (b) setTab(b.dataset.tab);
  });
  function setTab(t) {
    tab = t;
    for (const b of el('vTabs').querySelectorAll('[data-tab]')) { b.classList.toggle('on', b.dataset.tab === t); b.setAttribute('aria-selected', b.dataset.tab === t ? 'true' : 'false'); }
    for (const p of document.querySelectorAll('.vtc-tab')) p.classList.toggle('on', p.dataset.tab === t);
    if (t === 'historique') loadHistory();
    if (t === 'course') { heatAt = 0; drawHeat(); }
    render();
  }
  // réglages (Gains)
  const form = el('vSettings');
  let formDirty = false;
  form.addEventListener('input', () => { formDirty = true; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const body = {};
    for (const i of form.querySelectorAll('input[name]')) { const x = parseFloat(String(i.value).replace(',', '.')); if (Number.isFinite(x)) body[i.name] = x; }
    const r = await act('settings', body);
    if (r && r.ok) { formDirty = false; if (typeof toast === 'function') toast('Réglages enregistrés'); fillForm(true); }
  });
  function fillForm(force) {
    const s = V && V.finance && V.finance.settings;
    if (!s || (formDirty && !force)) return;
    for (const i of form.querySelectorAll('input[name]')) if (document.activeElement !== i && s[i.name] != null) i.value = s[i.name];
  }

  // ---------------------------------------------------------------- messages
  function onMsg(v) {
    if (!v || v.t !== 'vtc') return;
    const prev = V;
    V = v;
    if (v.offer) expiresAt = Date.now() + v.offer.expiresIn;
    // sons sur les transitions : sonnerie ; portière à la montée ; à la dépose, le client dit au revoir (1,6 s) puis la
    // portière (ouverture, délai, fermeture), puis le son de fin
    if (prev && v.phase !== lastPhase) {
      if (v.phase === 'request') sound('ring');
      if (lastPhase === 'pickup' && v.phase === 'ride') doorSeq();
      if (lastPhase === 'ride' && v.phase === 'done' && v.last && !v.last.cancelled) sound('done', Math.max(3.0, doorSeq(1.6) + 0.3));
    }
    if (prev && prev.ride && v.ride && prev.ride.id === v.ride.id) {
      const a = (prev.ride.clients || []).filter((c) => c.aboard).length, b = (v.ride.clients || []).filter((c) => c.aboard).length;
      if (b > a && v.phase === 'ride' && lastPhase === 'ride') doorSeq();                       // second client (course partagée)
      else if (b < a && v.phase === 'ride') doorSeq(1.6);                                       // première dépose d'une course partagée
    }
    lastPhase = v.phase;
    const rk = v.ride ? `${v.ride.id}|${v.ride.step}|${v.ride.hint}|${JSON.stringify(v.ride.ev)}|${v.ride.guided}` : '';
    if (rk !== lastRide) { lastRide = rk; cancelArm = 0; }
    if (prev && prev.history && v.history && (prev.history[0] || {}).id !== (v.history[0] || {}).id) histFull = null;
    render();
  }

  // ---------------------------------------------------------------- Course
  function stopRow(s, sub) {
    const cls = s.type === 'pickup' ? 'from' : s.type === 'via' ? 'via' : 'to';
    const lbl = s.type === 'pickup' ? `Prise en charge${s.who ? ` · ${s.who}` : ''}` : s.type === 'via' ? 'Passage' : s.type === 'deliver' ? `Remise de l’objet · ${s.who}` : `Dépose${s.who ? ` · ${s.who}` : ''}`;
    return `<div class="vtc-stop ${cls}${s.done ? ' done' : ''}${s.cur ? ' cur' : ''}"><span class="dot"></span><div><div class="lbl">${esc(lbl)}</div><b>${esc(s.name)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</div></div>`;
  }
  function clientRow(c, big) {
    const extra = c.party ? ` · ${c.party} pers.` : '';
    return `<div class="vtc-client${big ? ' big' : ''}"><span class="vtc-avatar">${esc((c.name || '?')[0])}</span><div class="vtc-client-n"><b>${esc(c.name)}</b><span class="vtc-rating">${star}${rate(c.rating)}${esc(extra)}</span></div>${profChip(c.profile)}</div>`;
  }
  function incidentBox(r) {
    const I = r.incident;
    if (!I) return '';
    if (I.type === 'sick' && I.state === 'ask') return `<div class="vtc-box danger"><b>Arrêt d’urgence</b><span>Le client ne se sent pas bien : arrêtez-vous dès que possible${V.hazardKnown === false ? '' : ', feux de détresse allumés'} · ${mmss(I.sinceS)}</span></div>`;
    if (I.type === 'sick' && I.state === 'stopped') return `<div class="vtc-box ok"><b>${I.quick ? 'Arrêt rapide, bien joué' : 'Arrêt effectué'}</b><span>Laissez le client respirer quelques secondes</span></div>`;
    if (I.type === 'noshow' && I.state === 'waiting') return `<div class="vtc-box warn"><b>Client absent · ${mmss(I.leftS)}</b><span>Attendez au point : passé ce délai, la course est annulée et les frais d’annulation vous sont payés</span></div>`;
    return '';
  }
  function stage(v) {
    const ph = v.phase;
    const sv = v.service || {};
    if (ph === 'offline') {
      return `<div class="vtc-idle"><div class="vtc-ring off"><svg><use href="#i-vtc"/></svg></div><h2>Vous êtes hors ligne</h2>
        <p>Passez en ligne pour recevoir des demandes : clients variés (pressés, touristes, seniors…), courses partagées, réservations et longues courses. Prise en charge et dépose à l’arrêt, feux de détresse allumés.</p>
        <button class="btn primary lg" data-vtc="online">Passer en ligne</button></div>`;
    }
    if (ph === 'idle' || ph === 'request') {
      const force = sv.state === 'force';
      const title = v.onBreak ? 'En pause' : force ? 'Pause obligatoire' : 'Recherche de courses…';
      const sub = v.onBreak ? `Aucune demande pendant la pause. Repos : ${dur(sv.restS)} sur ${dur(sv.pauseS)}.`
        : force ? `Plus de ${dur(sv.forceS)} de conduite : arrêtez-vous ${dur(sv.pauseS)} pour recevoir de nouvelles demandes.`
          : sv.state === 'advise' ? `Déjà ${dur(sv.driveS)} de conduite : une pause de ${dur(sv.pauseS)} est conseillée.`
            : v.hazardKnown === false ? 'Télémétrie sans feux de détresse : un arrêt de 5 s suffit pour la prise en charge.' : 'À l’arrivée : arrêtez-vous à moins de 30 m et allumez les feux de détresse.';
      const ev = (v.events || []).map((e) => `<span class="vtc-chip ev">${esc(e.label)}${e.detail ? ` · ${esc(e.detail)}` : ''}</span>`).join('');
      const test = typeof VOICE !== 'undefined' && VOICE.local && !v.onBreak && !force
        ? `<div class="vtc-test"><span class="lbl">Test</span><button class="btn ghost-btn" data-vtc="request">Demande</button><button class="btn ghost-btn" data-vtc="request" data-kind="shared">Partagée</button><button class="btn ghost-btn" data-vtc="request" data-kind="booking">Réservation</button><button class="btn ghost-btn" data-vtc="request" data-kind="long">Longue</button></div>` : '';
      return `<div class="vtc-idle"><div class="vtc-ring ${v.onBreak || force ? 'off' : 'on'}">${v.onBreak || force ? '' : '<i></i><i></i>'}<svg><use href="#i-${v.onBreak || force ? 'clock' : 'vtc'}"/></svg></div><h2>${title}</h2>
        <p>${esc(sub)}</p>${ev ? `<div class="vtc-chips center">${ev}</div>` : ''}
        <div class="vtc-idle-btns">${v.onBreak ? '<button class="btn primary" data-vtc="pause" data-on="0">Reprendre</button>' : '<button class="btn" data-vtc="pause" data-on="1"><svg><use href="#i-clock"/></svg>Prendre une pause</button>'}</div>${test}</div>`;
    }
    if ((ph === 'pickup' || ph === 'ride') && v.ride) {
      const r = v.ride;
      const ride = r.step === 'ride';
      const n = r.next || {};
      let box = incidentBox(r);
      if (!box) {
        let cls = 'info', b = '', s = '';
        const verb = n.type === 'pickup' ? `faire monter ${n.who}` : n.type === 'deliver' ? `rendre l’objet à ${n.who}` : `déposer ${n.who}`;
        if (r.hint === 'hazard') { cls = 'warn'; b = 'Allumez les feux de détresse'; s = `pour ${verb}`; }
        else if (r.hint === 'stop') { cls = 'warn'; b = 'Arrêtez-vous ici'; s = v.hazardKnown === false ? 'arrêt de 5 s' : 'puis feux de détresse'; }
        else if (r.hint === 'wait') { cls = 'ok'; b = n.type === 'pickup' ? `${n.who} monte…` : `${n.who} descend…`; s = 'Restez à l’arrêt'; }
        else if (r.hint === 'early') { cls = 'warn'; b = 'En avance'; s = `Réservation à ${r.booking ? r.booking.label : ''} : attendez l’heure, feux de détresse allumés`; }
        else { b = `${km(r.remM)}${Number.isFinite(r.remS) ? ` · ${mins(r.remS)}` : ''}`; s = `${n.type === 'via' ? 'jusqu’au passage' : n.type === 'pickup' ? `jusqu’à ${n.who}` : `jusqu’à la dépose de ${n.who}`}${r.guided ? '' : ' · guidage arrêté'}`; }
        box = `<div class="vtc-box ${cls}"><b>${esc(b)}</b><span>${esc(s)}</span></div>`;
      }
      const ev = r.ev || {};
      const evc = (k, l) => `<span class="vtc-ev${k ? ' bad' : ''}"><b>${k || 0}</b>${l}</span>`;
      const pr = r.presse;
      const presse = pr ? `<div class="vtc-presse${pr.elapsedS > pr.targetS ? ' late' : ''}"><span>Client pressé</span><b>${mmss(pr.elapsedS)}</b><small>objectif ${mmss(pr.targetS)}</small><div class="bar"><i style="width:${Math.min(100, (pr.elapsedS / Math.max(1, pr.targetS)) * 100).toFixed(1)}%"></i></div></div>` : '';
      const line = r.line ? `<div class="vtc-line"><span class="vtc-avatar sm">${esc((r.line.who || '?')[0])}</span><p>« ${esc(r.line.text)} »</p></div>` : '';
      const clients = (r.clients || []).filter((c) => !c.done);
      const head = ride ? (clients.filter((c) => c.aboard).length > 1 ? 'Clients à bord' : 'Client à bord') : 'En route vers le client';
      return `<div class="vtc-ride">
        <div class="vtc-ride-head"><span class="vtc-step ${ride ? 'ride' : 'pickup'}">${head}</span>${chip(KIND[r.kind], 'kind')}${catChip(r.category)}${r.booking ? chip(`Départ ${r.booking.label}`, 'kind') : ''}${r.surge ? `<span class="vtc-surge">${esc(r.surge)}</span>` : ''}<span class="grow"></span><span class="vtc-price">${eur(r.est)}</span></div>
        <div class="vtc-clients">${clients.map((c) => clientRow(c, clients.length === 1)).join('')}</div>
        ${box}${presse}${line}
        <div class="vtc-stops">${(r.stops || []).map((s) => stopRow(s, s.cur && s.type === 'via' ? 'demandé par le client' : '')).join('')}</div>
        <div class="vtc-evs">${evc(ev.speeding, 'Excès de vitesse')}${evc((ev.brake || 0) + (ev.accel || 0), 'Conduite brusque')}${evc(ev.crash, 'Chocs')}${ride ? '' : `<span class="vtc-ev${ev.late ? ' bad' : ''}"><b>${ev.late ? (ev.late > 1 ? 'Très' : 'Un peu') : 'À'}</b>${ev.late ? 'en retard' : 'l’heure'}</span>`}${r.jam ? `<span class="vtc-ev"><b>${r.jam}</b>Embouteillage${r.jam > 1 ? 's' : ''} signalé${r.jam > 1 ? 's' : ''}</span>` : ''}</div>
        <div class="vtc-actions"><button class="btn" data-vtc="nav"><svg><use href="#i-nav"/></svg>Voir le guidage</button>${r.guided ? '' : '<button class="btn" data-vtc="guide"><svg><use href="#i-route"/></svg>Relancer le guidage</button>'}<span class="grow"></span><button class="btn danger" data-vtc="cancel">Annuler la course</button></div>
      </div>`;
    }
    if (ph === 'done' && v.last) return doneView(v.last);
    return '';
  }
  const row = (a, b, c) => `<div class="vtc-row${c ? ' ' + c : ''}"><span>${esc(a)}</span><b>${esc(b)}</b></div>`;
  function doneView(l) {
    if (l.cancelled) {
      const why = l.cancelled === 'noshow' ? `${esc(l.client)} ne s’est pas présenté. Frais d’annulation : ${eur(l.cancelFee)} (net ${eur(l.net)}).`
        : l.cancelled === 'client' ? `${esc(l.client)} a annulé${l.why ? ` : ${esc(l.why)}` : ' : attente trop longue'}. Aucun paiement.` : 'Vous avez annulé la course. Aucun paiement.';
      return `<div class="vtc-idle"><div class="vtc-ring off"><svg><use href="#i-close"/></svg></div><h2>Course annulée</h2><p>${why}</p></div>`;
    }
    const d = l.detail || {};
    const ev = l.ev || {};
    const evTxt = [ev.speeding ? `${ev.speeding} excès de vitesse` : '', (ev.brake || 0) + (ev.accel || 0) ? `${(ev.brake || 0) + (ev.accel || 0)} à-coup(s)` : '', ev.crash ? `${ev.crash} choc(s)` : '', ev.late ? 'prise en charge en retard' : ''].filter(Boolean).join(' · ') || 'Aucune infraction';
    const multi = (l.clients || []).length > 1;
    const bill = multi
      ? l.clients.map((c) => row(`${c.name} · ${c.stars}★`, eur(c.fare))).join('') + row('Courses', eur(l.fare), 'sum')
      : row('Prise en charge', eur(d.base)) + row(`Distance · ${num(l.km)} km`, eur(d.km)) + row(`Durée · ${Math.round(l.min || 0)} min`, eur(d.min))
        + (l.surge ? row(l.surge, `× ${num(d.surgeK, 2)}`, 'warn') : '') + (d.catK && d.catK !== 1 ? row(CAT[l.category] || 'Catégorie', `× ${num(d.catK, 2)}`) : '')
        + (d.adj || []).map((a) => row(a.label, `${a.pct > 0 ? '+' : ''}${a.pct} %`, a.pct > 0 ? 'ok' : 'bad')).join('') + row('Course', eur(l.fare), 'sum');
    const after = (l.tip ? row('Pourboire', `+${eur(l.tip)}`, 'ok') : '') + (l.bonus ? row((l.bonuses || []).join(' · ') || 'Bonus', `+${eur(l.bonus)}`, 'warn') : '')
      + row(`Commission plateforme`, `−${eur(l.commission)}`, 'bad') + row(`Carburant · ${num(l.fuelL, 2)} L${l.fuelEst ? ' (estimé)' : ''}`, `−${eur(l.fuelCost)}`, 'bad')
      + row('Frais du véhicule', `−${eur(l.fees)}`, 'bad') + row('Bénéfice net', eur(l.net), 'net');
    const extras = [l.levelUp ? `<span class="vtc-chip up">${l.levelUp.tier ? `Palier ${esc(l.levelUp.tier)}` : `Niveau ${l.levelUp.level}`}</span>` : '',
      ...(l.unlocked || []).map((c) => `<span class="vtc-chip up">${esc(c)} débloqué</span>`), ...(l.badges || []).map((b) => `<span class="vtc-chip badge">Badge : ${esc(b)}</span>`)].join('');
    return `<div class="vtc-done">
      <div class="vtc-done-head"><span class="vtc-step ride">Course terminée</span>${chip(KIND[l.kind], 'kind')}${catChip(l.category)}<span class="grow"></span><span class="lbl">${esc(l.client)} · ${esc(l.pickup)} → ${esc(l.dest)}</span></div>
      <div class="vtc-done-main"><div><div class="vtc-total">+${eur(l.total)}</div>${l.stars != null ? stars(l.stars) : ''}<p class="vtc-comment">« ${esc(l.comment)} »</p><small>${esc(evTxt)}</small>
        <div class="vtc-xp"><b>+${l.xp || 0} XP</b>${extras}</div></div>
      <div class="vtc-bill">${bill}${after}</div></div>
    </div>`;
  }

  // ---------------------------------------------------------------- carte de chaleur de la demande
  const hc = el('vHeat');
  const heatView = typeof BaseMapView === 'function' ? new BaseMapView(false) : null;
  let heat = null, heatAt = 0, heatBusy = false, heatQuiet = 0;
  async function fetchHeat() {
    if (heatBusy) return;
    heatBusy = true;
    try { const r = await fetch('/api/vtc/heat'); if (r.ok) { heat = await r.json(); heatAt = Date.now(); } } catch {}
    heatBusy = false;
    heatQuiet = 0;
    drawHeat();
  }
  const HEAT = ['rgba(255,138,30,.22)', 'rgba(255,138,30,.4)', 'rgba(255,138,30,.62)', 'rgba(255,166,74,.88)'];
  function drawHeat() {
    if (tab !== 'course' || !hc || !hc.offsetParent) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = hc.clientWidth, H = hc.clientHeight;
    if (!W || !H) return;
    if (hc.width !== Math.round(W * dpr) || hc.height !== Math.round(H * dpr)) { hc.width = Math.round(W * dpr); hc.height = Math.round(H * dpr); }
    const ctx = hc.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#101317'; ctx.fillRect(0, 0, W, H);
    const h = heat;
    const empty = el('vHeatEmpty');
    if (!h || !h.truck) { empty.classList.remove('hidden'); empty.textContent = h ? 'Position du camion inconnue' : 'Chargement…'; return; }
    empty.classList.add('hidden');
    const s = Math.min(W, H) / 9000;          // ~9 km sur le petit côté
    const cx = h.truck.x, cz = h.truck.z;
    ctx.save();
    ctx.translate(W / 2, H / 2); ctx.scale(s, s); ctx.translate(-cx, -cz);
    if (heatView && heatView.active) {
      const c = [[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => [cx + (x - W / 2) / s, cz + (y - H / 2) / s]);
      heatView.draw(ctx, s, c, dpr);
      ctx.fillStyle = 'rgba(16,19,23,.62)'; ctx.fillRect(cx - W / s, cz - H / s, 2 * W / s, 2 * H / s);
    }
    const cell = h.cell || 900;
    for (const [x, z, w] of h.cells) {
      const lv = w >= 0.75 ? 3 : w >= 0.45 ? 2 : w >= 0.2 ? 1 : 0;
      ctx.fillStyle = HEAT[lv];
      ctx.fillRect(x + 25, z + 25, cell - 50, cell - 50);
    }
    ctx.restore();
    // événements (lieux) et camion
    for (const e of h.events || []) {
      if (!Number.isFinite(e.x)) continue;
      const x = W / 2 + (e.x - cx) * s, y = H / 2 + (e.z - cz) * s;
      if (x < -20 || y < -20 || x > W + 20 || y > H + 20) continue;
      ctx.fillStyle = '#ffd60a'; ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#f4f6f8'; ctx.font = '600 12px system-ui, sans-serif'; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillText(e.label, Math.min(W - 120, x + 10), y);
    }
    ctx.fillStyle = '#f4f6f8'; ctx.strokeStyle = '#0a0b0d'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(W / 2, H / 2, 7, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    // échelle
    ctx.fillStyle = '#f4f6f8'; ctx.fillRect(12, H - 16, 1000 * s, 3);
    ctx.font = '600 11px system-ui, sans-serif'; ctx.textBaseline = 'bottom'; ctx.fillText('1 km', 12, H - 20);
    // le fond de carte se dessine par morceaux : quelques passes de plus
    if (heatView && heatView.active && heatPasses-- > 0) requestAnimationFrame(drawHeat);
  }
  let heatPasses = 0;
  setInterval(() => {
    if (tab !== 'course' || !document.body || document.body.dataset.view !== 'vtc' || !V || !V.on) return;
    if (Date.now() - heatAt > 20000) { heatPasses = 30; fetchHeat(); }
    else if (heatView && heatView.active && heatQuiet++ < 15) { heatPasses = 4; drawHeat(); }  // fond de carte chargé par morceaux
  }, 2000);
  window.addEventListener('resize', () => { heatPasses = 10; drawHeat(); });

  // ---------------------------------------------------------------- Gains
  function accounts(v) {
    const f = v.finance || {};
    const t = f.today || {}, w = f.week || {}, T = f.totals || {};
    const col = (o, kind) => ({
      rides: o.rides, km: o.km, fare: kind === 'T' ? o.fare : o.fare != null ? o.fare : o.earnings, tips: o.tips, bonus: kind === 'T' ? o.bonuses : o.bonus,
      commission: o.commission, fuelL: o.fuelL, fuelCost: o.fuelCost, fees: o.fees, net: o.net,
    });
    const c = [col({ ...t, fare: t.earnings - (t.tips || 0) }, 'D'), col(w, 'W'), col({ ...T, rides: v.totals && v.totals.rides, km: v.totals && v.totals.km }, 'T')];
    const line = (lbl, f2, cls = '') => `<tr class="${cls}"><th>${lbl}</th>${c.map((x) => `<td>${f2(x)}</td>`).join('')}</tr>`;
    return `<table class="vtc-acc"><thead><tr><th></th><th>Aujourd’hui</th><th>Semaine</th><th>Total</th></tr></thead><tbody>
      ${line('Courses', (x) => x.rides || 0)}${line('Kilomètres', (x) => num(x.km))}
      ${line('Courses (prix)', (x) => eur(x.fare))}${line('Pourboires', (x) => eur(x.tips))}${line('Bonus', (x) => eur(x.bonus))}
      ${line('Commission', (x) => `−${eur(x.commission)}`, 'bad')}${line('Carburant', (x) => `−${eur(x.fuelCost)}<small>${num(x.fuelL)} L</small>`, 'bad')}${line('Frais du véhicule', (x) => `−${eur(x.fees)}`, 'bad')}
      ${line('Bénéfice net', (x) => eur(x.net), 'net')}</tbody></table>
      <p class="vtc-note">Commission de ${num((f.settings || {}).commissionPct, 0)} % sur le prix des courses (pas sur les pourboires). Carburant lu dans la télémétrie du jeu, au prix du litre réglé ci-contre. Semaine réelle, du lundi au dimanche.</p>`;
  }
  function daysChart(v) {
    const days = (v.finance && v.finance.days) || [];
    const max = Math.max(1, ...days.map((d) => d.net));
    return days.map((d) => {
      const dt = new Date(`${d.day}T12:00:00`);
      return `<div class="vtc-day${d.day === days[days.length - 1].day ? ' today' : ''}"><b>${d.net ? eur0(Math.round(d.net)) : ''}</b><div class="col"><i style="height:${((Math.max(0, d.net) / max) * 100).toFixed(1)}%"></i></div><span>${DAYS[dt.getDay()]} ${dt.getDate()}</span><small>${d.rides ? `${d.rides} c.` : ''}</small></div>`;
    }).join('');
  }

  // ---------------------------------------------------------------- Carrière
  function careerCard(c, v) {
    const into = c.levelNeed ? c.levelInto / c.levelNeed : 1;
    const tierP = c.nextTier ? (c.xp - c.tierFrom) / (c.nextTier.xp - c.tierFrom) : 1;
    return `<div class="vtc-tier tier-${esc(c.tier)}"><div class="vtc-medal"><svg><use href="#i-vtc"/></svg></div>
      <div class="grow"><div class="lbl">Palier</div><b>${esc(c.tierLabel)}</b><span>Niveau ${c.level} · ${c.xp} XP</span></div>
      <div class="vtc-tier-r"><div class="lbl">Note (${c.ratingN} dern.)</div><b>${star}${rate(c.rating)}</b></div></div>
      <div class="vtc-prog"><div class="vtc-prog-top"><span>Niveau ${c.level + 1}</span><b>${c.levelInto}/${c.levelNeed} XP</b></div><div class="bar"><i style="width:${(into * 100).toFixed(1)}%"></i></div></div>
      <div class="vtc-prog"><div class="vtc-prog-top"><span>${c.nextTier ? `Palier ${esc(c.nextTier.label)}` : 'Palier maximal atteint'}</span><b>${c.nextTier ? `${c.xp}/${c.nextTier.xp} XP` : ''}</b></div><div class="bar tier"><i style="width:${(tierP * 100).toFixed(1)}%"></i></div></div>
      <div class="vtc-stats3"><div><b>${c.counters ? c.counters.rides : 0}</b><span>courses</span></div><div><b>${num(c.counters ? c.counters.km : 0, 0)}</b><span>km en course</span></div><div><b>${(v.totals || {}).acceptRate == null ? '–' : `${v.totals.acceptRate} %`}</b><span>acceptation</span></div></div>`;
  }
  function cats(c) {
    return (c.categories || []).map((k) => {
      const st = !k.unlocked ? `À débloquer : palier ${esc(k.req.tier)}${k.req.rating ? `, note ${rate(k.req.rating)}` : ''}` : k.suspended ? `Suspendue : note sous ${rate(k.req.rating)}` : k.enabled ? 'Active' : 'Désactivée';
      const btn = k.unlocked && k.id !== 'standard' ? `<button class="vtc-toggle${k.enabled ? ' on' : ''}" data-vtc="cat" data-id="${esc(k.id)}" data-on="${k.enabled ? '1' : '0'}" aria-pressed="${k.enabled}" aria-label="Accepter les courses ${esc(k.label)}"><i></i></button>` : '';
      return `<div class="vtc-cat${k.unlocked ? '' : ' locked'}${k.suspended ? ' susp' : ''}"><div class="grow"><b>${esc(k.label)} <small>× ${num(k.k, 2)}</small></b><span>${esc(k.desc)}</span><small class="st">${st}</small></div>${btn}</div>`;
    }).join('');
  }
  function objectives(v) {
    const o = (v.week && v.week.objectives) || [];
    return o.map((x) => {
      const p = Math.min(1, (x.progress || 0) / x.goal);
      const pr = Number.isInteger(x.goal) && x.goal < 100 ? `${Math.min(Math.floor(x.progress || 0), x.goal)}/${x.goal}` : `${Math.round(Math.min(x.progress || 0, x.goal))}/${x.goal}`;
      return `<div class="vtc-ch${x.done ? ' done' : ''}"><div class="vtc-ch-top"><span>${esc(x.label)}</span><b>${x.done ? 'Réussi' : `${pr} · +${eur0(x.reward)} · ${x.xp} XP`}</b></div><div class="bar"><i style="width:${(p * 100).toFixed(1)}%"></i></div></div>`;
    }).join('') || '<p class="vtc-empty">Aucun objectif.</p>';
  }
  function dayLbl(k) { const d = new Date(`${k}T12:00:00`); return `${DAYS[d.getDay()]} ${d.getDate()}/${String(d.getMonth() + 1).padStart(2, '0')}`; }
  function records(c) {
    const R = c.records || {};
    const it = (lbl, val, sub) => `<div class="vtc-rec"><span class="lbl">${lbl}</span><b>${val}</b><small>${sub || ''}</small></div>`;
    return it('Meilleure course', R.bestRide ? eur(R.bestRide.total) : '–', R.bestRide ? esc(R.bestRide.client) : '')
      + it('Plus longue course', R.longestRide ? `${num(R.longestRide.km)} km` : '–', R.longestRide ? esc(R.longestRide.dest) : '')
      + it('Meilleure journée', R.bestDay ? eur(R.bestDay.net) : '–', R.bestDay ? `${dayLbl(R.bestDay.day)} · net` : '')
      + it('Plus de courses', R.bestRidesDay ? `${R.bestRidesDay.rides}` : '–', R.bestRidesDay ? dayLbl(R.bestRidesDay.day) : '')
      + it('Série 5 étoiles', `${R.bestPerfect || 0}`, 'courses d’affilée') + it('Série sans infraction', `${R.bestClean || 0}`, 'courses d’affilée');
  }
  function badges(c) {
    return (c.badges || []).map((b) => `<div class="vtc-badge${b.at ? ' on' : ''}" title="${esc(b.desc)}"><span class="ico">${b.at ? '★' : ''}</span><div><b>${esc(b.label)}</b><small>${esc(b.desc)}</small></div></div>`).join('');
  }

  // ---------------------------------------------------------------- Historique
  let histFull = null, histBusy = false;
  async function loadHistory() {
    if (histBusy) return;
    histBusy = true;
    try { const r = await fetch('/api/vtc/history'); if (r.ok) histFull = (await r.json()).history || []; } catch {}
    histBusy = false;
    render();
  }
  function history(v) {
    const h = histFull || v.history || [];
    if (!h.length) return '<p class="vtc-empty">Aucune course pour l’instant.</p>';
    let day = '';
    return h.map((r) => {
      const d = new Date(r.at);
      const dk = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const sep = dk !== day ? `<div class="vtc-hist-day">${day = dk, dayLbl(dk)}</div>` : '';
      const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
      const tags = `${chip(KIND[r.kind], 'kind')}${catChip(r.category)}${profChip(r.profile)}${(r.incidents || []).filter((x) => x !== 'jam').map((x) => chip({ sick: 'Malade', reroute: 'Destination changée', noshow: 'Absent', lost: 'Objet oublié' }[x], 'inc')).join('')}`;
      const right = r.cancelled
        ? `<span class="vtc-hist-x">${r.cancelled === 'noshow' ? `Absent · ${eur(r.cancelFee)}` : 'Annulée'}</span>`
        : `${r.stars != null ? `<span class="vtc-hist-s">${star}${r.stars}</span>` : ''}<div class="vtc-hist-e"><b>${eur(r.total)}</b><small>${r.legacy ? 'avant v2' : `net ${eur(r.net)}`}</small></div>`;
      return `${sep}<div class="vtc-hist${r.cancelled ? ' cancelled' : ''}"><span class="vtc-hist-t">${hm}</span><div class="grow"><b>${esc(r.client)}</b><small>${esc(r.pickup)} → ${esc(r.dest)}${r.km ? ` · ${num(r.km)} km` : ''}</small>${tags ? `<div class="vtc-chips">${tags}</div>` : ''}</div>${right}</div>`;
    }).join('');
  }

  // ---------------------------------------------------------------- rendu
  const setHtml = (() => { const cache = {}; return (id, html) => { if (cache[id] !== html) { cache[id] = html; el(id).innerHTML = html; } }; })();
  function render() {
    const v = V;
    if (!v) return;
    const on = v.on && !v.afterRide;
    const sw = el('vOnline');
    sw.classList.toggle('on', !!v.on);
    const dot = el('dockVtcDot');
    if (dot) dot.classList.toggle('hidden', !v.on);
    sw.setAttribute('aria-pressed', v.on ? 'true' : 'false');
    el('vOnlineTxt').textContent = v.afterRide ? 'Hors ligne après la course' : v.onBreak ? 'En pause' : on ? 'En ligne' : 'Hors ligne';
    const t = v.today || {};
    el('vToday').textContent = eur(t.net);
    el('vTodaySub').textContent = `${t.rides || 0} course${t.rides > 1 ? 's' : ''} · brut ${eur(t.earnings)}`;
    const c = v.career || {};
    const sv = v.service || {};
    if (tab === 'course') {
      el('vLevel').textContent = c.tierLabel ? `${c.tierLabel} · niv. ${c.level}` : '–';
      el('vLevelBar').style.width = `${(c.levelNeed ? (c.levelInto / c.levelNeed) * 100 : 0).toFixed(1)}%`;
      el('vRating').innerHTML = c.rating ? `${star}${rate(c.rating)}` : '–';
      el('vRatingN').textContent = c.ratingN ? `(${c.ratingN} dern.)` : '';
      el('vDrive').textContent = dur(sv.driveS);
      el('vDrive').parentElement.classList.toggle('warn', sv.state === 'advise');
      el('vDrive').parentElement.classList.toggle('bad', sv.state === 'force');
      el('vDriveSub').textContent = sv.state === 'force' ? 'pause obligatoire' : sv.state === 'advise' ? 'pause conseillée' : `pause à ${dur(sv.adviseS)}`;
      el('vAcceptRate').textContent = (v.totals || {}).acceptRate == null ? '–' : `${v.totals.acceptRate} %`;
      setHtml('vStage', stage(v));
      setHtml('vEvents', (v.events || []).map((e) => `<span class="vtc-chip ev">${esc(e.label)}${e.detail ? ` · ${esc(e.detail)}` : ''}</span>`).join('') || `<span class="vtc-note">${v.on ? 'Demande normale pour l’heure du jeu.' : 'Passez en ligne pour voir la demande.'}</span>`);
      setHtml('vBookings', (v.bookings || []).map((b) => `<div class="vtc-book"><div class="grow"><div class="lbl">Réservation · ${esc(b.label)}${b.leftS != null ? ` · dans ${dur(b.leftS)}` : ''}</div><b>${esc(b.client.name)} · ${esc(b.pickup)}</b><small>→ ${esc(b.dest)} · ${eur(b.price)}</small></div><button class="btn ghost-btn" data-vtc="bcancel" data-id="${esc(b.id)}">Annuler</button></div>`).join(''));
      setHtml('vChallenges', (v.challenges || []).map((x) => {
        const p = Math.min(1, (x.progress || 0) / x.goal);
        return `<div class="vtc-ch${x.done ? ' done' : ''}"><div class="vtc-ch-top"><span>${esc(x.label)}</span><b>${x.done ? 'Réussi' : `${Math.min(x.progress || 0, x.goal)}/${x.goal} · +${eur0(x.reward)}`}</b></div><div class="bar"><i style="width:${(p * 100).toFixed(1)}%"></i></div></div>`;
      }).join(''));
      if (v.on && Date.now() - heatAt > 20000) { heatPasses = 30; fetchHeat(); }
    } else if (tab === 'gains') {
      setHtml('vAccounts', accounts(v));
      setHtml('vDays', daysChart(v));
      fillForm(false);
    } else if (tab === 'carriere') {
      setHtml('vCareer', careerCard(c, v));
      setHtml('vCats', cats(c));
      setHtml('vWeek', objectives(v));
      el('vWeekKey').textContent = v.week ? `semaine ${v.week.key.split('-S')[1]} · du lundi au dimanche` : '';
      setHtml('vRecords', records(c));
      setHtml('vBadges', badges(c));
      el('vBadgeN').textContent = c.badges ? `${c.badges.filter((b) => b.at).length}/${c.badges.length}` : '';
    } else if (tab === 'historique') {
      setHtml('vHistory', history(v));
      const T = v.totals || {};
      el('vHistSum').textContent = `${T.rides || 0} courses · brut ${eur(T.earnings)} · net ${eur(T.net)}`;
    }
    // demande entrante : plein écran, au-dessus de toutes les vues
    const inc = el('vIncoming');
    const o = v.phase === 'request' ? v.offer : null;
    inc.classList.toggle('hidden', !o);
    if (o) {
      const key = o.id;
      if (inc.dataset.id !== key) {
        inc.dataset.id = key;
        el('vInTitle').textContent = o.kind === 'shared' ? 'Course partagée' : o.kind === 'booking' ? `Réservation · ${o.booking ? o.booking.label : ''}` : o.kind === 'long' ? 'Longue course' : o.kind === 'return' ? 'Objet oublié' : 'Nouvelle course';
        el('vInChips').innerHTML = `${catChip(o.category)}${o.event ? chip(o.event, 'ev') : ''}`;
        el('vInClient').innerHTML = (o.clients || [o.client]).map((c2) => clientRow(c2, (o.clients || []).length < 2)).join('');
        el('vInPrice').textContent = eur(o.price);
        el('vInSurge').textContent = o.surge ? `${o.surge} incluse` : o.kind === 'return' ? 'Course retour, pourboire attendu' : 'Prix estimé';
        el('vInSurge').classList.toggle('warn', !!o.surge);
        const st = o.stops || [{ type: 'pickup', name: o.pickup.name }, { type: 'drop', name: o.dest.name }];
        el('vInStops').innerHTML = st.map((s, i) => stopRow(s, i === 0 ? `à ${km(o.approachM)} · ${mins(o.approachS)}` : i === st.length - 1 ? `course de ${km(o.tripM)} · ${mins(o.tripS)}` : '')).join('');
      }
      tickCountdown();
    } else inc.dataset.id = '';
  }
  function tickCountdown() {
    const o = V && V.phase === 'request' ? V.offer : null;
    if (!o) return;
    const left = Math.max(0, expiresAt - Date.now());
    el('vInLeft').textContent = `${Math.ceil(left / 1000)} s`;
    el('vInBar').style.width = `${((left / (o.ttl || 15000)) * 100).toFixed(1)}%`;
  }
  setInterval(tickCountdown, 200);
  // compte à rebours (client absent, client pressé) : la vue serveur arrive à chaque changement ; on rafraîchit
  setInterval(() => { if (V && (V.phase === 'pickup' || V.phase === 'ride') && document.body.dataset.view === 'vtc') fetch('/api/vtc').then((r) => r.json()).then(onMsg).catch(() => {}); }, 3000);

  // ---------------------------------------------------------------- classement en ligne (pack « classement »)
  // État : GET /api/leaderboard et message WebSocket { t: 'leaderboard' } ; réglages : POST /api/leaderboard/settings ;
  // envoi : POST /api/leaderboard/send ; top 10 : GET /api/leaderboard/top?period=day|week|all. docs/classement.md
  const LB = { st: null, period: 'week', top: {}, topAt: {}, asking: false, sendMsg: '', sendCls: '' };
  const lbOn = () => !window.RDModules || RDModules.on('classement');
  const lbApi = (p, body) => fetch(`/api/leaderboard${p}`, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' })
    .then((r) => r.json().catch(() => ({ ok: false, error: `erreur ${r.status}` })).then((j) => ({ code: r.status, j })));
  const lbVisible = () => lbOn() && document.body.dataset.view === 'vtc' && tab === 'course';
  const when = (iso) => {
    const t = Date.parse(iso);
    if (!Number.isFinite(t)) return '';
    const d = new Date(t), today = new Date();
    const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    return d.toDateString() === today.toDateString() ? `aujourd’hui à ${hm}` : `${dayLbl(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`)} à ${hm}`;
  };
  function lbStatus(j) { if (j && j.t === 'leaderboard') { LB.st = j; lbRender(); } }
  function lbLoad() { if (!lbOn()) return; lbApi('').then(({ code, j }) => { if (code === 200) lbStatus(j); }).catch(() => {}); }
  function lbTop(force) {
    if (!lbVisible()) return;
    const p = LB.period;
    if (!force && LB.topAt[p] && Date.now() - LB.topAt[p] < 60e3) return;
    LB.topAt[p] = Date.now();
    lbApi(`/top?period=${p}`).then(({ j }) => { LB.top[p] = j; lbRender(); }).catch(() => { LB.top[p] = { ok: false }; lbRender(); });
  }
  function lbRender() {
    const s = LB.st;
    const on = !!(s && s.enabled);
    const t = el('vLbOn');
    t.classList.toggle('on', on);
    t.setAttribute('aria-pressed', String(on));
    el('vLbWho').textContent = on ? `Pseudo : ${s.pseudo}` : s && s.pseudo ? `Désactivé · pseudo ${s.pseudo}` : 'Désactivé';
    el('vLbForm').classList.toggle('hidden', !LB.asking);
    el('vLbSendRow').classList.toggle('hidden', !(on && s.today));
    const m = el('vLbSendMsg');
    m.textContent = LB.sendMsg;
    m.className = LB.sendCls;
    const bits = [];
    if (on) {
      bits.push(s.lastOk ? `Dernier envoi : ${when(s.lastOk.at || s.lastOk)}` : 'Aucun envoi pour le moment');
      if (s.queue && s.queue.length) bits.push(`${s.queue.length} journée${s.queue.length > 1 ? 's' : ''} en attente`);
    }
    let html = bits.length ? `<span>${esc(bits.join(' · '))}</span>` : '';
    if (s && s.lastError) html += `<span class="err">${esc(s.lastError)}</span>`;
    setHtml('vLbState', html);
    for (const b of el('vLbTabs').querySelectorAll('[data-p]')) { b.classList.toggle('on', b.dataset.p === LB.period); b.setAttribute('aria-selected', String(b.dataset.p === LB.period)); }
    const r = LB.top[LB.period];
    let top;
    if (!r) top = '<div class="vtc-note">Chargement du classement…</div>';
    else if (!r.ok) top = '<div class="vtc-note">Classement indisponible pour le moment.</div>';
    else if (!r.entries.length) top = `<div class="vtc-note">Aucune journée classée ${LB.period === 'day' ? 'aujourd’hui' : LB.period === 'week' ? 'cette semaine' : 'pour le moment'}.</div>`;
    else {
      top = r.entries.slice(0, 10).map((e) => {
        const me = r.me && e.pseudo === r.me;
        return `<div class="vtc-lb-line${me ? ' me' : ''}"><span class="rk">${esc(e.rank)}</span><div class="grow"><b>${esc(e.pseudo)}</b><small>${esc(e.rides)} course${e.rides > 1 ? 's' : ''} · ${num(e.km, 0)} km${e.rating ? ` · ${rate(e.rating)}/5` : ''}${LB.period !== 'day' && e.day ? ` · ${esc(dayLbl(e.day))}` : ''}</small></div><b class="net">${eur(e.net)}</b></div>`;
      }).join('');
    }
    setHtml('vLbTop', top);
  }
  function lbAsk(show) {
    LB.asking = show;
    el('vLbErr').textContent = '';
    lbRender();
    if (show) { const i = el('vLbPseudo'); i.value = (LB.st && LB.st.pseudo) || ''; i.focus(); }
  }
  el('vLbOn').addEventListener('click', () => {
    const s = LB.st;
    if (s && s.enabled) { lbApi('/settings', { enabled: false }).then(({ j }) => lbStatus(j.status)).catch(() => {}); return; }
    if (s && s.pseudo && !LB.asking) { lbApi('/settings', { enabled: true }).then(({ j }) => { if (j.ok) lbStatus(j.status); else lbAsk(true); }).catch(() => {}); return; }
    lbAsk(!LB.asking);
  });
  el('vLbCancel').addEventListener('click', () => lbAsk(false));
  el('vLbForm').addEventListener('submit', (e) => {
    e.preventDefault();
    lbApi('/settings', { enabled: true, pseudo: el('vLbPseudo').value }).then(({ j }) => {
      if (j.ok) { LB.asking = false; LB.top = {}; LB.topAt = {}; lbStatus(j.status); lbTop(true); } else { el('vLbErr').textContent = j.error || 'Réglage refusé.'; }
    }).catch(() => { el('vLbErr').textContent = 'Serveur RoadDeck injoignable.'; });
  });
  el('vLbSend').addEventListener('click', () => {
    LB.sendMsg = 'Envoi…'; LB.sendCls = ''; lbRender();
    lbApi('/send', {}).then(({ code, j }) => {
      if (code === 200) { LB.sendMsg = 'Envoyée'; LB.sendCls = 'ok'; LB.topAt = {}; lbTop(true); }
      else if (code === 202) { LB.sendMsg = 'En attente : nouvel essai plus tard'; LB.sendCls = ''; }
      else { LB.sendMsg = j.error || 'Envoi refusé'; LB.sendCls = 'err'; }
      if (j.status) lbStatus(j.status); else lbRender();
    }).catch(() => { LB.sendMsg = 'Serveur RoadDeck injoignable'; LB.sendCls = 'err'; lbRender(); });
  });
  el('vLbTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-p]'); if (!b) return; LB.period = b.dataset.p; lbRender(); lbTop(false); });
  window.addEventListener('rd-modules', (e) => { if (e.detail.changed.includes('classement') && lbOn()) { LB.topAt = {}; lbLoad(); lbTop(true); } });
  // la page VTC ouverte (onglet Course) : état et top à jour ; top relu toutes les minutes tant qu'il est visible
  let lbSeen = false;
  setInterval(() => { const v = lbVisible(); if (v && !lbSeen) { lbLoad(); lbTop(false); } lbSeen = v; }, 700);
  setInterval(() => lbTop(false), 15e3);
  lbLoad();
  window.VTCLB = { onMsg: lbStatus, load: lbLoad };

  window.VTCUI = { onMsg, view: () => V, setTab };
})();
