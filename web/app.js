/* RoadDeck — appli web (sans dépendance) */
'use strict';

const $ = (id) => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const DAYS = ['Lundi', 'Mardi', 'Mercredi', 'Jeudi', 'Vendredi', 'Samedi', 'Dimanche'];
const DAYS_SHORT = ['Lun.', 'Mar.', 'Mer.', 'Jeu.', 'Ven.', 'Sam.', 'Dim.'];
const TITLES = { home: 'Accueil', drive: 'Conduite', nav: 'Navigation', job: 'Mission', truck: 'Camion', radio: 'Radio', vtc: 'RoadDeck VTC' };
const nfInt = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 });
const nf1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const money = new Intl.NumberFormat('fr-FR', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });

// ------------------------------------------------------------------ formats
function hhmm(min) {
  if (!Number.isFinite(min) || min < 0) return '--:--';
  const m = Math.floor(min) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}
function dayName(min, short) {
  if (!Number.isFinite(min) || min < 0) return '';
  const d = Math.floor(min / 1440) % 7;
  return (short ? DAYS_SHORT : DAYS)[d];
}
function duration(min) {
  if (!Number.isFinite(min)) return '--';
  min = Math.max(0, Math.round(min));
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60), m = min % 60;
  if (h >= 48) return `${Math.floor(h / 24)} j ${h % 24} h`;
  return `${h} h ${String(m).padStart(2, '0')}`;
}
function dist(m) {
  if (!Number.isFinite(m) || m <= 0) return '--';
  if (m < 1000) return `${Math.round(m / 10) * 10} m`;
  if (m < 100000) return `${nf1.format(m / 1000)} km`;
  return `${nfInt.format(m / 1000)} km`;
}
function gearLabel(g) {
  if (g > 0) return String(g);
  if (g < 0) return 'R' + (g < -1 ? -g : '');
  return 'N';
}
function setText(el, txt) {
  if (typeof el === 'string') el = $(el);
  if (el && el.textContent !== txt) el.textContent = txt;
}
function toggle(el, cls, on) {
  if (typeof el === 'string') el = $(el);
  if (el) el.classList.toggle(cls, !!on);
}

// ------------------------------------------------------------------ vues
let view = 'home';
function go(v) {
  if (!TITLES[v]) v = 'home';
  view = v;
  document.body.dataset.view = v;
  setText('sbTitle', TITLES[v]);
  document.querySelectorAll('.dock button').forEach((b) => b.classList.toggle('active', b.dataset.go === v));
  try { localStorage.setItem('rd.view', v); } catch {}
  if (history.replaceState) history.replaceState(null, '', '#' + v);
  if (S) render(S);
  requestAnimationFrame(() => { mainMap.resize(); miniMap.resize(); });
}
document.addEventListener('click', (e) => {
  const t = e.target.closest('[data-go]');
  if (t) go(t.dataset.go);
});

let toastTimer = 0;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 3200);
}

// ------------------------------------------------------------------ connexion
let S = null;            // dernier état reçu
let ws = null;
let lastMsgAt = 0;
let retry = 0;
let lastMode = null;
const TRACE = { pts: [], version: 0 };

function wsUrl() {
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/ws`;
}

function connect() {
  try { ws && ws.close(); } catch {}
  ws = new WebSocket(wsUrl());
  ws.onopen = () => { retry = 0; lastMsgAt = Date.now(); };
  ws.onmessage = (ev) => {
    lastMsgAt = Date.now();
    let m;
    try { m = JSON.parse(ev.data); } catch { return; }
    if (window.RDModules) RDModules.onMsg(m);   // packs activables (web/modules.js)
    if (window.GPSPRO) GPSPRO.onMsg(m);   // pack « GPS de pro » (web/gpspro.js)
    if (m.t === 'friends' && window.RDFriends) RDFriends.onMsg(m);   // pack « amis » : convoi (web/friends.js)
    if (m.t === 'leaderboard' && window.VTCLB) VTCLB.onMsg(m);   // pack « classement » (web/vtc.js)
    if (window.RDX) RDX.onMsg(m);   // packs radars, carnet, livreur, auto-école (web/extras.js)
    if (m.t === 'hello') {
      onHello(m);
    } else if (m.t === 'voice') {
      VOICE.tts = m.tts || null; // voix RoadDeck changée sur voix.html
      voiceUi();
    } else if (m.t === 'ingame') {
      INGAME = m.ingame || null;  // écran GPS en jeu : réglage changé depuis un appareil
      ingameUi();
    } else if (m.t === 'pcvoice') {
      VOICE.pc = m.pc || null;   // voix sur le PC changée (réglages d'un appareil)
      voiceUi();
    } else if (m.t === 'vtc') {
      if (window.VTCUI && (!window.RDModules || RDModules.on('vtc'))) VTCUI.onMsg(m);  // RoadDeck VTC (web/vtc.js)
    } else if (m.t === 'route') {
      onRoute(m);
    } else if (m.t === 'trace') {
      if (m.reset) { TRACE.pts = []; TRACE.version++; }
      addTrace(m.pts || []);
    } else if (m.t === 'state') {
      if (m.trace) addTrace(m.trace);
      onState(m);
    }
  };
  ws.onclose = () => {
    ws = null;
    const delay = Math.min(5000, 500 * 2 ** retry++);
    setTimeout(connect, delay);
    updateConn();
  };
  ws.onerror = () => { try { ws.close(); } catch {} };
}

function addTrace(list) {
  for (const p of list) {
    if (p && p.reset) { TRACE.pts = []; TRACE.version++; continue; }
    TRACE.pts.push(p);
  }
}

function connState() {
  if (!ws || ws.readyState !== 1 || Date.now() - lastMsgAt > 4000) return 'offline';
  return S ? S.mode : 'offline';
}
function updateConn() {
  const st = connState();
  const el = $('sbConn');
  if (el.dataset.state !== st) el.dataset.state = st;
  setText('sbConnText', st === 'live' ? 'En direct' : st === 'demo' ? 'Démo' : 'Hors ligne');
}
// Chien de garde : si plus rien n'arrive, on force une reconnexion
setInterval(() => {
  updateConn();
  if (ws && ws.readyState === 1 && Date.now() - lastMsgAt > 6000) {
    try { ws.close(); } catch {}
  }
}, 1000);

function onState(s) {
  S = s;
  embedIdle(s);
  onGuidance(s);
  if (lastMode && lastMode !== s.mode) {
    toast(s.mode === 'live' ? 'Données du jeu reçues : En direct' : 'Plus de données du jeu : mode Démo');
  }
  lastMode = s.mode;
  mapTarget(s);
  render(s);
}

// ------------------------------------------------------------------ jauge
const G = { cx: 150, cy: 150, r: 118, start: 135, sweep: 270, max: 130 };
function polar(a, r) {
  const rad = (a * Math.PI) / 180;
  return [G.cx + r * Math.cos(rad), G.cy + r * Math.sin(rad)];
}
function arc(a0, a1, r) {
  const [x0, y0] = polar(a0, r), [x1, y1] = polar(a1, r);
  const large = a1 - a0 > 180 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}
function speedAngle(v) { return G.start + (G.sweep * clamp(v, 0, G.max)) / G.max; }
(function buildGauge() {
  const svg = $('dGauge');
  svg.querySelector('.g-track').setAttribute('d', arc(G.start, G.start + G.sweep, G.r));
  const ticks = svg.querySelector('.g-ticks');
  let html = '';
  for (let v = 0; v <= G.max; v += 10) {
    const a = speedAngle(v), major = v % 20 === 0;
    const [x0, y0] = polar(a, G.r - 16), [x1, y1] = polar(a, G.r - (major ? 28 : 22));
    html += `<line class="${major ? 'major' : ''}" x1="${x0}" y1="${y0}" x2="${x1}" y2="${y1}"/>`;
    if (major) {
      const [tx, ty] = polar(a, G.r - 42);
      html += `<text x="${tx}" y="${ty}">${v}</text>`;
    }
  }
  ticks.innerHTML = html;
})();
let gaugeShown = -1;
function renderGauge(speed, limit) {
  const v = Math.round(speed);
  if (v !== gaugeShown) {
    gaugeShown = v;
    const fill = document.querySelector('#dGauge .g-fill');
    fill.setAttribute('d', v > 0.2 ? arc(G.start, speedAngle(speed), G.r) : '');
  }
  const lim = document.querySelector('#dGauge .g-limit');
  if (limit > 0) {
    const a = speedAngle(limit);
    lim.setAttribute('d', arc(a - 1.2, a + 1.2, G.r));
  } else lim.setAttribute('d', '');
}

function renderLimit(id, limit, speed) {
  const el = $(id);
  const has = limit > 0;
  toggle(el, 'none', !has);
  toggle(el, 'over', has && speed > limit + 3);
  setText(el.firstElementChild, has ? String(limit) : '--');
}

// ------------------------------------------------------------------ rendu
const DMG = [
  ['engine', 'Moteur'], ['trans', 'Transmission'], ['cabin', 'Cabine'], ['chassis', 'Châssis'],
  ['wheels', 'Roues'], ['trailer', 'Remorque'], ['cargo', 'Cargaison'],
];
(function buildDmg() {
  $('cDmg').innerHTML = DMG.map(([k, l]) =>
    `<div class="dmg-row"><span class="lbl">${l}</span><div class="bar"><i id="dm-${k}"></i></div><span id="dmt-${k}">--</span></div>`).join('');
})();

function render(s) {
  const speed = s.speedKmh;
  const sp = String(Math.round(speed));

  // Barre de statut + dock
  setText('sbTime', hhmm(s.gameTime));
  setText('sbDay', dayName(s.gameTime, true));
  toggle('sbPause', 'hidden', !s.paused);
  setText($('dockSpeed').firstElementChild, sp);
  updateConn();

  if (view === 'home') renderHome(s, sp);
  else if (view === 'drive') renderDrive(s, sp);
  else if (view === 'nav') renderNav(s, sp);
  else if (view === 'job') renderJob(s);
  else if (view === 'truck') renderTruck(s);
}

// Heure d'arrivée : « Jeu. 12:10 » -> jour en petit (sur sa propre ligne en portrait), heure en grand
function setEta(id, txt) {
  const el = $(id);
  if (!el || el.dataset.eta === txt) return;
  el.dataset.eta = txt;
  const i = txt.lastIndexOf(' ');
  if (i < 0) { el.textContent = txt; return; }
  el.innerHTML = `<span class="eta-day">${escHtml(txt.slice(0, i))}</span>${escHtml(txt.slice(i + 1))}`;
}
function etaText(s) {
  if (!(s.nav.timeS > 0)) return '--:--';
  const eta = s.gameTime + s.nav.timeS / 60;
  const sameDay = Math.floor(eta / 1440) === Math.floor(s.gameTime / 1440);
  return (sameDay ? '' : dayName(eta, true) + ' ') + hhmm(eta);
}

function dueInfo(s) {
  const j = s.job;
  if (!j.active || !(j.deadline > 0) || j.deadline > 4e9) return { due: 'Sans échéance', left: '', late: false };
  const left = j.deadline - s.gameTime;
  return {
    due: `${dayName(j.deadline, true)} ${hhmm(j.deadline)}`,
    left: left >= 0 ? `Reste ${duration(left)}` : `En retard de ${duration(-left)}`,
    late: left < 0,
  };
}

function renderHome(s, sp) {
  setText('hSpeed', sp);
  renderLimit('hLimit', s.limitKmh, s.speedKmh);
  setText('hGear', gearLabel(s.gear));
  const cc = s.cruiseKmh > 1;
  toggle('hCruise', 'hidden', !cc);
  if (cc) setText('hCruise', `Régulateur ${Math.round(s.cruiseKmh)}`);

  const gps = gpsInfo(s);
  setText('hNavDist', gps ? dist(gps.rem) : dist(s.nav.distM));
  setEta('hNavEta', gps ? gps.eta : etaText(s));
  renderTileMan(s);

  if (s.job.active) {
    setText('hJobDst', s.job.dstCity || '--');
    setText('hJobCargo', [s.job.cargo, s.job.dstCompany].filter(Boolean).join(' · ') || ' ');
    const d = dueInfo(s);
    setText('hJobDue', d.left || d.due);
  } else {
    setText('hJobDst', 'Aucune mission');
    setText('hJobCargo', 'Conduite libre');
    setText('hJobDue', ' ');
  }

  const pct = s.fuel.pct;
  setText('hFuelPct', pct == null ? `${Math.round(s.fuel.l)} L` : `${Math.round(pct * 100)} %`);
  const fb = $('hFuelBar');
  fb.style.width = `${(pct ?? 0) * 100}%`;
  fb.className = pct != null && pct < 0.15 ? 'bad' : pct != null && pct < 0.3 ? 'warn' : 'ok';
  setText('hFuelRange', `Autonomie ${s.fuel.rangeKm > 0 ? nfInt.format(s.fuel.rangeKm) : '--'} km`);

  setText('hClock', hhmm(s.gameTime));
  setText('hClockDay', DAYS[Math.floor(s.gameTime / 1440) % 7] || ' ');
  setText('hRest', s.restStop > 0 ? `Repos dans ${duration(s.restStop)}` : 'Repos : --');
}

function renderDrive(s, sp) {
  setText('dSpeed', sp);
  setText('dGear', gearLabel(s.gear));
  renderGauge(s.speedKmh, s.limitKmh);
  renderLimit('dLimit', s.limitKmh, s.speedKmh);

  const cc = s.cruiseKmh > 1;
  toggle('dCruiseBox', 'on', cc);
  setText('dCruise', cc ? `${Math.round(s.cruiseKmh)} km/h` : 'Arrêt');

  setText('dRpm', nfInt.format(Math.round(s.rpm / 10) * 10));
  const rr = clamp(s.rpm / (s.rpmMax || 2500), 0, 1);
  const bar = $('dRpmBar');
  bar.style.width = `${rr * 100}%`;
  bar.style.setProperty('--rpmw', `${rr > 0 ? 100 / rr : 100}%`);
  $('dThr').style.width = `${clamp(s.throttle, 0, 1) * 100}%`;
  $('dBrk').style.width = `${clamp(s.brake, 0, 1) * 100}%`;

  const L = s.lights;
  const hz = L.hazard;
  toggle('dBlinkL', 'armed', L.left || hz);
  toggle('dBlinkR', 'armed', L.right || hz);
  toggle('dBlinkL', 'on', L.leftOn);
  toggle('dBlinkR', 'on', L.rightOn);

  toggle('tLow', 'on-green', L.low && !L.high);
  toggle('tHigh', 'on-blue', L.high);
  toggle('tPark', 'on-red', s.parkBrake);
  toggle('tHaz', 'on-amber', hz);
  toggle('tEng', 'on-amber', !s.engine && s.electric);
  setText('tRet', `R${s.retarder}`);
  toggle('tRet', 'on-blue', s.retarder > 0 || s.motorBrake);
}

function renderNav(s, sp) {
  const gps = gpsInfo(s);
  toggle('nTag1', 'hidden', !gps);
  if (gps) {
    setText('nDist', dist(gps.rem));
    setText('nTime', duration(gps.gameMin));
    setText('nTimeReal', gps.realMin != null ? `(≈ ${duration(gps.realMin)} réelles)` : '');
    setEta('nEta', gps.eta);
  } else {
    setText('nDist', dist(s.nav.distM));
    setText('nTime', s.nav.timeS > 0 ? duration(s.nav.timeS / 60) : '--');
    setText('nTimeReal', '');
    setEta('nEta', etaText(s));
  }
  setText('nSpeed', sp);
  renderLimit('nLimit', s.limitKmh, s.speedKmh);
}

function renderJob(s) {
  const j = s.job;
  toggle('jEmpty', 'hidden', j.active);
  toggle('jGrid', 'hidden', !j.active);
  if (!j.active) return;
  setText('jSrcCity', j.srcCity || '--');
  setText('jSrcCo', j.srcCompany || ' ');
  setText('jDstCity', j.dstCity || '--');
  setText('jDstCo', j.dstCompany || ' ');
  const total = j.plannedKm * 1000;
  const remain = s.nav.distM;
  if (total > 0 && remain > 0) {
    const p = clamp(1 - remain / total, 0, 1);
    $('jProg').style.width = `${p * 100}%`;
    setText('jProgTxt', `${dist(remain)} restants · ${Math.round(p * 100)} %`);
  } else {
    $('jProg').style.width = '0%';
    setText('jProgTxt', remain > 0 ? `${dist(remain)} restants` : 'Itinéraire non défini');
  }
  setText('jCargo', j.cargo || '--');
  setText('jMass', j.massKg > 0 ? `${nf1.format(j.massKg / 1000)} t` : '--');
  setText('jIncome', j.income > 0 ? money.format(j.income) : '--');
  const d = dueInfo(s);
  setText('jDue', d.due);
  setText('jDueLeft', d.left || ' ');
  toggle('jDueLeft', 'late', d.late);
  setText('jDmg', `${nf1.format(j.cargoDamage * 100)} %`);
  setText('jKm', j.plannedKm > 0 ? `${nfInt.format(j.plannedKm)} km` : '--');
}

function renderTruck(s) {
  setText('cName', [s.truck.brand, s.truck.name].filter(Boolean).join(' ') || 'Camion');
  setText('cPlate', s.truck.plate.replace(/<[^>]*>/g, '').trim());
  const pct = s.fuel.pct;
  const tank = $('cTank');
  tank.style.height = `${(pct ?? 0) * 100}%`;
  toggle(tank, 'low', pct != null && pct < 0.15);
  setText('cTankPct', pct == null ? '--' : `${Math.round(pct * 100)} %`);
  setText('cFuel', s.fuel.cap > 0 ? `${nfInt.format(s.fuel.l)} / ${nfInt.format(s.fuel.cap)} L` : `${nfInt.format(s.fuel.l)} L`);
  setText('cRange', s.fuel.rangeKm > 0 ? `${nfInt.format(s.fuel.rangeKm)} km` : '--');
  setText('cCons', s.fuel.l100 > 0 ? `${nf1.format(s.fuel.l100)} L/100` : '--');
  toggle('cFuelWarn', 'hidden', !s.fuel.warn);

  const w = { ...s.wear, cargo: s.job.cargoDamage };
  for (const [k] of DMG) {
    const v = clamp(w[k] || 0, 0, 1);
    const bar = $('dm-' + k);
    bar.style.width = `${Math.max(v * 100, v > 0 ? 2 : 0)}%`;
    bar.className = v < 0.1 ? 'ok' : v < 0.3 ? 'warn' : 'bad';
    setText('dmt-' + k, `${Math.round(v * 100)} %`);
  }
  setText('cOdo', `${nfInt.format(s.odoKm)} km`);
  setText('cWater', s.waterTemp ? `${Math.round(s.waterTemp)} °C` : '--');
  setText('cAir', s.airPressure ? `${nf1.format(s.airPressure * 0.0689476)} bar` : '--');
  setText('cBat', s.battery ? `${nf1.format(s.battery)} V` : '--');
  setText('cTrailer', s.trailer.connected ? (s.trailer.name || 'Attelée') : 'Non attelée');
}

// ------------------------------------------------------------------ carte « trace »
const TRUCK = { x: 0, z: 0, hd: 0, tx: 0, tz: 0, thd: 0, has: false };
function mapTarget(s) {
  const { x, z, hd } = s.pos;
  if (x === 0 && z === 0) return;
  TRUCK.tx = x; TRUCK.tz = z; TRUCK.thd = hd;
  if (!TRUCK.has || Math.hypot(x - TRUCK.x, z - TRUCK.z) > 800) {
    TRUCK.x = x; TRUCK.z = z; TRUCK.hd = hd; TRUCK.has = true;
  }
}
function stepTruck(dt) {
  const k = clamp(dt * 12, 0, 1);
  TRUCK.x += (TRUCK.tx - TRUCK.x) * k;
  TRUCK.z += (TRUCK.tz - TRUCK.z) * k;
  let d = TRUCK.thd - TRUCK.hd;
  if (d > 0.5) d -= 1;
  if (d < -0.5) d += 1;
  TRUCK.hd = (TRUCK.hd + d * k + 1) % 1;
}

const NICE = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];

// ------------------------------------------------------------------ fond de carte « Île-de-France Map »
// Tuiles publiques d'idf-map.fr, servies par le proxy/cache du serveur (/idfmap/...), repli direct sinon.
// Calibration du site : px = (X - x1) / (x2 - x1) * 256 * 2^8, py = (Z - y1) / (y2 - y1) * 256 * 2^8
// (X = coordonnée monde x du jeu, Z = coordonnée monde z ; nord = -z = haut de la carte).
const IDF_DIRECT = 'https://idf-map.fr/map_files';
const IDF_NATIVE = 8;
const IDF_WORLD_PX = 256 * 2 ** IDF_NATIVE;
// Emprise réellement dessinée (mesurée sur les tuiles 0.1.6 : x -13 564..23 283, z -5 460..7 897) + marge
const IDF_ZONE = { x0: -14600, x1: 24300, z0: -6500, z1: 8900 };
const IDF = { state: 'idle', info: null, version: null, base: null, direct: false, enabled: true };
try { IDF.enabled = localStorage.getItem('rd.idfmap') !== '0'; } catch {}

async function idfJson(url) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 8000);
  try {
    const r = await fetch(url, { cache: 'no-cache', signal: ctl.signal });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    return await r.json();
  } finally { clearTimeout(t); }
}
function idfLatest(list) {
  const parts = (v) => v.split('.').map(Number);
  return (list || []).filter((v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => { const x = parts(a), y = parts(b); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2]; })[0];
}
async function loadIdf() {
  if (IDF.state !== 'idle' || !window.L) return;
  IDF.state = 'loading';
  for (const root of ['idfmap', IDF_DIRECT]) {   // proxy local d'abord, puis idf-map.fr en direct (CORS *)
    try {
      const vers = await idfJson(`${root}/versions.json`);
      const v = idfLatest(Array.isArray(vers) ? vers : vers.versions);
      if (!v) throw new Error('aucune version');
      const info = await idfJson(`${root}/${v}/TileMapInfo.json`);
      if (![info.x1, info.x2, info.y1, info.y2].every(Number.isFinite) || info.x2 <= info.x1 || info.y2 <= info.y1) throw new Error('calibration invalide');
      Object.assign(IDF, { state: 'ready', info, version: v, base: `${root}/${v}/Tiles`, direct: root === IDF_DIRECT });
      return;
    } catch {}
  }
  IDF.state = 'error';
  setTimeout(() => { IDF.state = 'idle'; }, 60000); // nouvel essai dans une minute
}
function inIdf(x, z) {
  if (!(x >= IDF_ZONE.x0 && x <= IDF_ZONE.x1 && z >= IDF_ZONE.z0 && z <= IDF_ZONE.z1)) return false;
  const i = IDF.info; // une fois la calibration chargée, on reste aussi dans l'emprise des tuiles
  return !i || (x >= i.x1 && x <= i.x2 && z >= i.y1 && z <= i.y2);
}

// Carte Leaflet « esclave » : la vue (centre, échelle, rotation) est pilotée par TraceMap,
// Leaflet ne fait que charger et placer les tuiles. La rotation « cap en haut » est faite en CSS
// sur un conteneur carré plus grand que la vue, centré sur le point d'origine.
class IdfLayer {
  constructor(host) {
    this.host = host;
    this.map = null;
    this.shown = false;
    this.D = 0;
    this.tf = '';
    this.zi = undefined;
  }
  create() {
    const i = IDF.info;
    const map = L.map(this.host, {
      crs: L.CRS.Simple, zoomControl: false, attributionControl: false,
      dragging: false, touchZoom: false, scrollWheelZoom: false, doubleClickZoom: false, boxZoom: false, keyboard: false,
      zoomSnap: 0, zoomAnimation: false, fadeAnimation: false, markerZoomAnimation: false, inertia: false,
      minZoom: -4, maxZoom: IDF_NATIVE + 2,
    });
    const bounds = L.latLngBounds(map.unproject([0, IDF_WORLD_PX], IDF_NATIVE), map.unproject([IDF_WORLD_PX, 0], IDF_NATIVE));
    const layer = L.tileLayer(`${IDF.base}/{z}/{x}/{y}.png`, {
      tileSize: 256, minNativeZoom: i.minZoom ?? 0, maxNativeZoom: i.maxZoom ?? IDF_NATIVE, minZoom: -4, maxZoom: IDF_NATIVE + 2,
      noWrap: true, bounds, keepBuffer: 3, updateWhenIdle: false, updateWhenZooming: false,
    });
    // Repli direct vers idf-map.fr si le proxy local n'a pas pu fournir une tuile
    layer.on('tileerror', (e) => {
      if (IDF.direct || !e.tile || e.tile.dataset.direct) return;
      e.tile.dataset.direct = '1';
      e.tile.src = `${IDF_DIRECT}/${IDF.version}/Tiles/${e.coords.z}/${e.coords.x}/${e.coords.y}.png`;
    });
    // Au changement de niveau, garder les tuiles affichées jusqu'à l'arrivée des nouvelles
    // (par défaut, viewprereset les retire toutes d'un coup : écran vide un instant).
    layer._invalidateAll = () => {};
    layer.addTo(map);
    this.map = map;
  }
  // Renvoie true si le fond de carte est affiché
  update(show, cx, cz, scale, ox, oy, phi, W, H) {
    if (show && (IDF.state !== 'ready' || !window.L)) show = false;
    if (show !== this.shown) {
      this.shown = show;
      this.host.classList.toggle('on', show);
    }
    if (!show) return false;
    if (!this.map) this.create();
    const map = this.map, i = IDF.info;
    // Leaflet reste à un zoom ENTIER (niveau de tuiles) : un setView à zoom différent passe par
    // _resetView, qui retire et redemande toutes les tuiles (clignotement). Le facteur
    // fractionnaire restant est appliqué en CSS (scale), et les déplacements passent par panBy.
    const zoom = Math.log2((scale * (i.x2 - i.x1)) / 256);
    let zi = this.zi;
    if (zi === undefined || Math.abs(zoom - zi) > 0.6) zi = Math.max(-4, Math.min(IDF_NATIVE + 2, Math.round(zoom)));
    const k = Math.pow(2, zoom - zi);             // échelle CSS restante (~0,66 à 1,5)
    // côté du conteneur carré (pixels Leaflet) couvrant la vue tournée, avec hystérésis
    const need = (2 * Math.max(Math.hypot(ox, oy), Math.hypot(W - ox, oy), Math.hypot(ox, H - oy), Math.hypot(W - ox, H - oy)) + 4) / k;
    if (!(this.D >= need && this.D <= need * 1.3)) {
      this.D = Math.ceil(need * 1.12);
      this.host.style.width = `${this.D}px`;
      this.host.style.height = `${this.D}px`;
      map.invalidateSize({ pan: false });
    }
    const D = this.D;
    // point visé en pixels Leaflet au niveau zi
    const f = Math.pow(2, zi - IDF_NATIVE);
    const px = ((cx - i.x1) / (i.x2 - i.x1)) * IDF_WORLD_PX * f;
    const py = ((cz - i.y1) / (i.y2 - i.y1)) * IDF_WORLD_PX * f;
    if (zi !== this.zi || !map._loaded) {
      this.zi = zi;
      map.setView(map.unproject([px, py], zi), zi, { animate: false, reset: true });
      this.resets = (this.resets || 0) + 1;
    } else {
      const c = map.project(map.getCenter(), zi);
      const dx = px - c.x, dy = py - c.y;
      if (Math.abs(dx) >= 1 || Math.abs(dy) >= 1) map.panBy([Math.round(dx), Math.round(dy)], { animate: false }); // gros saut : panBy fait lui-même un reset
    }
    // résidu sub-pixel compensé en CSS pour rester aligné sur la trace (canvas)
    const c = map.project(map.getCenter(), zi);
    const rx = c.x - px, ry = c.y - py;
    const tf = `translate(${(ox - D / 2).toFixed(2)}px, ${(oy - D / 2).toFixed(2)}px) rotate(${phi.toFixed(4)}rad) scale(${k.toFixed(5)}) translate(${rx.toFixed(2)}px, ${ry.toFixed(2)}px)`;
    if (tf !== this.tf) { this.tf = tf; this.host.style.transform = tf; }
    return true;
  }
}

class TraceMap {
  constructor(canvas, opts = {}) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.mini = !!opts.mini;
    this.scale = opts.scale || 0.08;     // pixels par mètre
    if (!this.mini) { const s = parseFloat(localStorage.getItem('rd.mapScale')); if (s > 0) this.scale = clamp(s, 0.004, 3); }
    this.follow = true;
    this.headingUp = false;
    this.cx = 0; this.cz = 0;
    this.path = null; this.pathVer = -1; this.pathLen = 0; this.penUp = true;
    this.w = 0; this.h = 0; this.dpr = 1;
    this.pointers = new Map();
    this.tiles = opts.tiles ? new IdfLayer(opts.tiles) : null;
    this.base = new BaseMapView(this.mini);   // fond de carte généré depuis le jeu (basemap.js)
    this.attrib = opts.attrib || null;
    this.attribHtml = this.attrib ? this.attrib.innerHTML : '';
    this.attribKind = '';
    this.tilesOn = false;
    this.onLongPress = opts.onLongPress || null;
    this.userZoomAt = -1e9;
    new ResizeObserver(() => this.resize()).observe(canvas);
    if (opts.interactive) this.bindInput();
  }
  resize() {
    const r = this.c.getBoundingClientRect();
    this.dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.w = r.width; this.h = r.height;
    const W = Math.max(1, Math.round(r.width * this.dpr)), H = Math.max(1, Math.round(r.height * this.dpr));
    if (this.c.width !== W || this.c.height !== H) { this.c.width = W; this.c.height = H; }
  }
  syncPath() {
    if (this.pathVer !== TRACE.version) {
      this.pathVer = TRACE.version; this.path = new Path2D(); this.pathLen = 0; this.penUp = true;
    }
    const pts = TRACE.pts;
    for (let i = this.pathLen; i < pts.length; i++) {
      const p = pts[i];
      if (!p) { this.penUp = true; continue; }
      if (this.penUp) { this.path.moveTo(p[0], p[1]); this.penUp = false; } else this.path.lineTo(p[0], p[1]);
    }
    this.pathLen = pts.length;
  }
  rot() { return this.headingUp ? TRUCK.hd * 2 * Math.PI : 0; }
  origin() { return [this.w / 2, this.headingUp ? this.h * 0.66 : this.h / 2]; }
  // Coordonnées monde (x, z) d'un point de l'écran (relatif au canevas)
  screenToWorld(sx, sy) {
    const [ox, oy] = this.origin();
    const r = -this.rot();
    const dx = (sx - ox) / this.scale, dy = (sy - oy) / this.scale;
    return { x: this.cx + dx * Math.cos(r) - dy * Math.sin(r), z: this.cz + dx * Math.sin(r) + dy * Math.cos(r) };
  }
  zoom(f, auto) {
    if (!auto) this.userZoomAt = performance.now();
    this.scale = clamp(this.scale * f, 0.004, 3);
    // Le zoom choisi par l'utilisateur est gardé (et mémorisé), jamais écrasé par un zoom auto
    if (!auto && !this.mini) { try { localStorage.setItem('rd.mapScale', String(this.scale)); } catch (e) {} }
    this.updateScaleBar();
  }
  updateScaleBar() {
    if (this.mini) return;
    let d = NICE[0];
    for (const n of NICE) { if (n * this.scale <= 130) d = n; }
    $('mapScaleBar').style.width = `${Math.round(d * this.scale)}px`;
    setText('mapScaleTxt', d >= 1000 ? `${d / 1000} km` : `${d} m`);
  }
  bindInput() {
    const c = this.c;
    let last = null;
    const dist2 = () => { const [a, b] = [...this.pointers.values()]; return Math.hypot(a.x - b.x, a.y - b.y); };
    let lp = null; // appui long
    const cancelLp = () => { if (lp) { clearTimeout(lp.t); lp = null; } };
    c.addEventListener('pointerdown', (e) => {
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      last = this.pointers.size === 2 ? dist2() : null;
      cancelLp();
      if (this.pointers.size === 1 && this.onLongPress) {
        const r = c.getBoundingClientRect();
        const sx = e.clientX - r.left, sy = e.clientY - r.top;
        lp = { x0: e.clientX, y0: e.clientY, t: setTimeout(() => { lp = null; this.onLongPress(this.screenToWorld(sx, sy)); }, 650) };
      }
    });
    c.addEventListener('pointermove', (e) => {
      if (lp && Math.hypot(e.clientX - lp.x0, e.clientY - lp.y0) > 10) cancelLp();
    });
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointermove', (e) => {
      const p = this.pointers.get(e.pointerId);
      if (!p) return;
      const dx = e.clientX - p.x, dy = e.clientY - p.y;
      p.x = e.clientX; p.y = e.clientY;
      if (this.pointers.size === 2) {
        const d = dist2();
        if (last) this.zoom(d / last);
        last = d;
      } else if (this.pointers.size === 1 && (Math.abs(dx) + Math.abs(dy) > 0)) {
        if (this.follow && Math.abs(dx) + Math.abs(dy) < 2) return;
        this.setFollow(false);
        const r = -this.rot();
        const wx = (dx * Math.cos(r) - dy * Math.sin(r)) / this.scale;
        const wz = (dx * Math.sin(r) + dy * Math.cos(r)) / this.scale;
        this.cx -= wx; this.cz -= wz;
      }
    });
    const up = (e) => { cancelLp(); this.pointers.delete(e.pointerId); last = this.pointers.size === 2 ? dist2() : null; };
    c.addEventListener('pointerup', up);
    c.addEventListener('pointercancel', up);
    c.addEventListener('wheel', (e) => { e.preventDefault(); this.zoom(Math.exp(-e.deltaY * 0.0015)); }, { passive: false });
    c.addEventListener('dblclick', () => this.zoom(1.6));
  }
  setFollow(on) {
    this.follow = on;
    if (!this.mini) toggle('mapFollow', 'active', on);
  }
  draw() {
    const ctx = this.ctx, W = this.w, H = this.h, s = this.scale;
    if (!W || !H) return;
    this.syncPath();
    if (this.follow) { this.cx = TRUCK.x; this.cz = TRUCK.z; }
    if (!this.mini) autoZoom(this);
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    const [ox, oy] = this.origin();
    const phi = this.rot();

    // Fond de carte : carte générée depuis le jeu (par défaut), sinon tuiles idf-map.fr si le camion
    // (ou, sans position, le centre de la vue) est dans leur zone (choix « idf », ou repli sans carte générée)
    const baseOn = this.base.active;
    let tilesOn = false;
    if (this.tiles) {
      const idfSrc = BASEMAP.src === 'idf' || (BASEMAP.src === 'local' && !baseOn);
      const want = idfSrc && (TRUCK.has ? inIdf(TRUCK.x, TRUCK.z) : inIdf(this.cx, this.cz));
      if (want && IDF.state === 'idle') loadIdf();
      tilesOn = this.tiles.update(want, this.cx, this.cz, s, ox, oy, phi, W, H);
    }
    const attribKind = baseOn ? 'local:' + BASEMAP.world : tilesOn ? 'idf' : '';
    if (attribKind !== this.attribKind) {
      this.attribKind = attribKind;
      if (this.attrib) {
        toggle(this.attrib, 'hidden', !attribKind);
        if (baseOn) this.attrib.textContent = `Carte : générée depuis le jeu${BASEMAP.world === 'idf' ? ' (mod Paris Suburbs)' : ''}`;
        else this.attrib.innerHTML = this.attribHtml;
      }
      toggle(this.c.parentElement, 'map-on', !!attribKind);
    }
    tilesOn = tilesOn || baseOn;
    this.tilesOn = tilesOn;
    ctx.save();
    ctx.translate(ox, oy);
    ctx.rotate(phi);
    ctx.scale(s, s);
    ctx.translate(-this.cx, -this.cz);

    if (baseOn) this.base.draw(ctx, s, [[0, 0], [W, 0], [0, H], [W, H]].map(([x, y]) => { const p = this.screenToWorld(x, y); return [p.x, p.z]; }), this.dpr);

    // Quadrillage (seulement sans fond de carte)
    let g = NICE[NICE.length - 1];
    for (const n of NICE) { if (n * s >= 55) { g = n; break; } }
    const R = Math.hypot(W, H) / s;
    ctx.lineWidth = 1 / s;
    ctx.strokeStyle = tilesOn ? 'rgba(0,0,0,0)' : 'rgba(255,255,255,0.045)';
    ctx.beginPath();
    for (let x = Math.floor((this.cx - R) / g) * g; x <= this.cx + R; x += g) { ctx.moveTo(x, this.cz - R); ctx.lineTo(x, this.cz + R); }
    for (let z = Math.floor((this.cz - R) / g) * g; z <= this.cz + R; z += g) { ctx.moveTo(this.cx - R, z); ctx.lineTo(this.cx + R, z); }
    ctx.stroke();

    // Trace parcourue : retirée à la demande de l'utilisateur (réactivable via localStorage rd.trace=1)
    if (this.path && this.pathLen && localStorage.getItem('rd.trace') === '1') {
      ctx.lineJoin = 'round'; ctx.lineCap = 'round';
      ctx.strokeStyle = tilesOn ? 'rgba(90,169,255,0.28)' : 'rgba(90,169,255,0.18)';
      ctx.lineWidth = (this.mini ? 9 : 14) / s;
      ctx.stroke(this.path);
      ctx.strokeStyle = '#5aa9ff';
      ctx.lineWidth = (this.mini ? 3.5 : 5) / s;
      ctx.stroke(this.path);
      ctx.strokeStyle = 'rgba(220,235,255,0.75)';
      ctx.lineWidth = 1.2 / s;
      ctx.stroke(this.path);
      const first = TRACE.pts.find((p) => p);
      if (first) {
        ctx.fillStyle = '#34dbb4';
        ctx.beginPath(); ctx.arc(first[0], first[1], 6 / s, 0, Math.PI * 2); ctx.fill();
      }
    }

    drawRoute(ctx, s, this.mini, this);
    if (window.RDFriends) RDFriends.draw(ctx, this);   // amis du convoi, sous le camion (web/friends.js, dessin en pixels)

    // Camion
    if (TRUCK.has) {
      const a = TRUCK.hd * 2 * Math.PI;
      ctx.translate(TRUCK.x, TRUCK.z);
      ctx.rotate(-a);
      ctx.scale(1 / s, 1 / s);
      const k = this.mini ? 0.8 : 1;
      // pastille blanche bordée d'un filet sombre + flèche orange : rendu plat, sans halo ni ombre
      ctx.fillStyle = '#0b0d10';
      ctx.beginPath(); ctx.arc(0, 0, 16.7 * k, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.arc(0, 0, 15.5 * k, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = '#ff7a00';
      ctx.beginPath();
      ctx.moveTo(0, -10.5 * k); ctx.lineTo(8 * k, 8.5 * k); ctx.lineTo(0, 4.2 * k); ctx.lineTo(-8 * k, 8.5 * k); ctx.closePath();
      ctx.fill();
    }
    ctx.restore();

    // Noms des villes (carte générée), droits même en « cap en haut »
    if (baseOn) {
      const c = Math.cos(phi), sn = Math.sin(phi);
      const toScreen = (x, z) => { const dx = (x - this.cx) * s, dz = (z - this.cz) * s; return [ox + dx * c - dz * sn, oy + dx * sn + dz * c]; };
      this.base.labels(ctx, s, W, H, toScreen, TRUCK.has ? toScreen(TRUCK.x, TRUCK.z) : null);
    }

    // Repère nord : le pictogramme du bouton « orientation » tourne avec la carte
    if (!this.mini) {
      const deg = Math.round((phi * 180) / Math.PI);
      if (deg !== this.northDeg) {
        this.northDeg = deg;
        const ic = $('mapRot').firstElementChild;
        if (ic) ic.style.transform = deg ? `rotate(${deg}deg)` : '';
      }
    }
  }
}

const mainMap = new TraceMap($('map'), { interactive: true, scale: 0.12, tiles: $('mapTiles'), attrib: $('mapAttrib') });
const miniMap = new TraceMap($('miniMap'), { mini: true, scale: 0.07, tiles: $('miniTiles'), attrib: $('miniAttrib') });
mainMap.updateScaleBar();
mainMap.setFollow(true);
mainMap.onLongPress = (w) => startPick(w);
// Les boutons de la carte pilotent aussi l'écran GPS de la cabine (ingameView) : zoom par paliers, recentrer =
// zoom automatique par défaut, boussole = même orientation que cette carte
$('mapIn').onclick = () => { mainMap.zoom(1.5); ingameView({ zoom: 'in' }); };
$('mapOut').onclick = () => { mainMap.zoom(1 / 1.5); ingameView({ zoom: 'out' }); };
$('mapFollow').onclick = () => { mainMap.setFollow(true); ingameView({ reset: true }); };
// Bouton « couches » : carte générée depuis le jeu -> tuiles idf-map.fr (repli) -> pas de fond (réglage rd.mapsrc)
const MAPSRC_TITLE = { local: 'Fond de carte : généré depuis le jeu', idf: 'Fond de carte : Île-de-France Map (idf-map.fr)', off: 'Fond de carte : désactivé' };
function idfUi() {
  IDF.enabled = BASEMAP.src !== 'off';
  toggle('mapLayer', 'active', BASEMAP.src !== 'off');
  $('mapLayer').title = MAPSRC_TITLE[BASEMAP.src];
}
$('mapLayer').onclick = () => {
  BASEMAP.src = { local: 'idf', idf: 'off', off: 'local' }[BASEMAP.src] || 'local';
  try { localStorage.setItem('rd.mapsrc', BASEMAP.src); } catch {}
  idfUi();
  toast({ local: `Carte générée depuis le jeu${bmWorldName() ? ' : ' + bmWorldName() : ''}`, idf: 'Carte Île-de-France Map (idf-map.fr), dans sa zone', off: 'Fond de carte désactivé (trace seule)' }[BASEMAP.src]);
};
idfUi();
function setHeadingUp(on) {
  mainMap.headingUp = !!on;
  toggle('mapRot', 'active', mainMap.headingUp);
  setText('mapModeTxt', mainMap.headingUp ? 'Cap en haut' : 'Nord en haut');
}
$('mapRot').onclick = () => { setHeadingUp(!mainMap.headingUp); ingameView({ north: !mainMap.headingUp }); };
// HUD vitesse projeté sur le pare-brise en jeu (mod RoadDeck HUD) : affiché / masqué en direct par roaddeck_screen.dll
$('mapHud').onclick = () => {
  const hud = !!(INGAME && INGAME.hud === false);
  ingameView({ hud }, (j) => toast(j.hud ? 'HUD pare-brise affiché' : 'HUD pare-brise masqué (nécessite un HUD compatible)'));
};

let lastFrame = performance.now();
function frame(now) {
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  stepTruck(dt);
  if (view === 'nav') {
    mainMap.draw();
    toggle('mapEmpty', 'hidden', TRUCK.has);
  } else if (view === 'home') miniMap.draw();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ------------------------------------------------------------------ GPS : itinéraire, guidage, destination, voix
// L'itinéraire est calculé et suivi par le serveur (graphe routier d'Île-de-France Map) ; l'appli dessine,
// affiche le bandeau de manœuvre et fait les annonces vocales (logique partagée avec le serveur : announcer.js).
const ROUTE = { active: false, v: -1, pts: null, cum: null, mans: [], dest: null, length: 0, path: null, n: 0 };
const { lowerFirst } = RdAnnouncer;
const ANN = new RdAnnouncer.Announcer((t, urgent) => say(t, urgent), { prefetch: (t) => ttsPrefetch(t) });
let GD = null;
let INGAME = null;        // réglages de l'écran GPS en jeu (serveur) : { big, zoom, north, hud }            // dernier état de guidage reçu { v, st, s, rem, remT, off, ni }
let HTTPS_URL = null;

function onHello(m) {
  INGAME = m.ingame || null;
  ingameUi();
  VOICE.tts = m.tts || null;
  VOICE.pc = m.pc || null;
  VOICE.local = !!m.local;
  voiceUi();
  if (m.https) {
    try {
      const u = new URL(m.https);
      HTTPS_URL = `https://${location.hostname}:${u.port}${location.pathname}${location.hash}`;
    } catch { HTTPS_URL = m.https; }
  }
  httpsHintUi();
}

function onRoute(m) {
  const was = ROUTE.active;
  const ev = ANN.route(m); // annonces : départ, recalcul (announcer.js)
  ROUTE.v = m.v;
  ROUTE.active = !!m.active;
  if (!m.active) {
    Object.assign(ROUTE, { pts: null, cum: null, mans: [], rings: [], geom: null, dest: null, length: 0, path: null, n: 0 });
    GD = null;
    if (was) {
      guidanceEnded();
    }
    renderGpsAll();
    return;
  }
  ROUTE.pts = m.pts;
  ROUTE.cum = m.cum;
  ROUTE.n = m.cum.length;
  ROUTE.mans = m.maneuvers || [];
  ROUTE.rings = m.rings || [];
  ROUTE.geom = null;
  ROUTE.dest = m.dest;
  ROUTE.length = m.length;
  ROUTE.timeS = m.timeS;
  ROUTE.cut = -1;
  GD = { v: m.v, st: 'ok', s: 0, rem: m.length, remT: m.timeS, off: 0, ni: 0 };
  if (ev === 'start') guidanceStarted(m);
  else if (ev === 'recalc') gpsStatus('Itinéraire recalculé', 2500);
  renderGpsAll();
}

let headingUpBefore = null;
function guidanceStarted(m) {
  // Cap en haut pendant le guidage (l'état précédent est rétabli à la fin)
  if (headingUpBefore === null) headingUpBefore = mainMap.headingUp;
  setHeadingUp(true);
  mainMap.setFollow(true);
  mainMap.userZoomAt = -1e9;
  document.body.classList.add('gps-on');
  if (m.dest.source === 'mission') {
    toast(`Destination de la mission : ${m.dest.name}`);
    gpsStatus(`Destination : ${m.dest.name}`, 10000);
  }
}
function guidanceEnded() {
  document.body.classList.remove('gps-on');
  if (headingUpBefore !== null) { setHeadingUp(headingUpBefore); headingUpBefore = null; }
  mainMap.updateScaleBar();
}

// Distances / temps calculés sur l'itinéraire
function gpsInfo(s) {
  if (!ROUTE.active || !GD) return null;
  const ts = s && s.timeScale > 0 ? s.timeScale : 19;  // échelle de temps du jeu (1 s réelle = ts s de jeu)
  const gameMin = (GD.remT * ts) / 60;
  const eta = s ? s.gameTime + gameMin : NaN;
  const sameDay = s && Math.floor(eta / 1440) === Math.floor(s.gameTime / 1440);
  return {
    rem: Math.max(0, GD.rem),
    gameMin,
    realMin: GD.remT / 60,
    eta: s ? (sameDay ? '' : dayName(eta, true) + ' ') + hhmm(eta) : '--:--',
  };
}
function nextMan() {
  if (!ROUTE.active || !GD) return null;
  const i = clamp(GD.ni, 0, ROUTE.mans.length - 1);
  const m = ROUTE.mans[i];
  if (!m) return null;
  return { m, i, d: Math.max(0, m.s - GD.s), then: ROUTE.mans[i + 1] || null };
}
function gpsDist(m) {
  if (m < 15) return 'Maintenant';
  if (m < 1000) return `${m < 200 ? Math.round(m / 10) * 10 : Math.round(m / 50) * 50} m`;
  return `${nf1.format(m / 1000)} km`;
}

// ---- pictogrammes de manœuvre (SVG 48×48, trait blanc sur le vert du bandeau)
function manSvg(m, color = '#ffffff') {
  if (!m) return '';
  const t = m.type;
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
      // Tout tient dans le carré 48 × 48 avec 3 unités de marge, quels que soient l'angle et le numéro de sortie :
      // anneau centré (24, 22), entrée par le bas, trajet parcouru (sens antihoraire) en trait plein, flèche de
      // sortie dont la pointe reste à 19 du centre. Les sorties vers l'arrière sont ramenées à 135° pour ne pas
      // recouvrir la branche d'entrée (demi-tour : à gauche, comme le sens de rotation).
      const C = 24, CY = 22, R = 9.5, RT = 19, HL = 7, HW = 6;
      let deg = m.angle || 0;
      if (Math.abs(deg) >= 178) deg = -135;
      deg = clamp(deg, -135, 135);
      const a = (deg * Math.PI) / 180, sx = Math.sin(a), sy = -Math.cos(a);
      const P = (r) => `${(C + sx * r).toFixed(2)} ${(CY + sy * r).toFixed(2)}`;
      const travel = 180 - deg; // degrés parcourus sur l'anneau, sens antihoraire à l'écran
      const ex = (C + sx * R).toFixed(2), ey = (CY + sy * R).toFixed(2);
      body = `<circle cx="${C}" cy="${CY}" r="${R}" fill="none" stroke="${color}" stroke-width="3.5" opacity=".38"/>` +
        line(`M${C} 42 V${CY + R}`) +
        line(`M${C} ${CY + R} A${R} ${R} 0 ${travel > 180 ? 1 : 0} 0 ${ex} ${ey}`, 4.5) +
        line(`M${ex} ${ey} L${P(RT - HL + 0.5)}`, 4.5) +
        `<path d="M${P(RT)} L${(C + sx * (RT - HL) - sy * HW).toFixed(2)} ${(CY + sy * (RT - HL) + sx * HW).toFixed(2)} L${(C + sx * (RT - HL) + sy * HW).toFixed(2)} ${(CY + sy * (RT - HL) - sx * HW).toFixed(2)}Z" fill="${color}"/>`;
      if (m.exit) {
        const t = String(m.exit).slice(0, 2), fs = t.length > 1 ? 9 : 11.5;
        body += `<text x="${C}" y="${(CY + fs * 0.36).toFixed(2)}" text-anchor="middle" font-size="${fs}" font-weight="800" fill="${color}" font-family="Inter RD,system-ui,sans-serif">${t}</text>`;
      }
      return `<svg viewBox="0 0 48 48" overflow="hidden">${body}</svg>`;
    }
    case 'arrive': body = `<path d="M24 43s-11-10.5-11-19a11 11 0 0 1 22 0c0 8.5-11 19-11 19z" fill="${color}"/><circle cx="24" cy="23.5" r="4.2" fill="#0c6e4a"/>`; break;
    default: body = line('M24 42 V12') + head(24, 12, 0, -1);
  }
  return `<svg viewBox="0 0 48 48">${left ? `<g transform="translate(48 0) scale(-1 1)">${body}</g>` : body}</svg>`;
}
function setIcon(el, m, color) {
  const key = m ? `${m.type}:${m.exit || ''}:${m.angle || 0}` : '';
  if (el.dataset.k === key) return;
  el.dataset.k = key;
  el.innerHTML = manSvg(m, color);
}

// ---- bandeau de manœuvre (vue Navigation) et vignette de l'accueil
const FOLLOW_M = 2000; // au-delà, le bandeau affiche « Suivez la route » plutôt que la manœuvre lointaine
function followNext(m) {
  if (m.type === 'arrive') return 'jusqu’à destination';
  return `Puis ${lowerFirst(m.short || m.text)}${m.dir ? ` · ${m.dir}` : ''}`;
}
function renderGpsBanner() {
  const nm = nextMan();
  if (window.GPSPRO) GPSPRO.banner(nm);   // voies, panneau, route actuelle (web/gpspro.js)
  toggle('gpsBanner', 'hidden', !nm || PICK.on);
  if (!nm) return;
  const arrived = GD.st === 'arrived';
  toggle('gpsBanner', 'arrived', arrived);
  toggle('gpsBanner', 'off', GD.st === 'off');
  // Prochaine manœuvre lointaine : « Suivez la route » + distance, la manœuvre elle-même en petit (comme un GPS)
  const far = !arrived && nm.d > FOLLOW_M;
  setIcon($('gbIcon'), arrived ? { type: 'arrive' } : far ? { type: 'continue' } : nm.m);
  setText('gbDist', arrived ? 'Arrivé' : gpsDist(nm.d));
  setText('gbText', arrived ? (ROUTE.dest && ROUTE.dest.name) || 'Destination atteinte' : far ? 'Suivez la route' : nm.m.short || nm.m.text);
  const dir = arrived ? '' : far ? followNext(nm.m) : nm.m.dir ? `Direction ${nm.m.dir}` : '';
  toggle('gbDir', 'hidden', !dir);
  setText('gbDir', dir || ' ');
  const then = !arrived && !far && nm.then && nm.then.s - nm.m.s < 600 ? nm.then : null;
  toggle('gbThen', 'hidden', !then);
  if (then) setIcon($('gbThenIcon'), then, '#ffffff');
  if (GD.st === 'off') gpsStatus('Hors itinéraire…');
  else if (statusUntil < Date.now()) toggle('gpsStatus', 'hidden', true);
}
let statusUntil = 0;
function gpsStatus(txt, ms) {
  const el = $('gpsStatus');
  setText(el, txt);
  el.classList.remove('hidden');
  statusUntil = Date.now() + (ms || 1200);
}
function renderTileMan() {
  const nm = nextMan();
  toggle('hMan', 'hidden', !nm);
  if (!nm) return;
  const arrived = GD.st === 'arrived';
  const far = !arrived && nm.d > FOLLOW_M;
  setIcon($('hManIcon'), arrived ? { type: 'arrive' } : far ? { type: 'continue' } : nm.m);
  setText('hManDist', arrived ? 'Arrivé' : gpsDist(nm.d));
  setText('hManText', arrived ? 'Destination atteinte' : far ? `Suivez la route · ${followNext(nm.m)}` : (nm.m.short || nm.m.text) + (nm.m.dir ? ` · ${nm.m.dir}` : ''));
}
function renderGpsAll() {
  renderGpsBanner();
  renderTileMan();
  sheetUi();
  if (S) render(S);
}

// ---- dessin de l'itinéraire (appelé par TraceMap.draw dans le repère monde)
// Même géométrie que l'écran GPS en jeu (web/routegeom.js) : itinéraire lissé (léger sur route, courbe propre dans
// les carrefours, anneau des ronds-points), posé dans une chaussée grise plus large que lui, de la teinte de la route
// qu'il emprunte (la route reste visible de chaque côté). Seule la partie à venir est dessinée (pas de trace derrière
// le camion). Fenêtre recalculée quand le camion avance, quand l'échelle change ou quand des cellules arrivent.
function routeIndex(s) {
  const cum = ROUTE.cum;
  let lo = 0, hi = cum.length - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (cum[m] <= s) lo = m; else hi = m; }
  return lo;
}
function routeGeom(map, prog) {
  const s = map.scale, mpp = 1 / s;
  const sb = Math.round(Math.log2(mpp) * 3);                      // palier d'échelle (≈ 26 %)
  const win = Math.max(1200, (2.4 * Math.hypot(map.w, map.h)) / s); // m d'itinéraire à préparer devant le camion
  const end = ROUTE.length;
  const g = ROUTE.geom;
  const now = performance.now();
  if (g && g.v === ROUTE.v && g.sb === sb && prog >= g.sA && (g.sB >= end || prog + win * 0.6 <= g.sB)
    && (g.complete || g.cells === BASEMAP.cellsReady || now - g.at < 400)) return g;
  const sA = Math.max(0, prog - 40), sB = Math.min(end, prog + win);
  const pts = ROUTE.pts, cum = ROUTE.cum;
  const iA = routeIndex(sA);
  const f = clamp((sA - cum[iA]) / ((cum[iA + 1] - cum[iA]) || 1), 0, 1);
  let P = [[pts[2 * iA] + (pts[2 * iA + 2] - pts[2 * iA]) * f, pts[2 * iA + 1] + (pts[2 * iA + 3] - pts[2 * iA + 1]) * f, sA, 0]];
  for (let i = iA + 1; i < ROUTE.n; i++) {
    P.push([pts[2 * i], pts[2 * i + 1], cum[i], 0]);
    if (cum[i] > sB) break;
  }
  P = RdRouteGeom.applyRings(P, ROUTE.rings);
  let roads = [], complete = true;
  if (mpp <= 3 && map.base.active) {
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    for (const p of P) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[1]); z1 = Math.max(z1, p[1]); }
    ({ roads, complete } = bmRoadsIn(x0 - 20, z0 - 20, x1 + 20, z1 + 20));
  }
  const out = P.length >= 2 ? RdRouteGeom.smoothRoute(P, roads, mpp) : P.map((p) => [p[0], p[1], p[2], 0, 0]);
  ROUTE.geom = { v: ROUTE.v, sb, sA, sB, pts: out, complete, cells: BASEMAP.cellsReady, at: now };
  return ROUTE.geom;
}
// Points [x, z, cls, w] de l'itinéraire lissé à partir de l'abscisse prog (premier point interpolé sur la courbe)
function routeAhead(g, prog) {
  const p = g.pts;
  let i = 0;
  while (i + 1 < p.length && p[i + 1][2] <= prog) i++;
  if (i + 1 >= p.length) return p.slice(-1).map((q) => [q[0], q[1], q[3], q[4]]);
  const f = clamp((prog - p[i][2]) / ((p[i + 1][2] - p[i][2]) || 1), 0, 1);
  const out = [[p[i][0] + (p[i + 1][0] - p[i][0]) * f, p[i][1] + (p[i + 1][1] - p[i][1]) * f, p[i + 1][3], p[i + 1][4]]];
  for (let j = i + 1; j < p.length; j++) out.push([p[j][0], p[j][1], p[j][3], p[j][4]]);
  return out;
}
function drawRoute(ctx, s, mini, map) {
  if (!ROUTE.active || !ROUTE.pts || ROUTE.n < 2) {
    drawPick(ctx, s);
    return;
  }
  const prog = GD ? GD.s : 0;
  const A = routeAhead(routeGeom(map, prog), prog);
  const k = mini ? 0.75 : 1;
  const rw = 8 * k, bedW = rw + 10 * k;     // trait orange, chaussée grise (5 px de chaque côté, 4 visibles)
  const line = (a, b) => { ctx.beginPath(); ctx.moveTo(A[a][0], A[a][1]); for (let i = a + 1; i <= b; i++) ctx.lineTo(A[i][0], A[i][1]); ctx.stroke(); };
  if (A.length >= 2) {
    const n = A.length - 1;
    // chaussée : gris de la route empruntée (sans liseré propre : posé dans un carrefour plus large que la rue, il
    // dessinerait un « tube » sombre), par tronçons de même teinte et de même largeur
    // (au moins 5 px de chaque côté du trait, sinon la largeur de la route dessinée : elle la recouvre exactement) ;
    // bouts plats : elle s'arrête avec l'itinéraire, sous l'épingle d'arrivée et sous le camion. Chaque tronçon
    // reprend un point du précédent (jonction sans fente).
    ctx.lineJoin = 'round'; ctx.lineCap = 'butt';
    const lv = (c) => (c ? RdRouteGeom.level(c) : 2);
    // (route à deux sens sur un même tracé, terre-plein compris : largeur plafonnée à 12 m)
    const runs = [];
    const bw = (q) => Math.max(bedW, Math.round((Math.min(12, q[3] || 0) * s) / 2) * 2);
    for (let a = 0; a < n;) {
      const L = lv(A[a + 1][2]), w = bw(A[a + 1]);
      let b = a + 1;
      while (b < n && lv(A[b + 1][2]) === L && bw(A[b + 1]) === w) b++;
      runs.push([Math.max(0, a - 1), b, L, w]);
      a = b;
    }
    for (const [a, b, L, w] of runs) { ctx.strokeStyle = BM_LEVEL[L]; ctx.lineWidth = w / s; line(a, b); }
    // trait orange, filet sombre translucide autour
    ctx.lineCap = 'round';
    ctx.strokeStyle = '#170c04'; ctx.lineWidth = (rw + 3 * k) / s;
    line(0, n);
    ctx.strokeStyle = '#ff8a1e'; ctx.lineWidth = rw / s;
    line(0, n);
    if (!mini) drawChevrons(ctx, s, A);
  }
  // prochaine manœuvre : pastille blanche
  const nm = nextMan();
  if (nm && nm.m.type !== 'arrive' && !mini) {
    ctx.fillStyle = '#ffffff'; ctx.strokeStyle = '#ff8a1e'; ctx.lineWidth = 3 / s;
    ctx.beginPath(); ctx.arc(nm.m.x, nm.m.z, 6.5 / s, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
  }
  // destination : épingle
  const pts = ROUTE.pts;
  const d = ROUTE.dest;
  const end = [pts[2 * ROUTE.n - 2], pts[2 * ROUTE.n - 1]];
  drawPin(ctx, s, end[0], end[1], '#ff453a', mini ? 0.7 : 1, !mini);
  if (d && Math.hypot(d.x - end[0], d.z - end[1]) > 15) {
    ctx.setLineDash([6 / s, 6 / s]);
    ctx.strokeStyle = 'rgba(255,69,58,0.85)'; ctx.lineWidth = 2 / s;
    ctx.beginPath(); ctx.moveTo(end[0], end[1]); ctx.lineTo(d.x, d.z); ctx.stroke();
    ctx.setLineDash([]);
  }
  drawPick(ctx, s);
}
// Chevrons blancs le long de l'itinéraire à venir (un tous les ~70 px à l'écran, 40 au plus)
function drawChevrons(ctx, s, A) {
  const step = 70 / s, h = 3.2 / s;
  let next = step * 0.6, acc = 0, n = 0;
  ctx.strokeStyle = 'rgba(255,255,255,0.9)';
  ctx.lineWidth = 2 / s;
  ctx.lineCap = 'round';
  ctx.beginPath();
  for (let j = 1; j < A.length && n < 40; j++) {
    const x0 = A[j - 1][0], z0 = A[j - 1][1];
    const dx = A[j][0] - x0, dz = A[j][1] - z0, L = Math.hypot(dx, dz);
    if (L > 0) {
      // direction lissée sur ± 6 m (pas de chevron de travers sur un point de courbe)
      const ja = Math.max(0, j - 4), jb = Math.min(A.length - 1, j + 3);
      let ux = A[jb][0] - A[ja][0], uz = A[jb][1] - A[ja][1];
      const ul = Math.hypot(ux, uz) || 1; ux /= ul; uz /= ul;
      while (acc + L >= next && n < 40) {
        const t = next - acc, cx = x0 + (dx / L) * t, cz = z0 + (dz / L) * t;
        ctx.moveTo(cx - ux * h - uz * h, cz - uz * h + ux * h);
        ctx.lineTo(cx + ux * h * 0.6, cz + uz * h * 0.6);
        ctx.lineTo(cx - ux * h + uz * h, cz - uz * h - ux * h);
        next += step; n++;
      }
      acc += L;
    }
  }
  ctx.stroke();
}
function drawPin(ctx, s, x, z, color, k = 1, upright = true) {
  ctx.save();
  ctx.translate(x, z);
  ctx.scale(k / s, k / s);
  // l'épingle reste verticale à l'écran même en « cap en haut »
  if (upright && mainMap.headingUp) ctx.rotate(-TRUCK.hd * 2 * Math.PI);
  ctx.fillStyle = color; ctx.strokeStyle = '#fff'; ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-4, -8, -11, -13, -11, -21);
  ctx.arc(0, -21, 11, Math.PI, 0);
  ctx.bezierCurveTo(11, -13, 4, -8, 0, 0);
  ctx.closePath(); ctx.fill(); ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.beginPath(); ctx.arc(0, -21, 4, 0, Math.PI * 2); ctx.fill();
  ctx.restore();
}
function drawPick(ctx, s) {
  if (!PICK.on || !PICK.pt) return;
  drawPin(ctx, s, PICK.pt.x, PICK.pt.z, '#ff8a1e');
}

// Zoom automatique : plus près à l'approche d'une manœuvre, plus large à vitesse élevée
function autoZoom(map) {
  if (!ROUTE.active || !GD || !map.follow || PICK.on) return;
  // Zoom auto désactivé : l'utilisateur veut garder son zoom (réactivable via localStorage rd.autoZoom=1)
  if (localStorage.getItem('rd.autoZoom') !== '1') return;
  if (performance.now() - map.userZoomAt < 15000) return;
  const nm = nextMan();
  const v = S ? S.speedKmh : 0;
  // paliers fixes (px/m) : un zoom qui change en continu forcerait Leaflet à replacer les tuiles sans arrêt
  let target = v < 35 ? 0.2 : v < 65 ? 0.15 : 0.11;
  if (nm && nm.m.type !== 'arrive' && nm.d < 350) target = 0.3;
  // Hystérésis : on ne bouge que si l'écart dépasse 12 %, puis on converge jusqu'à 2 % près
  // (changer le zoom à chaque image oblige Leaflet à replacer les tuiles en permanence)
  const err = Math.log(target) - Math.log(map.scale);
  if (!map.azMoving && Math.abs(err) < 0.12) return;
  map.azMoving = Math.abs(err) > 0.02;
  if (!map.azMoving) return;
  map.scale = clamp(map.scale * Math.exp(err * 0.06), 0.004, 3);
  map.updateScaleBar();
}

// ---- suivi de l'état de guidage + annonces vocales
function onGuidance(s) {
  if (s.gd && ROUTE.active && s.gd.v === ROUTE.v) GD = s.gd;
  MISSION = s.mission || null;
  missionAskUi();
  ANN.tick(s.gd, s.speedKmh); // arrivée + annonces des manœuvres (announcer.js)
  if (!ROUTE.active || !GD) return;
  if (view === 'nav') renderGpsBanner();
}

// Voix : « Voix RoadDeck » (Piper sur le serveur, identique sur tous les appareils) ou voix du navigateur.
// Choix mémorisé par appareil : 'rd' (RoadDeck), 'auto' (meilleure voix fr du navigateur) ou le nom d'une voix.
const VOICE = { on: true, vol: 90, unlocked: false, voice: null, sel: '', tts: null, pc: null, local: false, also: false };
try {
  VOICE.also = localStorage.getItem('rd.voiceAlso') === '1';
  VOICE.on = localStorage.getItem('rd.voice') !== '0';
  VOICE.vol = +(localStorage.getItem('rd.voiceVol') ?? 90);
  VOICE.sel = localStorage.getItem('rd.voiceSel') || '';
} catch {}
// Classement des voix : Natural (Edge, ex. Denise, Henri, Vivienne) > Google français (Chrome) > Online > autres fr-FR > autres fr
function voiceScore(v) {
  if (!/^fr/i.test(v.lang)) return -1;
  let s = /^fr[-_]FR/i.test(v.lang) ? 50 : 20;
  if (/natural/i.test(v.name)) s += 50;
  else if (/google/i.test(v.name)) s += 35;
  else if (/online|neural|premium|enhanced/i.test(v.name)) s += 25;
  if (/denise|henri|vivienne|eloise|remy|rémy/i.test(v.name)) s += 3;
  return s;
}
function frVoices() {
  if (!window.speechSynthesis) return [];
  return speechSynthesis.getVoices().filter((v) => voiceScore(v) >= 0).sort((a, b) => voiceScore(b) - voiceScore(a) || a.name.localeCompare(b.name));
}
function pickVoice() {
  const vs = frVoices();
  VOICE.voice = (VOICE.sel && VOICE.sel !== 'rd' && VOICE.sel !== 'auto' && vs.find((v) => v.name === VOICE.sel))
    || (VOICE.sel === '' && vs.find((v) => /google/i.test(v.name))) || vs[0] || null;
  return VOICE.voice;
}
// Moteur effectivement utilisé
// Par défaut (aucun choix) : Voix RoadDeck (choisie sur la page voix.html, la même sur tous les appareils),
// sinon la meilleure voix du navigateur. La voix du navigateur reste choisissable par appareil.
function useRd() {
  if (!VOICE.tts) return false;
  return VOICE.sel === 'rd' || VOICE.sel === '';
}
if (window.speechSynthesis) {
  pickVoice();
  speechSynthesis.addEventListener && speechSynthesis.addEventListener('voiceschanged', () => { pickVoice(); voiceUi(); });
}
function sayBrowser(text, urgent) {
  if (!window.speechSynthesis) return;
  try {
    if (urgent) speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'fr-FR';
    if (VOICE.voice || pickVoice()) { u.voice = VOICE.voice; u.lang = VOICE.voice.lang; }
    u.volume = clamp(VOICE.vol / 100, 0, 1);
    u.rate = 0.9; // un peu plus lent : plus naturel pour un GPS
    speechSynthesis.speak(u);
  } catch {}
}
// Lecture des phrases Piper : un seul élément <audio> (débloqué au premier toucher), file d'attente
const AUD = { el: new Audio(), queue: [], cur: null, token: 0 };
AUD.el.preload = 'auto';
// v = voix RoadDeck active : une autre voix choisie ne ressert pas les phrases en cache du navigateur
const ttsUrl = (t) => `api/tts?text=${encodeURIComponent(t)}${VOICE.tts && VOICE.tts.voice ? `&v=${encodeURIComponent(VOICE.tts.voice)}` : ''}`;
function audNext() {
  const t = AUD.queue.shift();
  AUD.cur = t ?? null;
  if (t === undefined) return;
  const tok = ++AUD.token;
  let failed = false;
  const fail = () => {
    if (failed || tok !== AUD.token) return;
    failed = true;
    sayBrowser(t);            // repli : voix du navigateur
    audNext();
  };
  AUD.el.onended = () => { if (tok === AUD.token) { clearTimeout(AUD.timer); audNext(); } };
  clearTimeout(AUD.timer);
  AUD.timer = setTimeout(() => { if (tok === AUD.token && !AUD.el.ended && AUD.el.paused) fail(); else if (tok === AUD.token) AUD.timer = setTimeout(() => { if (tok === AUD.token) audNext(); }, 10000); }, 2500);
  AUD.el.onerror = fail;
  AUD.el.volume = clamp(VOICE.vol / 100, 0, 1);
  AUD.el.src = ttsUrl(t);
  const p = AUD.el.play();
  if (p && p.catch) p.catch(fail);
}
function sayRd(text, urgent) {
  if (urgent) {
    AUD.queue = [];
    AUD.token++;
    AUD.cur = null;
    try { AUD.el.pause(); } catch {}
    if (window.speechSynthesis) speechSynthesis.cancel();
  }
  AUD.queue.push(text);
  if (AUD.cur === null) audNext();
}
// Voix sur le PC (en jeu) : quand elle est active et que le jeu est en direct, le serveur lit lui-même les annonces
// sur les haut-parleurs du PC. Une page ouverte sur le PC même se tait alors ; un autre appareil (tablette) aussi,
// sauf si « Voix aussi sur cet appareil » est coché. Le bouton « Tester » parle toujours.
function pcVoiceActive() { return !!(VOICE.pc && VOICE.pc.on && VOICE.pc.available); }
function pageMuted() { return pcVoiceActive() && !!S && S.mode === 'live' && (VOICE.local || !VOICE.also); }
function say(text, urgent, force) {
  if (!force && (!VOICE.on || pageMuted())) return;
  if (useRd()) sayRd(text, urgent);
  else sayBrowser(text, urgent);
}
// Pré-chargement d'une phrase (cache du serveur et du navigateur)
function ttsPrefetch(text) {
  if (!useRd() || !VOICE.on || pageMuted()) return;
  fetch(ttsUrl(text)).catch(() => {});
}
// Les navigateurs mobiles exigent un premier geste : on « débloque » la synthèse et l'audio au premier toucher
const SILENT_WAV = 'data:audio/wav;base64,UklGRpYDAABXQVZFZm10IBAAAAABAAEAIlYAAESsAAACABAAZGF0YXIDAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='; // 20 ms de silence
function unlockVoice() {
  if (VOICE.unlocked) return;
  VOICE.unlocked = true;
  try {
    if (!AUD.cur) {
      AUD.el.src = SILENT_WAV;
      const p = AUD.el.play();
      if (p && p.catch) p.catch(() => {});
    }
  } catch {}
  if (!window.speechSynthesis) return;
  try {
    const u = new SpeechSynthesisUtterance(' ');
    u.volume = 0; u.lang = 'fr-FR';
    speechSynthesis.speak(u);
  } catch {}
}
for (const ev of ['pointerdown', 'touchend', 'click', 'keydown']) {
  document.addEventListener(ev, unlockVoice, { capture: true, passive: true, once: false });
}

// Textes et seuils des annonces : web/announcer.js (partagé avec la voix sur le PC, server/pcvoice.js)

// ---- destination : choix sur la carte, favoris, mission
const PICK = { on: false, pt: null, forMission: false };
let MISSION = null;
let missionAskHidden = '';

function startPick(pt, forMission) {
  if (view !== 'nav') go('nav');
  PICK.on = true;
  PICK.pt = pt || null;
  PICK.forMission = !!forMission;
  if (!pt) mainMap.setFollow(false);
  toggle('destSheet', 'hidden', true);
  pickUi();
}
function endPick() {
  PICK.on = false; PICK.pt = null; PICK.forMission = false;
  pickUi();
}
function pickTarget() {
  return PICK.pt || { x: mainMap.cx, z: mainMap.cz };
}
function pickUi() {
  toggle('pickBar', 'hidden', !PICK.on);
  toggle('pickCross', 'hidden', !PICK.on || !!PICK.pt);
  const mission = MISSION && !MISSION.known;
  toggle('pickMission', 'hidden', !(PICK.on && (mission || PICK.forMission) && MISSION));
  setText('pickTxt', PICK.forMission ? 'Placez la destination de la mission (appui long ou centre de la carte)' :
    PICK.pt ? 'Destination choisie' : 'Déplacez la carte (viseur) ou faites un appui long');
  toggle('pickGo', 'hidden', PICK.forMission);
  toggle('gpsBanner', 'hidden', PICK.on || !nextMan());
  missionAskUi();
}

async function api(path, body) {
  const r = await fetch(path, { method: body ? 'POST' : 'GET', headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined });
  let j = null;
  try { j = await r.json(); } catch {}
  if (!r.ok || (j && j.ok === false)) throw new Error((j && j.error) || `HTTP ${r.status}`);
  return j;
}
async function navigateTo(pt, name) {
  toast('Calcul de l’itinéraire…');
  try {
    const r = await api('api/nav/start', { to: { x: pt.x, z: pt.z }, name: name || 'Destination' });
    toast(`Itinéraire : ${dist(r.length)} · calculé en ${nf1.format(r.computeMs)} ms`);
    endPick();
    mainMap.setFollow(true);
  } catch (e) {
    toast(`Itinéraire impossible : ${e.message}`);
  }
}
async function stopGuidance() {
  try { await api('api/nav/stop', {}); toast('Guidage arrêté'); } catch (e) { toast(e.message); }
}
async function saveMissionDest(pt) {
  if (!MISSION) return;
  try {
    const r = await api('api/nav/mission', { city: MISSION.city, company: MISSION.company, x: pt.x, z: pt.z });
    toast(r.started ? 'Destination de la mission mémorisée : guidage lancé' : 'Destination de la mission mémorisée');
    endPick();
    mainMap.setFollow(true);
  } catch (e) { toast(e.message); }
}

// Favoris (sur l'appareil)
function favs() { try { return JSON.parse(localStorage.getItem('rd.favs') || '[]'); } catch { return []; } }
function saveFavs(list) { try { localStorage.setItem('rd.favs', JSON.stringify(list)); } catch {} favUi(); }
function addFav(pt) {
  const n = favs().length + 1;
  const name = (prompt('Nom du favori :', `Favori ${n}`) || '').trim();
  if (!name) return;
  saveFavs([...favs(), { name: name.slice(0, 60), x: Math.round(pt.x * 10) / 10, z: Math.round(pt.z * 10) / 10 }]);
  toast(`« ${name} » ajouté aux favoris`);
}
function escHtml(t) { return String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
function favUi() {
  const list = favs();
  $('favList').innerHTML = list.length ? list.map((f, i) => {
    const d = TRUCK.has ? ` · à ${dist(Math.hypot(f.x - TRUCK.x, f.z - TRUCK.z))} à vol d’oiseau` : '';
    return `<div class="fav"><button class="fav-go" data-fav="${i}"><b>${escHtml(f.name)}</b><small>x ${Math.round(f.x)}, z ${Math.round(f.z)}${d}</small></button><button class="btn icon" data-favdel="${i}" aria-label="Supprimer"><svg><use href="#i-close"/></svg></button></div>`;
  }).join('') : '<div class="fav-empty">Aucun favori. Choisissez un point sur la carte puis touchez l’étoile.</div>';
}
$('favList').addEventListener('click', (e) => {
  const go1 = e.target.closest('[data-fav]'), del = e.target.closest('[data-favdel]');
  const list = favs();
  if (go1) { const f = list[+go1.dataset.fav]; if (f) { toggle('destSheet', 'hidden', true); navigateTo(f, f.name); } }
  if (del) { list.splice(+del.dataset.favdel, 1); saveFavs(list); }
});

function sheetUi() {
  const sh = $('destSheet');
  if (sh.classList.contains('hidden')) return;
  toggle('sheetActive', 'hidden', !ROUTE.active);
  if (ROUTE.active) {
    setText('sheetDestName', (ROUTE.dest && ROUTE.dest.name) || 'Destination');
    setText('sheetDestInfo', `${dist(GD ? GD.rem : ROUTE.length)} restants · ${ROUTE.mans.length - 1} manœuvre(s)`);
  }
  toggle('sheetMission', 'hidden', !MISSION);
  if (MISSION) {
    setText('sheetMissionName', [MISSION.company, MISSION.city].filter(Boolean).join(', '));
    setText('sheetMissionInfo', MISSION.known ? (MISSION.via === 'carte du mod' ? 'Dépôt trouvé dans la carte du mod' : 'Destination mémorisée') : 'Destination inconnue : placez-la une fois sur la carte');
    toggle('sheetMissionGo', 'hidden', !MISSION.known);
    setText('sheetMissionPlace', MISSION.known ? 'Corriger' : 'Placer');
  }
  favUi();
}
function openSheet() {
  toggle('destSheet', 'hidden', false);
  const body = document.querySelector('#destSheet .sheet-body');
  if (body) body.scrollTop = 0;
  sheetUi();
  voiceUi();
  ingameRefresh();
}
function missionAskUi() {
  const show = !!(MISSION && !MISSION.known && !PICK.on && !ROUTE.active && missionAskHidden !== MISSION.key && view === 'nav');
  toggle('missionAsk', 'hidden', !show);
  if (show) setText('missionAskTxt', [MISSION.company, MISSION.city].filter(Boolean).join(', '));
}

$('mapDest').onclick = () => { if ($('destSheet').classList.contains('hidden')) openSheet(); else toggle('destSheet', 'hidden', true); };
$('sheetClose').onclick = () => toggle('destSheet', 'hidden', true);
$('pickStart').onclick = () => startPick(null);
$('pickGo').onclick = () => navigateTo(pickTarget(), PICK.pt ? 'Point choisi' : 'Point choisi');
$('pickMission').onclick = () => saveMissionDest(pickTarget());
$('pickFav').onclick = () => addFav(pickTarget());
$('pickCancel').onclick = () => { endPick(); mainMap.setFollow(true); };
$('navStop').onclick = () => { toggle('destSheet', 'hidden', true); stopGuidance(); };
$('sheetMissionPlace').onclick = () => startPick(null, true);
$('sheetMissionGo').onclick = async () => {
  try {
    const all = await api('api/nav/missions');
    const k = MISSION && all[MISSION.key];
    if (k) { toggle('destSheet', 'hidden', true); navigateTo(k, [MISSION.company, MISSION.city].filter(Boolean).join(', ')); }
  } catch (e) { toast(e.message); }
};
$('missionPlace').onclick = () => startPick(null, true);
$('missionAskClose').onclick = () => { missionAskHidden = MISSION ? MISSION.key : ''; missionAskUi(); };

// Voix : interrupteur, volume, test
function voiceUi() {
  const b = $('voiceToggle');
  b.setAttribute('aria-checked', VOICE.on ? 'true' : 'false');
  pcVoiceUi();
  $('voiceVol').value = VOICE.vol;
  setText('voiceVolTxt', String(VOICE.vol));
  // menu des voix : Voix RoadDeck (si Piper est installé sur le serveur), automatique, puis voix fr du navigateur
  const sel = $('voiceSel');
  const vs = frVoices();
  const opts = [];
  if (VOICE.tts) opts.push(['rd', `Voix RoadDeck${VOICE.tts.label ? ` : ${VOICE.tts.label}` : ''} (tous les appareils)`]);
  opts.push(['auto', `Meilleure voix de cet appareil${vs[0] ? ` (${vs[0].name})` : ''}`]);
  for (const v of vs) opts.push([v.name, `${v.name}${v.localService ? '' : ' · en ligne'}`]);
  const cur = VOICE.sel === '' ? (VOICE.tts ? 'rd' : 'auto') : VOICE.sel;
  const sig = JSON.stringify(opts) + cur;
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.innerHTML = '';
    for (const [v, t] of opts) { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); }
    if (cur !== 'rd' && cur !== 'auto' && !vs.some((v) => v.name === cur)) {
      const o = document.createElement('option'); o.value = cur; o.textContent = `${cur} (indisponible ici)`; sel.appendChild(o);
    }
    sel.value = cur;
  }
}
// Zoom automatique (désactivé par défaut : le zoom choisi par l'utilisateur est conservé)
function autoZoomUi() { $('autoZoomToggle').setAttribute('aria-checked', localStorage.getItem('rd.autoZoom') === '1' ? 'true' : 'false'); }
$('autoZoomToggle').onclick = () => {
  const on = localStorage.getItem('rd.autoZoom') !== '1';
  try { localStorage.setItem('rd.autoZoom', on ? '1' : '0'); } catch {}
  autoZoomUi();
  toast(on ? 'Zoom automatique activé' : 'Zoom automatique désactivé : votre zoom est conservé');
};
autoZoomUi();
// Écran GPS en jeu (RoadDeck Screen) : « Grande lisibilité », réglage du serveur (data/settings.json), activé par défaut
// Vue de l'écran GPS en jeu (zoom, orientation) : envoyée au serveur, partagée par tous les appareils (le dernier gagne)
function ingameView(body, done) {
  fetch('api/ingame/view', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json()).then((j) => {
      if (!j || !j.ok) return;
      INGAME = { big: j.big, zoom: j.zoom, north: j.north, hud: j.hud, vehicle: j.vehicle, flip: j.flip };
      ingameUi();
      if (done) done(j);
    })
    .catch(() => { if (done) toast('Serveur injoignable'); });
}
function ingameUi() {
  $('ingameBigToggle').setAttribute('aria-checked', !INGAME || INGAME.big !== false ? 'true' : 'false');
  const hud = !INGAME || INGAME.hud !== false;   // HUD pare-brise : affiché par défaut
  toggle('mapHud', 'active', hud);
  $('mapHud').setAttribute('aria-pressed', hud ? 'true' : 'false');
  $('mapHud').querySelector('use').setAttribute('href', hud ? '#i-hud' : '#i-hud-off');
  $('mapHud').title = hud ? 'HUD pare-brise (HUD compatible requis) : affiché, appuyer pour le masquer en jeu' : 'HUD pare-brise (HUD compatible requis) : masqué, appuyer pour l’afficher en jeu';
  // écran GPS du véhicule en cours : retourné ou non (choix retenu par le serveur pour ce véhicule)
  $('ingameFlipInfo').textContent = INGAME && INGAME.vehicle
    ? `${INGAME.vehicle} : ${FLIP_LABEL[INGAME.flip || ''] || 'normal'}`
    : 'Retourne l’écran du véhicule en cours ; retenu pour ce véhicule';
}
const FLIP_LABEL = { '': 'normal', MY: 'retourné haut-bas', MX: 'retourné gauche-droite', 'MX MY': 'retourné dans les deux sens' };
// Écran GPS en jeu à l'envers (véhicule de mod) : chaque appui passe au retournement suivant
// (normal, haut-bas, gauche-droite, les deux) ; le serveur le retient pour ce véhicule (marque et modèle)
$('ingameFlipBtn').onclick = () => {
  fetch('api/ingame/view', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ flip: 'next' }) })
    .then((r) => r.json()).then((j) => {
      if (!j || !j.ok) return toast((j && j.error) || 'Écran GPS en jeu : impossible de le retourner');
      INGAME = { ...INGAME, vehicle: j.vehicle, flip: j.flip };
      ingameUi();
      toast(`Écran GPS du ${j.vehicle} : ${FLIP_LABEL[j.flip || ''] || 'normal'}`);
    }).catch(() => toast('Serveur injoignable'));
};
// à l'ouverture des réglages : véhicule en cours (il a pu changer depuis la connexion)
function ingameRefresh() {
  fetch('api/ingame').then((r) => r.json()).then((j) => {
    if (!j) return;
    INGAME = { ...INGAME, vehicle: j.vehicle, flip: j.flip };
    ingameUi();
  }).catch(() => {});
}
$('ingameBigToggle').onclick = () => {
  const big = !!(INGAME && INGAME.big === false);
  fetch('api/ingame', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ big }) })
    .then((r) => r.json()).then((j) => {
      if (!j || !j.ok) return;
      INGAME = { ...INGAME, big: j.big };
      ingameUi();
      toast(j.big ? 'Écran GPS en jeu : grande lisibilité' : 'Écran GPS en jeu : affichage détaillé');
    }).catch(() => toast('Serveur injoignable'));
};
$('voiceSel').onchange = (e) => {
  VOICE.sel = e.target.value;
  try { localStorage.setItem('rd.voiceSel', VOICE.sel); } catch {}
  pickVoice();
  voiceUi();
  say('Dans 300 mètres, tournez à droite.', true, true);
};
$('voiceToggle').onclick = () => {
  VOICE.on = !VOICE.on;
  try { localStorage.setItem('rd.voice', VOICE.on ? '1' : '0'); } catch {}
  voiceUi();
  if (!VOICE.on) { if (window.speechSynthesis) speechSynthesis.cancel(); AUD.queue = []; AUD.token++; AUD.cur = null; try { AUD.el.pause(); } catch {} }
  toast(VOICE.on ? 'Annonces vocales activées' : 'Annonces vocales coupées');
};
$('voiceVol').oninput = (e) => {
  VOICE.vol = +e.target.value;
  try { localStorage.setItem('rd.voiceVol', String(VOICE.vol)); } catch {}
  setText('voiceVolTxt', String(VOICE.vol));
};
$('voiceTest').onclick = () => {
  if (!useRd()) {
    if (!window.speechSynthesis) { toast('Synthèse vocale non disponible sur ce navigateur'); return; }
    if (!pickVoice()) toast('Aucune voix française installée : voix par défaut');
  }
  say('Dans 300 mètres, tournez à droite.', true, true);
};
// Voix sur le PC (réglage du serveur, data/settings.json) et « Voix aussi sur cet appareil » (par appareil)
function pcVoiceUi() {
  const pc = VOICE.pc;
  const avail = !!(pc && pc.available);
  for (const id of ['pcVoiceRow', 'pcVoiceVolRow']) $(id).classList.toggle('hidden', !avail);
  $('voiceAlsoRow').classList.toggle('hidden', !avail || VOICE.local);
  if (avail) {
    $('pcVoiceToggle').setAttribute('aria-checked', pc.on ? 'true' : 'false');
    if (document.activeElement !== $('pcVoiceVol')) $('pcVoiceVol').value = pc.volume;
    setText('pcVoiceVolTxt', String(pc.volume));
    $('voiceAlsoToggle').setAttribute('aria-checked', VOICE.also ? 'true' : 'false');
  }
  setText('pcVoiceHint', !avail ? (pc ? 'Voix sur le PC indisponible (Voix RoadDeck non installée).' : '')
    : !pc.on ? 'Les annonces sont lues par les appareils où RoadDeck est ouvert.'
    : VOICE.local ? 'En jeu, les annonces sont lues sur les haut-parleurs du PC : cette page reste silencieuse.'
    : VOICE.also ? 'En jeu, les annonces sont lues sur le PC et sur cet appareil.'
    : 'En jeu, les annonces sont lues sur le PC : cet appareil reste silencieux.');
}
function pcVoicePost(body) {
  return fetch('api/pcvoice', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    .then((r) => r.json()).then((j) => { if (j && j.ok) { VOICE.pc = { on: j.on, available: j.available, volume: j.volume }; voiceUi(); } return j; })
    .catch(() => { toast('Serveur injoignable'); return null; });
}
$('pcVoiceToggle').onclick = () => {
  if (!VOICE.pc) return;
  const on = !VOICE.pc.on;
  pcVoicePost({ on }).then((j) => { if (j && j.ok) toast(on ? 'Voix sur le PC activée' : 'Voix sur le PC coupée'); });
};
let pcVolTimer = 0;
$('pcVoiceVol').oninput = (e) => {
  const v = +e.target.value;
  setText('pcVoiceVolTxt', String(v));
  clearTimeout(pcVolTimer);
  pcVolTimer = setTimeout(() => pcVoicePost({ volume: v }), 300);
};
$('pcVoiceTest').onclick = () => {
  clearTimeout(pcVolTimer);
  pcVoicePost({ volume: +$('pcVoiceVol').value, test: true }).then((j) => { if (j && !j.tested) toast('Voix sur le PC indisponible'); });
};
$('voiceAlsoToggle').onclick = () => {
  VOICE.also = !VOICE.also;
  try { localStorage.setItem('rd.voiceAlso', VOICE.also ? '1' : '0'); } catch {}
  voiceUi();
  toast(VOICE.also ? 'Voix aussi sur cet appareil' : 'Cet appareil se tait quand le PC parle');
};
voiceUi();

// Lien vers la version HTTPS (Wake Lock) quand la page est en HTTP
function httpsHintUi() {
  const dismissed = sessionStorage.getItem('rd.httpsHint') === '0';
  const show = !window.isSecureContext && !!HTTPS_URL && !dismissed && KeepAwake.state().enabled;
  toggle('httpsHint', 'hidden', !show);
  if (HTTPS_URL) $('httpsLink').href = HTTPS_URL;
}
$('httpsHintClose').onclick = () => { try { sessionStorage.setItem('rd.httpsHint', '0'); } catch {} httpsHintUi(); };
KeepAwake.onChange(() => httpsHintUi());

// ------------------------------------------------------------------ radio
const STATIONS = [
  { tag: 'FIP', id: 'fip', name: 'FIP', genre: 'Éclectique', url: 'https://icecast.radiofrance.fr/fip-midfi.mp3', c: ['#e2007a', '#7a1fa2'] },
  { tag: 'ROCK', id: 'fiprock', name: 'FIP Rock', genre: 'Rock', url: 'https://icecast.radiofrance.fr/fiprock-midfi.mp3', c: ['#ff5a36', '#a0122b'] },
  { tag: 'JAZZ', id: 'fipjazz', name: 'FIP Jazz', genre: 'Jazz', url: 'https://icecast.radiofrance.fr/fipjazz-midfi.mp3', c: ['#f4b400', '#a35d00'] },
  { tag: 'GRV', id: 'fipgroove', name: 'FIP Groove', genre: 'Funk, soul', url: 'https://icecast.radiofrance.fr/fipgroove-midfi.mp3', c: ['#21c48f', '#0b6b57'] },
  { tag: 'INTER', id: 'inter', name: 'France Inter', genre: 'Généraliste', url: 'https://icecast.radiofrance.fr/franceinter-midfi.mp3', c: ['#e53950', '#5b1630'] },
  { tag: 'INFO', id: 'info', name: 'franceinfo', genre: 'Info en continu', url: 'https://icecast.radiofrance.fr/franceinfo-midfi.mp3', c: ['#ffcc00', '#c7581b'] },
  { tag: 'CULT', id: 'culture', name: 'France Culture', genre: 'Culture, savoirs', url: 'https://icecast.radiofrance.fr/franceculture-midfi.mp3', c: ['#8b5cf6', '#3b1e7a'] },
  { tag: 'MUS', id: 'musique', name: 'France Musique', genre: 'Classique', url: 'https://icecast.radiofrance.fr/francemusique-midfi.mp3', c: ['#3b82f6', '#1e3a8a'] },
  { tag: 'MOUV', id: 'mouv', name: 'Mouv’', genre: 'Hip-hop, urbain', url: 'https://icecast.radiofrance.fr/mouv-midfi.mp3', c: ['#14b8a6', '#155e75'] },
  { tag: 'MEUH', id: 'meuh', name: 'Radio Meuh', genre: 'Indé, électro', url: 'https://radiomeuh.ice.infomaniak.ch/radiomeuh-128.mp3', c: ['#84cc16', '#3f6212'] },
];
const audio = $('audio');
const R = { st: null, playing: false };
const initials = (st) => st.tag;
function paintBadge(el, st) {
  if (!st) { el.textContent = '♪'; el.style.background = ''; return; }
  el.textContent = initials(st);
  el.style.background = `linear-gradient(135deg, ${st.c[0]}, ${st.c[1]})`;
}
function radioState(txt, cls) {
  const el = $('rState');
  el.textContent = txt;
  el.className = 'radio-state' + (cls ? ' ' + cls : '');
  setText('hRadioState', txt);
}
function radioUi() {
  const icon = R.playing ? '#i-pause' : '#i-play';
  $('rToggle').querySelector('use').setAttribute('href', icon);
  $('hRadioToggle').querySelector('use').setAttribute('href', icon);
  toggle('dockRadioDot', 'hidden', !R.playing);
  setText('rName', R.st ? R.st.name : 'Choisissez une station');
  setText('hRadioName', R.st ? R.st.name : 'Radio');
  paintBadge($('rBadge'), R.st);
  paintBadge($('hRadioBadge'), R.st);
  document.querySelectorAll('.station').forEach((b) => b.classList.toggle('active', !!R.st && b.dataset.id === R.st.id));
}
function playStation(st) {
  R.st = st;
  try { localStorage.setItem('rd.station', st.id); } catch {}
  audio.src = st.url + (st.url.includes('?') ? '&' : '?') + 't=' + Date.now(); // rejoint le direct
  radioState('Connexion au flux…');
  audio.play().then(() => { R.playing = true; radioUi(); }).catch((e) => {
    R.playing = false; radioUi();
    radioState(e && e.name === 'NotAllowedError' ? 'Touchez Lecture pour démarrer' : 'Flux indisponible', 'err');
  });
  radioUi();
}
function radioToggle() {
  if (R.playing) {
    audio.pause();
    audio.removeAttribute('src'); audio.load(); // coupe le flux réseau
    R.playing = false;
    radioState('En pause');
    radioUi();
  } else {
    playStation(R.st || STATIONS[0]);
  }
}
$('rList').innerHTML = STATIONS.map((st) =>
  `<button class="station" data-id="${st.id}"><span class="station-badge" style="background:linear-gradient(135deg,${st.c[0]},${st.c[1]})">${initials(st)}</span><div><b>${st.name}</b><small>${st.genre}</small></div></button>`).join('');
$('rList').addEventListener('click', (e) => {
  const b = e.target.closest('.station');
  if (b) playStation(STATIONS.find((s) => s.id === b.dataset.id));
});
$('rToggle').onclick = radioToggle;
$('rStop').onclick = () => {
  audio.pause(); audio.removeAttribute('src'); audio.load();
  R.playing = false; radioState('À l’arrêt'); radioUi();
};
$('hRadioToggle').addEventListener('click', (e) => { e.stopPropagation(); radioToggle(); });
$('rVol').oninput = (e) => {
  const v = +e.target.value;
  audio.volume = v / 100;
  setText('rVolTxt', String(v));
  try { localStorage.setItem('rd.vol', String(v)); } catch {}
};
audio.addEventListener('playing', () => { R.playing = true; radioState('En lecture', 'play'); radioUi(); });
audio.addEventListener('waiting', () => { if (R.playing) radioState('Mise en mémoire tampon…'); });
audio.addEventListener('error', () => {
  if (!audio.getAttribute('src')) return;
  R.playing = false; radioState('Flux indisponible', 'err'); radioUi();
});
(function restoreRadio() {
  let vol = 70, id = null;
  try { vol = +(localStorage.getItem('rd.vol') ?? 70); id = localStorage.getItem('rd.station'); } catch {}
  $('rVol').value = vol; audio.volume = vol / 100; setText('rVolTxt', String(vol));
  R.st = STATIONS.find((s) => s.id === id) || null;
  radioUi();
})();

// ------------------------------------------------------------------ plein écran, veille, PWA
async function enterFullscreen() {
  try {
    if (!document.fullscreenElement) await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
    else await document.exitFullscreen();
  } catch {}
  try { await screen.orientation.lock('landscape'); } catch {}
}
$('btnFull').onclick = enterFullscreen;

// Anti-veille (voir keepawake.js) : interrupteur dans la barre de statut, mémorisé
const AWAKE_TITLES = {
  on: { wakelock: 'Anti-veille actif (Wake Lock)', video: 'Anti-veille actif (vidéo muette)' },
  wait: 'Anti-veille : touchez l’écran pour l’activer',
  off: 'Anti-veille désactivé : l’écran peut se mettre en veille',
};
KeepAwake.onChange((st) => {
  const state = !st.enabled ? 'off' : st.active ? 'on' : 'wait';
  const b = $('btnAwake');
  b.dataset.state = state;
  b.querySelector('use').setAttribute('href', state === 'off' ? '#i-awake-off' : '#i-awake');
  b.title = state === 'on' ? AWAKE_TITLES.on[st.method] || AWAKE_TITLES.on.video : AWAKE_TITLES[state];
  b.setAttribute('aria-pressed', st.enabled ? 'true' : 'false');
  toggle('awakeHint', 'hidden', !(st.enabled && !st.active && !st.gesture));
});
$('btnAwake').onclick = () => {
  KeepAwake.toggle();
  const st = KeepAwake.state();
  toast(st.enabled ? 'Anti-veille activé : l’écran reste allumé' : 'Anti-veille désactivé');
};

if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ------------------------------------------------------------------ démarrage
if (/[?&]static(&|$)/.test(location.search)) document.body.classList.add('no-anim');

// Mode compact « ?embed=nav » (overlay PC, overlay/main.js) : carte + bandeau seulement, fond transparent.
// Options : op=0.2..1 (opacité), demo=1 (afficher aussi en Démo), pause=1 (rester affiché jeu en pause), voix=1 (annonces).
// La classe html.rd-edit (posée par l'overlay en mode édition) réaffiche les boutons de la carte.
const EMBED = (() => {
  const q = new URLSearchParams(location.search);
  if (q.get('embed') !== 'nav') return null;
  return { demo: q.get('demo') === '1', pause: q.get('pause') === '1', voice: q.get('voix') === '1', op: clamp(parseFloat(q.get('op')) || 1, 0.2, 1) };
})();
function embedIdle(s) {
  if (!EMBED) return;
  const idle = !s || (s.mode !== 'live' && !EMBED.demo) || (s.paused && !EMBED.pause);
  toggle(document.body, 'embed-idle', idle);
}

(function start() {
  let v = location.hash.slice(1);
  if (!TITLES[v]) { try { v = localStorage.getItem('rd.view') || 'home'; } catch { v = 'home'; } }
  if (EMBED) {
    v = 'nav';
    document.documentElement.classList.add('embed');
    document.body.classList.add('embed', 'embed-idle');
    document.documentElement.style.setProperty('--embed-op', String(EMBED.op));
    if (!EMBED.voice) VOICE.on = false;   // pas de double annonce avec le téléphone
    setInterval(() => embedIdle(connState() === 'offline' ? null : S), 1000);
  }
  go(v);
  connect();
})();
