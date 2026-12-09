'use strict';
// Pack « autoecole » : leçons de conduite et examen du permis, avec un moniteur vocal (docs/autoecole.md).
//
// Leçon : conduite libre (avec ou sans itinéraire), remarques du moniteur, bilan noté sans verdict.
// Examen : parcours en boucle choisi dans le graphe autour du camion (trois étapes, au moins quatre changements de
// direction, un rond-point si possible), guidé par le GPS (source « autoecole »), exercice de freinage d'urgence, arrêt
// final frein de stationnement serré. Résultat « Reçu » (au moins 20 points sur 31, aucune faute éliminatoire) ou
// « Ajourné », avec le détail par compétence.
//
// Ce qui est évalué (télémétrie + itinéraire) :
//   - respect des limites (léger dépassement, excès, grand excès éliminatoire) ;
//   - clignotants : croisés avec les manœuvres de l'itinéraire (tourner, sortir, rond-point) ; sans itinéraire, virages
//     détectés au cap du camion ;
//   - feux la nuit ; conduite souple (accélérations et freinages) ; vitesse d'entrée dans les ronds-points et dans les
//     virages ; hésitation dans les ronds-points et allure trop lente ; freinage d'urgence (temps de réaction et
//     distance d'arrêt) ; chocs (éliminatoires si on en est responsable : voir classifyCrash, un choc subi par
//     l'arrière ou à l'arrêt n'est pas compté).
//   - amendes du jeu (événement player.fined transmis par le plugin) : feu rouge grillé et sens interdit (éliminatoires
//     à l'examen), bande d'arrêt d'urgence ; feux éteints si la détection de nuit ne l'a pas déjà relevé.
// Non évalué : stops et priorités à droite (ni le graphe ni la télémétrie ne les donnent).

const U = require('./extras-util');

const CAT = [
  { id: 'maitrise', label: 'Maîtrise du véhicule', max: 7 },
  { id: 'vitesse', label: 'Vitesse', max: 6 },
  { id: 'signal', label: 'Clignotants et feux', max: 6 },
  { id: 'carrefour', label: 'Intersections et ronds-points', max: 6 },
  { id: 'freinage', label: 'Freinage et distance d’arrêt', max: 4 },
  { id: 'comportement', label: 'Comportement', max: 2 },
];
const MAX = CAT.reduce((s, c) => s + c.max, 0);   // 31
const PASS = 20;

const CFG = {
  speedTol: 5, speedTolHigh: 7, speedBig: 10, speedElim: 25, speedHoldS: 3,   // tolérance : 5 km/h jusqu'à 50, 7 au-delà (écart de compteur, sortie de virage)
  accelMs2: 3.0, brakeMs2: 4.5, minKmhForG: 10,
  roundKmh: 35, turnKmh: 35,
  blinkBeforeM: 90, blinkAfterM: 25, roundAfterM: 90,
  nightLightsS: 5,
  crashWear: 0.002, crashBigWear: 0.015, crashJudgeMs: 600,
  pushMs2: 5, hitMs2: 5, hitBrakingMs2: 11,
  roundSlowKmh: 12, roundStopKmh: 4,
  slowRatio: 0.6, slowMinRatio: 0.3, slowMinLim: 50, slowHoldS: 25, slowClearM: 100, slowGapS: 90,
  turnDeg: 55, turnWindowM: 45, turnMaxKmh: 45, blinkMemoS: 10,
  remarkGapS: 6, praiseGapS: 25, tipEveryS: 100,
  examLegM: [800, 2200], examMinMan: 4, examMaxM: 9000, examTimeS: 1500,
  emergencyMinKmh: 40, emergencyAfterS: 90, emergencyClearM: 150, emergencyCallMaxS: 6, decelOn: 2.5,
  parkS: 60, parkBrakeRemindS: 6, parkBrakeFaultS: 15,
};
const LINES = {
  hello_lecon: ['Bonjour ! Nous commençons la leçon. Quand vous êtes prêt, démarrez en douceur.', 'Bonjour, installez-vous. On y va quand vous voulez, tranquillement.'],
  hello_exam: ['Bonjour, je suis votre examinateur. Le parcours fait environ {km}. Suivez les indications du GPS. Quand vous êtes prêt, démarrez.'],
  blink_miss: ['Pensez à mettre votre clignotant.', 'Le clignotant, s’il vous plaît, avant de tourner.', 'Vous avez oublié de signaler votre changement de direction.'],
  blink_wrong: ['Attention, mauvais clignotant.', 'Vous avez mis le clignotant du mauvais côté.'],
  blink_round: ['Pensez au clignotant droit pour sortir du rond-point.', 'En sortant du rond-point, mettez le clignotant à droite.'],
  speed_low: ['Attention à la vitesse, vous êtes limité à {lim}.', 'Surveillez votre compteur : on est à {lim} ici.'],
  speed_high: ['Vous êtes nettement trop rapide, ralentissez.', 'Levez le pied, la limite est à {lim}.'],
  speed_elim: ['Grand excès de vitesse : c’est une faute éliminatoire. Continuons tout de même.'],
  brake: ['Plus de douceur sur le frein.', 'Anticipez davantage, ce freinage était brusque.', 'Freinez plus tôt et plus progressivement.'],
  accel: ['Accélérez plus progressivement.', 'Doucement sur l’accélérateur.'],
  round_fast: ['Entrée trop rapide dans le rond-point, ralentissez avant.', 'Ralentissez davantage à l’approche du rond-point.'],
  turn_fast: ['Virage pris un peu vite.', 'Ralentissez avant de tourner.'],
  night: ['Il fait nuit, allumez vos feux.', 'Vos feux, s’il vous plaît : il fait nuit.'],
  crash: ['Attention ! C’est un choc : faute éliminatoire.'],
  crash_lesson: ['Attention, c’est un choc ! À l’examen, ce serait éliminatoire.'],
  crash_light: ['Attention, léger contact. Gardez plus de marge autour du véhicule.'],
  crash_rear: ['Le véhicule derrière vous vous a percuté : ce n’est pas votre faute. On continue.', 'Vous avez été percuté par l’arrière, vous n’y êtes pour rien. Continuons.'],
  crash_rear_brake: ['Vous avez été percuté par l’arrière : ce n’est pas votre faute, mais votre freinage était brusque. Anticipez.'],
  crash_stopped: ['On vous a percuté alors que vous étiez à l’arrêt : ce n’est pas votre faute.'],
  round_slow: ['Soyez plus décidé dans le rond-point : quand c’est libre, on avance.', 'Ne restez pas hésitant dans le rond-point, gardez une allure normale.'],
  slow: ['Si la voie est libre, vous pouvez rouler un peu plus vite : on est à {lim}.', 'Adaptez votre allure : quand c’est dégagé, rapprochez-vous de {lim}.'],
  red_light: ['Vous venez de griller un feu rouge : c’est une faute éliminatoire.', 'Le feu était rouge ! À l’examen, c’est éliminatoire.', 'Feu rouge franchi : faute éliminatoire. On termine le parcours quand même.'],
  red_light_lesson: ['Attention, le feu était rouge ! À l’examen, ce serait éliminatoire.', 'Feu rouge grillé : regardez bien les feux à l’approche des carrefours.'],
  wrong_way: ['Vous êtes à contresens : c’est une faute éliminatoire.', 'Sens interdit ! Faute éliminatoire.'],
  wrong_way_lesson: ['Attention, vous êtes à contresens !', 'Sens interdit : faites très attention à la signalisation.'],
  shoulder: ['On ne roule pas sur la bande d’arrêt d’urgence.', 'Quittez la bande d’arrêt d’urgence.'],
  off: ['Ce n’est pas grave, on reprend l’itinéraire.', 'Pas de souci, le GPS recalcule.'],
  praise_round: ['Bien, belle insertion.', 'Très bien, rond-point maîtrisé.', 'Parfait, sortie bien annoncée.'],
  praise_turn: ['Très bien, clignotant au bon moment.', 'C’est propre, continuez comme ça.', 'Bien, bonne trajectoire.'],
  praise_calm: ['Conduite souple, c’est bien.', 'Vous êtes à l’aise, très bien.'],
  tips: ['Regardez loin devant vous.', 'Pensez à vérifier vos rétroviseurs.', 'Gardez vos distances de sécurité.', 'Anticipez : levez le pied avant les intersections.'],
  emergency: ['Freinage d’urgence, maintenant !', 'Stop ! Freinage d’urgence !'],
  leg: ['Très bien, on continue. Suivez le guidage.', 'Parfait. Prochaine étape, suivez le GPS.'],
  park: ['Nous arrivons. Arrêtez-vous sur le côté et serrez le frein de stationnement.'],
  park_brake: ['Serrez le frein de stationnement, s’il vous plaît.', 'Le frein à main, s’il vous plaît.'],
};

const fill = (t, o) => String(t).replace(/\{(\w+)\}/g, (_, k) => (o[k] != null ? o[k] : ''));
const TURN_TYPES = /^(left|right|sharp-left|sharp-right|uturn)$/;
const sideOf = (m) => (m.type === 'roundabout' ? 'right' : /left/.test(m.type) ? 'left' : /right/.test(m.type) ? 'right' : m.type === 'uturn' ? 'left' : null);

class AutoEcole {
  /**
   * @param {object} o
   * @param {object} [o.router] ; [o.guidance] (source « autoecole ») ; [o.roadPointNear] (vtc.js)
   * @param {string} [o.file]  data/autoecole.json ; null = en mémoire
   * @param {(text: string, urgent?: boolean) => void} [o.say]  voix du moniteur
   * @param {(rec: object) => void} [o.onResult]  leçon ou examen terminé (carnet de bord)
   * @param {() => boolean} [o.busy]  course VTC ou tournée en cours
   */
  constructor(o = {}) {
    this.router = o.router || null;
    this.guidance = o.guidance || null;
    this.roadPointNear = o.roadPointNear || null;
    this.file = o.file || null;
    this.say = o.say || (() => {});
    this.sound = o.sound || (() => {});
    this.onChange = o.onChange || (() => {});
    this.onResult = o.onResult || (() => {});
    this.busy = o.busy || (() => false);
    this.cityName = o.cityName || (() => '');
    this.rnd = o.rnd || Math.random;
    this.log = o.log || (() => {});
    this.cfg = { ...CFG, ...(o.cfg || {}) };
    this.pick = U.picker(this.rnd);
    const j = this.file ? U.readJson(this.file, null) : null;
    this.data = j && j.version === 1 ? j : { version: 1 };
    this.data.history = this.data.history || [];
    this.data.totals = { lessons: 0, exams: 0, passed: 0, best: 0, ...(this.data.totals || {}) };
    this.phase = 'off';
    this.s = null;   // session en cours
    this.result = null;
    this.ver = 0;
    this.beatAt = 0;
    this.lastIn = null;
  }

  _save() { if (this.file) { try { U.writeJson(this.file, this.data); } catch (e) { this.log(`[AUTO-ÉCOLE] enregistrement impossible : ${e.message}`); } } }
  _changed(why) { this.ver++; try { this.onChange(this.view(), why); } catch (e) { this.log(`[AUTO-ÉCOLE] diffusion : ${e.message}`); } }

  // Remarque du moniteur (une à la fois, 6 s d'écart sauf urgence)
  _remark(key, o = {}, urgent = false) {
    const S = this.s, now = this._now || Date.now();
    if (!S) return;
    if (!urgent && now - S.lastRemarkAt < this.cfg.remarkGapS * 1000) return;
    const text = fill(this.pick(key, LINES[key]), o);
    S.lastRemarkAt = now;
    S.remark = { text, at: now, key };
    this.say(text, urgent);
  }
  _praise(key) {
    const S = this.s, now = this._now || Date.now();
    if (!S || now - S.lastPraiseAt < this.cfg.praiseGapS * 1000 || this.rnd() > 0.45) return;
    S.lastPraiseAt = now;
    this._remark(key);
  }
  // Faute : catégorie, points retirés, éliminatoire
  _fault(cat, label, pts, o = {}) {
    const S = this.s;
    if (!S) return;
    const now = this._now || Date.now();
    S.faults.push({ at: now, cat, label, pts, elim: !!o.elim, where: o.where || '' });
    S.pts[cat] = Math.max(0, S.pts[cat] - pts);
    if (o.elim) S.elim = true;
    this.log(`[AUTO-ÉCOLE] faute : ${label}${o.elim ? ' (éliminatoire)' : ` (-${pts})`}`);
    if (o.line) this._remark(o.line, o.fill || {}, !!o.urgent);
    this._changed('fault');
  }
  _good(kind) { if (this.s) this.s.good[kind] = (this.s.good[kind] || 0) + 1; }

  // ---------------------------------------------------------------- actions (API)
  _newSession(mode, now) {
    const pts = {};
    for (const c of CAT) pts[c.id] = c.max;
    return {
      mode, startAt: now, started: false, faults: [], pts, elim: false, good: {}, remark: null, lastRemarkAt: 0, lastPraiseAt: 0, lastTipAt: now,
      over: { since: 0, level: 0 }, vHist: [], lastG: 0, wear0: null, lastCrash: 0, tHist: [], crash: null, slow: { since: 0, lastAt: 0, n: 0, faulted: false }, night: { since: 0, faulted: false },
      man: new Map(), routeV: -1, offAt: 0, turn: { hist: [], lastAt: 0, blinkL: 0, blinkR: 0 },
      emergency: { state: 'none', wanted: mode === 'examen' }, drivenM: 0, lastPos: null, moveS: 0, fineId: undefined,
      legs: [], leg: 0, parkSince: 0, parking: false,
    };
  }
  startLesson(st, now = Date.now()) {
    this._now = now;
    if (this.s) return { ok: false, error: 'Une séance est déjà en cours' };
    this.s = this._newSession('lecon', now);
    this.phase = 'lecon';
    this.result = null;
    this._remark('hello_lecon', {}, true);
    this.log('[AUTO-ÉCOLE] leçon commencée');
    this._changed('start');
    return { ok: true };
  }
  startExam(st, now = Date.now()) {
    this._now = now;
    st = st || this.lastIn;
    if (this.s) return { ok: false, error: 'Une séance est déjà en cours' };
    if (this.busy()) return { ok: false, error: 'Une course VTC ou une tournée est en cours' };
    if (!this.router || !this.router.ready) return { ok: false, error: 'Graphe routier pas encore chargé' };
    if (!st || !st.pos || (!st.pos.x && !st.pos.z)) return { ok: false, error: 'position du camion inconnue' };
    const plan = this.planExam(st.pos);
    if (!plan) return { ok: false, error: 'Aucun parcours d’examen trouvé autour de vous' };
    this.s = this._newSession('examen', now);
    this.s.legs = plan.legs;
    this.s.planM = plan.length;
    this.s.planMan = plan.man;
    this.phase = 'examen';
    this.result = null;
    this.lastIn = st;
    this._guideLeg();
    this._remark('hello_exam', { km: U.distanceVoix(plan.length) }, true);
    this.log(`[AUTO-ÉCOLE] examen : parcours de ${Math.round(plan.length)} m, ${plan.man.turns} virages, ${plan.man.rounds} rond(s)-point(s)`);
    this._changed('start');
    return { ok: true, length: Math.round(plan.length), legs: plan.legs.length };
  }
  stop(now = Date.now()) {
    this._now = now;
    if (!this.s) return { ok: false, error: 'aucune séance en cours' };
    this._finish(now, this.s.mode === 'examen' ? 'interrompu' : null);
    return { ok: true };
  }
  emergency(now = Date.now()) {
    if (!this.s) return { ok: false, error: 'aucune séance en cours' };
    if (this.s.emergency.state === 'run' || this.s.emergency.state === 'call' || this.s.emergency.state === 'armed') return { ok: false, error: 'exercice déjà en cours' };
    this.s.emergency = { state: 'armed', wanted: true, armedAt: now };
    this._changed('emergency');
    return { ok: true };
  }
  dismiss() { this.result = null; if (!this.s) this.phase = 'off'; this._changed('dismiss'); return { ok: true }; }

  // Parcours d'examen : boucle camion -> A -> B -> retour près du départ ; le plus riche en manœuvres
  planExam(pos) {
    const R = this.router;
    const road = (x, z, d) => (this.roadPointNear ? this.roadPointNear(R, x, z, d) : { x, z });
    const route = (a, b) => { try { const r = R.route(a, b); return r && r.ok ? r : null; } catch { return null; } };
    const home = road(pos.x, pos.z, 300) || { x: pos.x, z: pos.z };
    let best = null;
    // 30 tirages ; à partir du quinzième sans parcours, étapes raccourcies (réseau dense, sens uniques)
    for (let i = 0; i < 30; i++) {
      if (i === 15 && best) break;
      const k = i < 15 ? 1 : 0.65;
      const [a, b] = this.cfg.examLegM.map((x) => x * k);
      const q1 = R.randomRoadPoint(pos.x, pos.z, a, b, this.rnd);
      const w1 = q1 && road(q1.x, q1.z, 150);
      if (!w1) continue;
      const q2 = R.randomRoadPoint(w1.x, w1.z, a, b, this.rnd);
      const w2 = q2 && road(q2.x, q2.z, 150);
      if (!w2 || U.hyp(w2, home) < 500 || U.hyp(w2, w1) < 500) continue;
      const r1 = route({ ...pos }, w1), r2 = r1 && route(w1, w2), r3 = r2 && route(w2, home);
      if (!r3) continue;
      const length = r1.length + r2.length + r3.length;
      if (length > this.cfg.examMaxM) continue;
      const man = { turns: 0, rounds: 0, fast: 0 };
      for (const r of [r1, r2, r3]) for (const m of r.maneuvers || []) { if (m.type === 'roundabout') man.rounds++; else if (TURN_TYPES.test(m.type)) man.turns++; else if (m.ramp) man.fast++; }
      const score = man.turns + man.rounds * 2.5 - man.fast * 2 - Math.abs(length - 4500) / 2000;
      if (man.turns + man.rounds < this.cfg.examMinMan && best) continue;
      if (!best || score > best.score) best = { score, length, man, legs: [w1, w2, home].map((w, k) => ({ x: U.round1(w.x), z: U.round1(w.z), name: k === 2 ? 'Retour au point de départ' : `Étape ${k + 1}${this.cityName(w.x, w.z) ? ` : ${this.cityName(w.x, w.z)}` : ''}` })) };
      if (best.man.turns + best.man.rounds >= 7 && best.man.rounds) break;
    }
    return best;
  }
  _guideLeg() {
    const S = this.s, g = this.guidance, st = this.lastIn;
    if (!S || !g || !st || !st.pos) return null;
    const L = S.legs[S.leg];
    if (!L) return null;
    try {
      const r = g.start({ x: L.x, z: L.z, name: `Examen : ${L.name}`, source: 'autoecole' }, st.pos);
      if (!r.ok) this.log(`[AUTO-ÉCOLE] guidage impossible : ${r.error}`);
      S.man = new Map();
      return r;
    } catch (e) { this.log(`[AUTO-ÉCOLE] guidage : ${e.message}`); return null; }
  }
  _unguide() { const g = this.guidance; if (g && g.active && g.dest && g.dest.source === 'autoecole') g.stop(); }

  // ---------------------------------------------------------------- boucle
  /** st : état normalisé (index.js normalize) ; gd : instantané du guidage (ou null) */
  tick(st, gd, now = Date.now()) {
    this._now = now;
    if (st) this.lastIn = st;
    const S = this.s;
    if (!S || !st || st.paused || !st.pos || (!st.pos.x && !st.pos.z)) return;
    const v = st.speedKmh || 0;
    if (S.lastPos) { const d = U.hyp(st.pos, S.lastPos); if (d < 200) S.drivenM += d; }
    if (S.lastNow && v > 2) S.moveS += (now - S.lastNow) / 1000;
    S.lastPos = { x: st.pos.x, z: st.pos.z };
    S.lastNow = now;
    this._fines(st);
    if (!this.s) return;
    if (!S.started && v > 3) { S.started = true; this._changed('started'); }
    if (!S.started) return;
    this._speed(st, v, now);
    this._smooth(st, v, now);
    this._crash(st, v, now);
    this._slow(st, v, gd, now);
    this._lights(st, v, now);
    this._emergency(st, v, now);
    const g = this.guidance;
    const routed = g && g.active && g.route && g.status !== 'arrived' && gd;
    if (routed) this._maneuvers(st, v, gd, now);
    else this._freeTurns(st, v, now);
    if (S.mode === 'examen') this._examFlow(st, v, gd, now);
    else if (now - S.lastTipAt > this.cfg.tipEveryS * 1000 && v > 20) { S.lastTipAt = now; if (this.rnd() < 0.5 && S.faults.length < 2) this._praise('praise_calm'); else this._remark('tips'); }
    if (this.s && now - this.beatAt > 1000) { this.beatAt = now; this._changed('tick'); }
  }

  _speed(st, v, now) {
    const S = this.s, O = S.over, lim = st.limitKmh || 0;
    const over = lim > 0 ? v - lim : 0;
    const tol = lim > 50 ? this.cfg.speedTolHigh : this.cfg.speedTol;
    const lvl = over > this.cfg.speedElim ? 3 : over > this.cfg.speedBig ? 2 : over > tol ? 1 : 0;
    if (!lvl) { if (over < tol - 1) O.level = 0; O.since = 0; return; }
    if (!O.since) O.since = now;
    if (lvl > O.level && now - O.since >= this.cfg.speedHoldS * 1000) {
      O.level = lvl;
      const f = { lim: U.nombre(lim) };
      if (lvl === 3) this._fault('vitesse', `Grand excès de vitesse (${Math.round(v)} km/h pour ${lim})`, 6, { elim: true, line: 'speed_elim', urgent: true });
      else if (lvl === 2) this._fault('vitesse', `Excès de vitesse (${Math.round(v)} km/h pour ${lim})`, 3, { line: 'speed_high', fill: f, urgent: true });
      else this._fault('vitesse', `Léger dépassement de la limite (${Math.round(v)} km/h pour ${lim})`, 1, { line: 'speed_low', fill: f });
    }
  }
  _smooth(st, v, now) {
    const S = this.s;
    S.vHist.push([now, v / 3.6]);
    while (S.vHist.length > 2 && now - S.vHist[0][0] > 600) S.vHist.shift();
    const [t0, v0] = S.vHist[0];
    const dt = (now - t0) / 1000;
    if (S.emergency.state === 'run' || S.emergency.state === 'call' || S.emergency.state === 'resume') return;
    if (dt >= 0.35 && now - S.lastG > 3000 && Math.max(v0 * 3.6, v) > this.cfg.minKmhForG) {
      const a = (v / 3.6 - v0) / dt;
      if (a <= -this.cfg.brakeMs2) { S.lastG = now; this._fault('maitrise', 'Freinage brusque', 1, { line: 'brake' }); }
      else if (a >= this.cfg.accelMs2) { S.lastG = now; this._fault('maitrise', 'Accélération brusque', 1, { line: 'accel' }); }
    }
  }
  // Allure trop lente : entre 30 et 60 % de la limite (50 km/h ou plus), sans freiner ni s'arrêter, loin de toute
  // manœuvre, pendant 25 s. Le trafic devant n'est pas connu (camion, bouchon) : simple remarque, jamais de point.
  _slow(st, v, gd, now) {
    const S = this.s, W = S.slow, C = this.cfg, lim = st.limitKmh || 0;
    let near = false;
    if (gd && this.guidance && this.guidance.route) { const m = this.guidance.route.maneuvers[gd.ni]; near = !!m && m.type !== 'arrive' && m.s - gd.s < C.slowClearM; }
    const busy = S.parking || S.emergency.state === 'run' || S.emergency.state === 'call' || (S.emergency.resumeUntil && now < S.emergency.resumeUntil + 10000);
    if (lim < C.slowMinLim || v < lim * C.slowMinRatio || v > lim * C.slowRatio || (st.brake || 0) > 0.05 || near || busy) { W.since = 0; return; }
    if (!W.since) W.since = now;
    if (now - W.since < C.slowHoldS * 1000 || now - W.lastAt < C.slowGapS * 1000) return;
    W.lastAt = now; W.since = 0; W.n++;
    this._remark('slow', { lim: U.nombre(lim) });
  }

  // Choc : l'usure cabine + châssis augmente d'un coup. Le jugement attend crashJudgeMs pour voir l'effet du choc sur la
  // vitesse (télémétrie toutes les 50 ms) et décider qui a percuté qui, comme un examinateur.
  _crash(st, v, now) {
    const S = this.s, H = S.tHist;
    H.push({ t: now, v: st.reversing ? -v : v, thr: +st.throttle || 0, brk: +st.brake || 0 });
    while (H.length > 2 && now - H[0].t > 2500) H.shift();
    const w = st.wear ? (+st.wear.cabin || 0) + (+st.wear.chassis || 0) : null;
    if (w != null) {
      if (S.wear0 == null) S.wear0 = w;
      else if (w - S.wear0 >= this.cfg.crashWear) {
        if (S.crash) S.crash.dw += w - S.wear0;
        else if (now - S.lastCrash > 3000) S.crash = { at: now, dw: w - S.wear0, rev: !!st.reversing };
        S.wear0 = w;
      } else if (w < S.wear0) S.wear0 = w;
    }
    if (S.crash && now - S.crash.at >= this.cfg.crashJudgeMs) {
      const c = S.crash;
      S.crash = null;
      S.lastCrash = now;
      this._judgeCrash(c, now);
    }
  }
  /**
   * Qui a percuté qui ? (vitesse signée : négative en marche arrière)
   *  - marche arrière -> on a reculé dans quelque chose : responsable ;
   *  - poussée vers l'avant plus forte qu'aucun moteur (>= pushMs2) -> percuté par l'arrière : pas de faute ;
   *  - à l'arrêt, sans accélérer -> percuté à l'arrêt : pas de faute ;
   *  - ralentissement que le frein n'explique pas -> on a heurté quelque chose devant : responsable ;
   *  - sinon (choc de côté, frottement) : léger contact si l'usure est faible, choc sinon.
   */
  classifyCrash(c, hist = this.s ? this.s.tHist : []) {
    const C = this.cfg, at = c.at;
    const win = (a, b) => hist.filter((h) => h.t >= at + a && h.t <= at + b);
    const pre = win(-800, -100);
    const vBefore = pre.length ? pre.reduce((s, h) => s + h.v, 0) / pre.length : (hist[0] ? hist[0].v : 0);
    const around = win(-300, C.crashJudgeMs);
    let maxA = 0, minA = 0;
    for (let i = 0; i < around.length; i++) {
      for (let j = i + 1; j < around.length; j++) {
        const dt = (around[j].t - around[i].t) / 1000;
        if (dt < 0.04) continue;
        if (dt > 0.3) break;
        const acc = (around[j].v - around[i].v) / 3.6 / dt;
        if (acc > maxA) maxA = acc;
        if (acc < minA) minA = acc;
      }
    }
    const ctl = win(-500, 100);
    const thr = Math.max(0, ...ctl.map((h) => h.thr)), brk = Math.max(0, ...ctl.map((h) => h.brk));
    const m = { vBefore: U.round1(vBefore), maxA: U.round1(maxA), minA: U.round1(minA), thr: U.round1(thr), brk: U.round1(brk), dw: +c.dw.toFixed(4) };
    if (c.rev || vBefore < -1) return { kind: 'recul', fault: true, ...m };
    if (maxA >= C.pushMs2) return { kind: 'arriere', fault: false, ...m };
    if (Math.abs(vBefore) < 2 && thr < 0.15) return { kind: 'arret', fault: false, ...m };
    if (-minA >= (brk > 0.5 ? C.hitBrakingMs2 : C.hitMs2)) return { kind: 'avant', fault: true, ...m };
    if (c.dw < C.crashBigWear) return { kind: 'contact', fault: true, light: true, ...m };
    return { kind: 'choc', fault: true, ...m };
  }
  _judgeCrash(c, now) {
    const S = this.s, exam = S.mode === 'examen';
    const j = this.classifyCrash(c);
    this.log(`[AUTO-ÉCOLE] choc ${j.kind} : ${j.vBefore} km/h avant, poussée ${j.maxA} / ralentissement ${-j.minA} m/s², accél. ${j.thr}, frein ${j.brk}, usure +${j.dw}`);
    if (!j.fault) {
      // freinage brusque juste avant : pas éliminatoire (celui qui suit devait garder ses distances) mais on le dit
      const brusque = S.faults.some((f) => f.label === 'Freinage brusque' && now - f.at < 4000);
      const label = j.kind === 'arret' ? 'Choc subi à l’arrêt : pas de votre faute' : 'Percuté par l’arrière : pas de votre faute';
      S.faults.push({ at: now, cat: 'maitrise', label, pts: 0, elim: false, info: true, where: '' });
      S.good.crashSuffered = (S.good.crashSuffered || 0) + 1;
      this._remark(j.kind === 'arret' ? 'crash_stopped' : brusque ? 'crash_rear_brake' : 'crash_rear', {}, true);
      this._changed('fault');
      return;
    }
    if (j.light) { this._fault('maitrise', 'Léger contact', 3, { line: 'crash_light', urgent: true }); return; }
    const label = j.kind === 'recul' ? 'Choc en marche arrière' : j.kind === 'avant' ? 'Choc à l’avant' : 'Choc';
    this._fault('maitrise', label, 7, { elim: exam, line: exam ? 'crash' : 'crash_lesson', urgent: true });
  }
  // Amendes du jeu (st.fine.id = compteur du plugin) : la première valeur vue sert de référence, chaque nouvel id est
  // une nouvelle amende. Vitesse et chocs ont leur propre détection : leurs amendes ne sont pas recomptées.
  _fines(st) {
    const S = this.s, f = st.fine;
    const id = (f && +f.id) || 0;
    if (S.fineId === undefined) { S.fineId = id; return; }
    if (!id || id === S.fineId) return;
    S.fineId = id;
    const exam = S.mode === 'examen';
    switch (f.offence) {
      case 'red_signal':
        this._fault('carrefour', 'Feu rouge grillé', 6, { elim: exam, line: exam ? 'red_light' : 'red_light_lesson', urgent: true });
        break;
      case 'wrong_way':
        this._fault('comportement', 'Circulation à contresens', 2, { elim: exam, line: exam ? 'wrong_way' : 'wrong_way_lesson', urgent: true });
        break;
      case 'hard_shoulder_violation':
        this._fault('comportement', 'Bande d’arrêt d’urgence', 1, { line: 'shoulder' });
        break;
      case 'no_lights':
        if (!S.night.faulted) { S.night.faulted = true; this._fault('signal', 'Feux éteints', 3, { line: 'night', urgent: true }); }
        break;
      default: break;
    }
  }
  _lights(st, v, now) {
    const S = this.s, l = st.lights || {};
    if (!(U.isNight(st.gameTime) && v > 10 && !l.low && !l.high)) { S.night.since = 0; return; }
    if (!S.night.since) S.night.since = now;
    if (!S.night.faulted && now - S.night.since > this.cfg.nightLightsS * 1000) { S.night.faulted = true; this._fault('signal', 'Feux éteints la nuit', 3, { line: 'night', urgent: true }); }
  }

  // Clignotants et vitesse aux manœuvres de l'itinéraire
  _maneuvers(st, v, gd, now) {
    const S = this.s, g = this.guidance, r = g.route;
    if (S.routeV !== g.ver) { S.routeV = g.ver; S.man = new Map(); }
    if (gd.st === 'off' || gd.st === 'recalc') {
      if (now - S.offAt > 30000) { S.offAt = now; S.good.offRoute = (S.good.offRoute || 0) + 1; this._remark('off'); }
      return;
    }
    const s = gd.s, l = st.lights || {};
    const left = !!(l.left || l.leftOn), right = !!(l.right || l.rightOn);
    for (let i = 0; i < r.maneuvers.length; i++) {
      const m = r.maneuvers[i];
      const side = sideOf(m);
      const round = m.type === 'roundabout';
      const check = round || TURN_TYPES.test(m.type) || ((/^(slight|keep)-/.test(m.type)) && m.ramp);
      if (!check || !side) continue;
      const after = round ? this.cfg.roundAfterM : this.cfg.blinkAfterM;
      if (s < m.s - this.cfg.blinkBeforeM) break;
      let k = S.man.get(i);
      if (!k) { k = { left: false, right: false, vIn: 0, vSum: 0, vN: 0, vMin: Infinity, done: s > m.s - 30 }; S.man.set(i, k); }   // déjà passée quand on la découvre : non notée
      if (k.done) continue;
      if (s <= m.s + after) {
        if (left) k.left = true;
        if (right) k.right = true;
        if (s >= m.s - 15 && s <= m.s + 8) k.vIn = Math.max(k.vIn, v);
        if (round && s >= m.s - 5 && s <= m.s + 30) { k.vSum += v; k.vN++; k.vMin = Math.min(k.vMin, v); }
        continue;
      }
      // manœuvre passée : bilan
      k.done = true;
      const okBlink = side === 'left' ? k.left : k.right;
      let fault = false;
      if (!k.left && !k.right) { fault = true; this._fault('signal', `Clignotant oublié (${m.short || m.text || 'manœuvre'})`, round ? 1 : 2, { line: round ? 'blink_round' : 'blink_miss' }); }
      else if (!okBlink) { fault = true; this._fault('signal', round ? 'Sortie du rond-point sans clignotant à droite' : 'Mauvais clignotant', round ? 1 : 2, { line: round ? 'blink_round' : 'blink_wrong' }); }
      // hésitation : tout le rond-point au pas sans jamais s'arrêter (un arrêt = céder le passage, normal)
      const vMean = k.vN ? k.vSum / k.vN : 0;
      if (round && k.vN >= 5 && k.vMin >= this.cfg.roundStopKmh && vMean < this.cfg.roundSlowKmh) { fault = true; this._fault('carrefour', `Hésitation dans le rond-point (${Math.round(vMean)} km/h)`, 1, { line: 'round_slow' }); }
      else if (round && k.vIn > this.cfg.roundKmh) { fault = true; this._fault('carrefour', `Entrée trop rapide dans le rond-point (${Math.round(k.vIn)} km/h)`, 2, { line: 'round_fast' }); }
      else if (!round && TURN_TYPES.test(m.type) && k.vIn > this.cfg.turnKmh) { fault = true; this._fault('carrefour', `Virage pris trop vite (${Math.round(k.vIn)} km/h)`, 1, { line: 'turn_fast' }); }
      if (!fault) { this._good(round ? 'rounds' : 'turns'); this._praise(round ? 'praise_round' : 'praise_turn'); }
    }
  }

  // Sans itinéraire : virages détectés au cap (changement de plus de 55° sur 45 m, sous 45 km/h)
  _freeTurns(st, v, now) {
    const S = this.s, T = S.turn, l = st.lights || {};
    if (l.left || l.leftOn) T.blinkL = now;
    if (l.right || l.rightOn) T.blinkR = now;
    if (v < 3) return;
    const last = T.hist[T.hist.length - 1];
    if (!last || U.hyp(last, st.pos) >= 5) T.hist.push({ x: st.pos.x, z: st.pos.z, hd: st.pos.hd || 0, v, at: now });
    let len = 0, i = T.hist.length - 1;
    while (i > 0 && len < this.cfg.turnWindowM) { len += U.hyp(T.hist[i], T.hist[i - 1]); i--; }
    T.hist.splice(0, Math.max(0, i - 2));
    if (len < this.cfg.turnWindowM * 0.8 || now - T.lastAt < 8000) return;
    const a = T.hist[0], b = T.hist[T.hist.length - 1];
    let d = (b.hd - a.hd) % 1; if (d > 0.5) d -= 1; if (d < -0.5) d += 1;
    const deg = d * 360;
    const vmax = Math.max(...T.hist.map((h) => h.v));
    if (Math.abs(deg) < this.cfg.turnDeg || vmax > this.cfg.turnMaxKmh) return;
    T.lastAt = now;
    T.hist = [];
    // cap du plugin : fraction de tour croissante vers la gauche (vu de dessus) -> d > 0 = virage à gauche
    const side = deg > 0 ? 'left' : 'right';
    const memo = this.cfg.blinkMemoS * 1000;
    const used = side === 'left' ? now - T.blinkL < memo : now - T.blinkR < memo;
    const other = side === 'left' ? now - T.blinkR < memo : now - T.blinkL < memo;
    if (used) { this._good('turns'); this._praise('praise_turn'); }
    else if (other) this._fault('signal', 'Mauvais clignotant', 2, { line: 'blink_wrong' });
    else this._fault('signal', `Clignotant oublié (virage à ${side === 'left' ? 'gauche' : 'droite'})`, 2, { line: 'blink_miss' });
  }

  // Freinage d'urgence : consigne à plus de 40 km/h, loin d'une manœuvre ; temps de réaction et distance d'arrêt
  _emergency(st, v, now) {
    const S = this.s, E = S.emergency;
    if (E.state === 'none' && E.wanted && S.mode === 'examen' && S.leg >= 1 && S.moveS > this.cfg.emergencyAfterS) E.state = 'armed';
    if (E.state === 'armed' && v >= this.cfg.emergencyMinKmh) {
      const g = this.guidance, gd = g && g.active && g.route ? g.snapshot() : null;
      const nextMan = gd && g.route.maneuvers[gd.ni];
      const clear = !nextMan || nextMan.type === 'arrive' ? (gd ? gd.rem > 250 : true) : nextMan.s - gd.s > this.cfg.emergencyClearM;
      if (!clear) return;
      // La consigne passe avant tout le reste (bip puis voix, file vidée) et le chrono ne part qu'au moment où la voix
      // commence vraiment : une phrase en attente ou une synthèse lente ne compte jamais dans le temps de réaction.
      E.state = 'call'; E.callAt = now;
      const text = this.pick('emergency', LINES.emergency);
      S.lastRemarkAt = now;
      this.sound('alerte', { now: true });
      const r = this.say(text, true, { now: true, onStart: () => this._emergencyGo(this._now || Date.now(), text) });
      if (r !== 'deferred') this._emergencyGo(now, text);
      return;
    }
    // voix jamais partie (erreur de lecture) : l'exercice démarre quand même, l'écran affiche la consigne
    if (E.state === 'call' && now - E.callAt > this.cfg.emergencyCallMaxS * 1000) this._emergencyGo(now, this.pick('emergency', LINES.emergency));
    if (E.state === 'run' && E.init) {
      Object.assign(E, { init: false, v0: Math.max(v, E.v0 || 0), x0: st.pos.x, z0: st.pos.z, dist: 0, last: { x: st.pos.x, z: st.pos.z }, vPrev: v, tPrev: now });
      if (E.v0 < 5) { E.state = 'armed'; return; }   // déjà arrêté avant la consigne : l'exercice sera refait plus loin
    }
    if (E.state === 'run') {
      E.dist += U.hyp(st.pos, E.last);
      E.last = { x: st.pos.x, z: st.pos.z };
      const dt = (now - E.tPrev) / 1000;
      const decel = dt > 0 ? (E.vPrev - v) / 3.6 / dt : 0;
      if (E.react == null && (st.brake > 0.5 || decel >= this.cfg.decelOn)) E.react = Math.max(0, (now - E.t0) / 1000);
      E.vPrev = v; E.tPrev = now;
      if (v < 2 || now - E.t0 > 15000) {
        const v0 = E.v0 / 3.6;
        const theo = v0 * 1.0 + (v0 * v0) / (2 * 6.5);   // 1 s de réaction + freinage à 6,5 m/s²
        const react = E.react == null ? 3 : E.react;
        E.state = 'done';
        E.result = { v0: Math.round(E.v0), react: U.round1(react), dist: Math.round(E.dist), theo: Math.round(theo) };
        let lost = 0;
        if (react > 2.5) { lost += 2; this._fault('freinage', `Temps de réaction trop long (${U.round1(react)} s)`, 2); }
        else if (react > 1.5) { lost += 1; this._fault('freinage', `Temps de réaction un peu long (${U.round1(react)} s)`, 1); }
        if (E.dist > theo * 1.4) { lost += 2; this._fault('freinage', `Distance d’arrêt trop longue (${Math.round(E.dist)} m)`, 2); }
        else if (E.dist > theo * 1.15) { lost += 1; this._fault('freinage', `Distance d’arrêt un peu longue (${Math.round(E.dist)} m)`, 1); }
        const msg = lost === 0 ? `Très bien : arrêt en ${U.nombre(E.dist)} mètres. Reprenez la route quand vous êtes prêt.` : `Arrêt en ${U.nombre(E.dist)} mètres${react > 1.5 ? ', réaction un peu tardive' : ''}. Reprenez la route quand vous êtes prêt.`;
        S.lastRemarkAt = 0;
        this.say(msg, false);
        S.remark = { text: msg, at: now, key: 'emergency_done' };
        E.resumeUntil = now + 4000;
        this.log(`[AUTO-ÉCOLE] freinage d'urgence : ${E.result.v0} km/h, réaction ${E.result.react} s, ${E.result.dist} m (théorique ${E.result.theo} m)`);
        this._changed('emergency');
      }
    }
    if (E.state === 'done' && E.resumeUntil && now < E.resumeUntil) S.vHist = [];
  }

  // Début réel de l'exercice : la consigne vient d'être prononcée (ou affichée si la voix du PC est coupée)
  _emergencyGo(t, text) {
    const S = this.s, E = S && S.emergency;
    if (!E || E.state !== 'call') return;
    Object.assign(E, { state: 'run', t0: t, init: true, react: null });
    S.remark = { text, at: t, key: 'emergency' };
    this._changed('emergency');
  }

  _examFlow(st, v, gd, now) {
    const S = this.s, g = this.guidance;
    if (now - S.startAt > this.cfg.examTimeS * 1000) { this.say('Le temps de l’examen est écoulé. Nous nous arrêtons ici.'); this._finish(now, 'temps écoulé'); return; }
    if (S.parking) {
      // Arrêté : 1,5 s après le frein serré, c'est fini. Sans frein : rappel à 6 s, faute seulement à 15 s d'arrêt.
      if (v < 1) { if (!S.parkStop) S.parkStop = now; }
      else { S.parkStop = 0; S.parkWarned = false; }
      const held = S.parkStop ? now - S.parkStop : 0;
      if (S.parkStop && st.parkBrake) { if (held > 1500) this._finish(now, null); }
      else if (S.parkStop && held > this.cfg.parkBrakeFaultS * 1000) {
        this._fault('maitrise', 'Frein de stationnement non serré à l’arrêt', 1);
        this._finish(now, null);
      } else if (S.parkStop && held > this.cfg.parkBrakeRemindS * 1000 && !S.parkWarned) { S.parkWarned = true; this._remark('park_brake', {}, true); }
      else if (!S.parkStop && now - S.parkSince > this.cfg.parkS * 1000) this._finish(now, null);
      return;
    }
    const L = S.legs[S.leg];
    if (!L) return;
    const ours = g && g.active && g.dest && g.dest.source === 'autoecole';
    const arrived = (ours && g.status === 'arrived') || U.hyp(st.pos, L) < 30;
    if (!arrived) {
      // guidage arrêté par l'utilisateur ou repris par un autre mode : relancé
      if (!ours && (!g || !g.active) && now - (S.reguideAt || 0) > 10000) { S.reguideAt = now; this._guideLeg(); }
      return;
    }
    S.leg++;
    if (S.leg >= S.legs.length) {
      S.parking = true;
      S.parkSince = now;
      this._unguide();
      this._remark('park', {}, true);
      this._changed('park');
      return;
    }
    this._guideLeg();
    this._remark('leg');
    this._changed('leg');
  }

  // ---------------------------------------------------------------- résultat
  score(S = this.s) {
    if (!S) return null;
    const cats = CAT.map((c) => ({ id: c.id, label: c.label, max: c.max, pts: S.pts[c.id] }));
    return { total: cats.reduce((s, c) => s + c.pts, 0), max: MAX, pass: PASS, cats, elim: S.elim };
  }
  _finish(now, why) {
    const S = this.s;
    this.s = null;
    this._unguide();
    if (!S) return;
    const sc = this.score(S);
    const exam = S.mode === 'examen';
    // comportement : 2 points si aucun choc ni grand excès, 1 si l'itinéraire a été perdu plusieurs fois
    if ((S.good.offRoute || 0) >= 3) sc.cats.find((c) => c.id === 'comportement').pts = Math.max(0, sc.cats.find((c) => c.id === 'comportement').pts - 1);
    sc.total = sc.cats.reduce((s, c) => s + c.pts, 0);
    const passed = exam && !why && !S.elim && sc.total >= PASS;
    const verdict = !exam ? null : why ? 'Interrompu' : passed ? 'Reçu' : 'Ajourné';
    const rec = {
      id: `${exam ? 'E' : 'L'}${now.toString(36)}`, mode: S.mode, at: new Date(S.startAt).toISOString(), end: new Date(now).toISOString(), durS: Math.round((now - S.startAt) / 1000),
      km: U.round1(S.drivenM / 1000), verdict, why: why || null, score: sc.total, max: MAX, elim: S.elim, cats: sc.cats,
      faults: S.faults.map((f) => ({ cat: f.cat, label: f.label, pts: f.pts, elim: f.elim, info: !!f.info })), good: { ...S.good },
      emergency: S.emergency.result || null, advice: this._advice(S, sc),
    };
    const T = this.data.totals;
    if (exam) { T.exams++; if (passed) T.passed++; } else T.lessons++;
    T.best = Math.max(T.best || 0, sc.total);
    this.data.history.unshift(rec);
    if (this.data.history.length > 50) this.data.history.length = 50;
    this._save();
    this.result = rec;
    this.phase = 'resultat';
    if (exam && !why) {
      const elims = S.faults.filter((f) => f.elim);
      const head = passed ? 'Félicitations, vous êtes reçu !' : 'Je suis désolé, vous êtes ajourné.';
      const det = elims.length ? `Faute éliminatoire : ${elims[0].label.replace(/ \(.*\)$/, '').toLowerCase()}.` : `Vous obtenez ${U.nombre(sc.total)} points sur ${U.nombre(MAX)}.`;
      this.say(`${head} ${det}`, true);
    } else if (!exam) this.say(`Fin de la leçon. ${U.nombre(sc.total)} points sur ${U.nombre(MAX)}. ${rec.advice[0] || 'Belle conduite, continuez ainsi.'}`, true);
    try { this.onResult(rec); } catch {}
    this.log(`[AUTO-ÉCOLE] ${exam ? `examen ${verdict}` : 'leçon terminée'} : ${sc.total}/${MAX}, ${S.faults.filter((f) => !f.info).length} faute(s)${S.elim ? ', éliminatoire' : ''}`);
    this._changed('result');
  }
  _advice(S, sc) {
    const out = [];
    const n = (re) => S.faults.filter((f) => re.test(f.label)).length;
    if (n(/Clignotant|clignotant/)) out.push('Signalez chaque changement de direction : clignotant avant de ralentir.');
    if (n(/vitesse|dépassement/)) out.push('Surveillez la limitation, surtout en sortie de virage et en ville.');
    if (n(/brusque/)) out.push('Anticipez pour freiner et accélérer en douceur.');
    if (n(/Hésitation|lente/)) out.push('Quand la voie est libre, gardez une allure normale : trop lent, on gêne et on surprend.');
    if (n(/Entrée trop rapide|Virage/)) out.push('Ralentissez avant l’intersection, pas dedans.');
    if (n(/réaction|Distance/)) out.push('Freinage d’urgence : appuyez franchement dès la consigne.');
    if (n(/Feux/)) out.push('Allumez les feux dès la tombée de la nuit.');
    if (!out.length && sc.total >= 28) out.push('Très bonne conduite, rien à redire.');
    return out;
  }

  // ---------------------------------------------------------------- vue publique
  view() {
    const S = this.s;
    const now = this._now || Date.now();
    let sess = null;
    if (S) {
      const sc = this.score(S);
      sess = {
        mode: S.mode, started: S.started, durS: Math.round((now - S.startAt) / 1000), km: U.round1(S.drivenM / 1000), score: sc,
        faults: S.faults.slice(-12).reverse().map((f) => ({ cat: f.cat, label: f.label, pts: f.pts, elim: f.elim, info: !!f.info, ago: Math.round((now - f.at) / 1000) })),
        remark: S.remark ? { text: S.remark.text, ago: Math.round((now - S.remark.at) / 1000) } : null,
        emergency: { state: S.emergency.state, result: S.emergency.result || null },
        legs: S.legs.map((l, i) => ({ name: l.name, done: i < S.leg, cur: i === S.leg })), leg: S.leg, planM: S.planM ? Math.round(S.planM) : null,
        parking: S.parking, good: { ...S.good }, nFaults: S.faults.filter((f) => !f.info).length,
      };
    }
    return {
      t: 'autoecole', v: this.ver, phase: this.phase, session: sess, result: this.result,
      totals: { ...this.data.totals }, history: this.data.history.slice(0, 10).map((h) => ({ id: h.id, mode: h.mode, at: h.at, verdict: h.verdict, score: h.score, max: h.max, km: h.km, elim: h.elim, nFaults: h.faults.filter((f) => !f.info).length })),
      cats: CAT, max: MAX, pass: PASS, notEvaluated: ['Stops et priorités à droite : absents des données de carte et de la télémétrie'],
    };
  }
}

module.exports = { AutoEcole, CAT, MAX, PASS, CFG, LINES };
