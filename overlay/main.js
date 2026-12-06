'use strict';
// RoadDeck Overlay : affichage tête haute (HUD) et GPS par-dessus Euro Truck Simulator 2.
// Simples fenêtres Windows transparentes, toujours au premier plan, qui laissent passer les clics :
// aucune injection, aucun hook DirectX, rien ne touche au processus du jeu.
// Le jeu doit être en « plein écran fenêtré / sans bordure » (voir README, section Overlay).

const { app, BrowserWindow, globalShortcut, screen, Tray, Menu, nativeImage, ipcMain, shell, dialog } = require('electron');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const CONFIG_FILE = process.env.ROADDECK_OVERLAY_CONFIG || path.join(DIR, 'config.json');
const STATE_FILE = process.env.ROADDECK_OVERLAY_STATE || path.join(DIR, 'fenetres.json');

const DEFAULT_CONFIG = {
  serveur: 'http://localhost:8080',
  raccourcis: { gps: 'F8', hud: 'Shift+F8', edition: 'F9' },
  ecran: 'principal',          // « principal » ou numéro d'écran (1, 2…) ; aussi réglable par le menu de l'icône
  afficherEnDemo: false,       // afficher aussi quand le jeu n'envoie rien (mode Démo du serveur)
  masquerEnPause: true,        // masquer quand le jeu est en pause (menu Échap)
  voixGps: false,              // annonces vocales par la fenêtre GPS (sinon : téléphone ou page voix)
  opaciteGps: 0.92,
  opaciteHud: 1,
};

// ------------------------------------------------------------------ config + état mémorisé
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; } }
function writeJson(file, obj) {
  try {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
    fs.renameSync(tmp, file);
  } catch (e) { console.error(`[overlay] écriture ${file} impossible : ${e.message}`); }
}
function loadConfig() {
  const user = readJson(CONFIG_FILE);
  if (!user) writeJson(CONFIG_FILE, DEFAULT_CONFIG);   // premier lancement : fichier modifiable
  const c = { ...DEFAULT_CONFIG, ...(user || {}) };
  c.raccourcis = { ...DEFAULT_CONFIG.raccourcis, ...((user && user.raccourcis) || {}) };
  if (process.env.ROADDECK_OVERLAY_URL) c.serveur = process.env.ROADDECK_OVERLAY_URL;
  if (process.env.ROADDECK_OVERLAY_DEMO === '1') c.afficherEnDemo = true;
  c.serveur = String(c.serveur).replace(/\/+$/, '');
  return c;
}
let CFG = loadConfig();

// Positions relatives à l'écran choisi (fractions de sa surface) : indépendantes de la résolution et du DPI
const DEFAULT_STATE = {
  ecran: null,   // id de l'écran choisi dans le menu (null = config.ecran)
  hud: { visible: true, x: 0.37, y: 0.455, w: 0.26, h: 0.115 },   // bas du pare-brise, au-dessus du volant (vue cabine)
  gps: { visible: true, x: 0.7, y: 0.69, w: 0.14, h: 0.22 },      // sur l'écran GPS du camion (à ajuster avec F9)
  opaciteGps: null,
  opaciteHud: null,
};
const saved = readJson(STATE_FILE) || {};
const STATE = { ...DEFAULT_STATE, ...saved, hud: { ...DEFAULT_STATE.hud, ...(saved.hud || {}) }, gps: { ...DEFAULT_STATE.gps, ...(saved.gps || {}) } };
let saveTimer = null;
function saveState() { clearTimeout(saveTimer); saveTimer = setTimeout(() => writeJson(STATE_FILE, STATE), 400); }

// ------------------------------------------------------------------ écrans
function targetDisplay() {
  const all = screen.getAllDisplays();
  if (STATE.ecran != null) { const d = all.find((x) => x.id === STATE.ecran); if (d) return d; }
  const n = parseInt(CFG.ecran, 10);
  if (n >= 1 && n <= all.length) return all[n - 1];
  return screen.getPrimaryDisplay();
}
function boundsFor(kind) {
  const b = targetDisplay().bounds;   // surface complète (le jeu en plein écran couvre la barre des tâches)
  const s = STATE[kind];
  const w = Math.max(kind === 'hud' ? 160 : 200, Math.round(s.w * b.width));
  const h = Math.max(kind === 'hud' ? 50 : 120, Math.round(s.h * b.height));
  let x = Math.round(b.x + s.x * b.width), y = Math.round(b.y + s.y * b.height);
  x = Math.min(Math.max(x, b.x - w + 40), b.x + b.width - 40);
  y = Math.min(Math.max(y, b.y), b.y + b.height - 40);
  return { x, y, width: w, height: h };
}
function rememberBounds(kind) {
  const win = W[kind];
  if (!win || win.isDestroyed()) return;
  const r = win.getBounds(), b = targetDisplay().bounds;
  Object.assign(STATE[kind], { x: (r.x - b.x) / b.width, y: (r.y - b.y) / b.height, w: r.width / b.width, h: r.height / b.height });
  saveState();
}

// ------------------------------------------------------------------ fenêtres
const W = { hud: null, gps: null };
let editMode = process.env.ROADDECK_OVERLAY_EDIT === '1';
const LABEL = { hud: 'HUD', gps: 'GPS' };

function pageUrl(kind) {
  const q = new URLSearchParams();
  if (CFG.afficherEnDemo) q.set('demo', '1');
  if (!CFG.masquerEnPause) q.set('pause', '1');
  if (kind === 'hud') return `${CFG.serveur}/hud.html${q.toString() ? '?' + q : ''}`;
  q.set('embed', 'nav');
  if (CFG.voixGps) q.set('voix', '1');
  return `${CFG.serveur}/?${q}#nav`;
}
function opacity(kind) {
  const v = kind === 'hud' ? (STATE.opaciteHud ?? CFG.opaciteHud) : (STATE.opaciteGps ?? CFG.opaciteGps);
  return Math.min(1, Math.max(0.2, +v || 1));
}

function createWindow(kind) {
  const win = new BrowserWindow({
    ...boundsFor(kind),
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    hasShadow: false,
    resizable: false,          // redimensionnement par la poignée du mode édition (fenêtres transparentes)
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    title: `RoadDeck ${LABEL[kind]}`,
    webPreferences: {
      preload: path.join(DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
    },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setVisibleOnAllWorkspaces(true);
  win.setIgnoreMouseEvents(true, { forward: true });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(({ url }) => { shell.openExternal(url); return { action: 'deny' }; });

  // Serveur pas encore démarré (ou redémarré) : nouvel essai toutes les 3 s
  let retry = null;
  win.webContents.on('did-fail-load', (_e, code, _desc, _url, isMain) => {
    if (!isMain || code === -3) return;
    clearTimeout(retry);
    retry = setTimeout(() => { if (!win.isDestroyed()) win.loadURL(pageUrl(kind)); }, 3000);
  });
  win.webContents.on('did-finish-load', () => applyPage(kind));
  win.webContents.on('render-process-gone', () => setTimeout(() => { if (!win.isDestroyed()) win.loadURL(pageUrl(kind)); }, 1000));
  win.on('moved', () => rememberBounds(kind));
  win.on('resized', () => rememberBounds(kind));
  win.loadURL(pageUrl(kind));
  W[kind] = win;
  if (STATE[kind].visible) win.showInactive();
  return win;
}

function applyPage(kind) {
  const win = W[kind];
  if (!win || win.isDestroyed()) return;
  win.webContents.send('rd-edit', editMode, kind, LABEL[kind], CFG.raccourcis.edition);
  win.webContents.send('rd-opacity', opacity(kind));
}

function applyEdit() {
  for (const kind of Object.keys(W)) {
    const win = W[kind];
    if (!win || win.isDestroyed()) continue;
    if (editMode) {
      win.setIgnoreMouseEvents(false);
      win.setFocusable(true);
      if (!win.isVisible()) win.showInactive();
    } else {
      win.setIgnoreMouseEvents(true, { forward: true });
      win.setFocusable(false);
      if (win.isFocused()) win.blur();
      if (!STATE[kind].visible) win.hide();
      rememberBounds(kind);
    }
    win.setAlwaysOnTop(true, 'screen-saver');
    applyPage(kind);
  }
  updateTray();
}

function setVisible(kind, on) {
  STATE[kind].visible = on;
  saveState();
  const win = W[kind];
  if (win && !win.isDestroyed()) {
    if (on || editMode) { win.showInactive(); win.setAlwaysOnTop(true, 'screen-saver'); } else win.hide();
  }
  updateTray();
}

function placeAll() {
  for (const kind of Object.keys(W)) {
    const win = W[kind];
    if (win && !win.isDestroyed()) win.setBounds(boundsFor(kind));
  }
}

// Poignée de redimensionnement et déplacement (mode édition), envoyés par preload.js
const drag = {};
ipcMain.on('rd-resize-start', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (win) drag[win.id] = win.getBounds();
});
ipcMain.on('rd-resize', (e, dx, dy) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win || !editMode || !drag[win.id]) return;
  const b = drag[win.id];
  win.setBounds({ x: b.x, y: b.y, width: Math.max(160, Math.round(b.width + dx)), height: Math.max(50, Math.round(b.height + dy)) });
});
ipcMain.on('rd-resize-end', (e) => {
  const win = BrowserWindow.fromWebContents(e.sender);
  if (!win) return;
  delete drag[win.id];
  for (const k of Object.keys(W)) if (W[k] === win) rememberBounds(k);
});

// ------------------------------------------------------------------ raccourcis globaux
const shortcutErrors = [];
function registerShortcuts() {
  globalShortcut.unregisterAll();
  shortcutErrors.length = 0;
  const map = {
    gps: () => setVisible('gps', !STATE.gps.visible),
    hud: () => setVisible('hud', !STATE.hud.visible),
    edition: () => { editMode = !editMode; applyEdit(); },
  };
  for (const [k, fn] of Object.entries(map)) {
    const acc = CFG.raccourcis[k];
    if (!acc) continue;
    let ok = false;
    try { ok = globalShortcut.register(acc, fn); } catch (e) { ok = false; }
    if (!ok) shortcutErrors.push(`${acc} (${k})`);
  }
  if (shortcutErrors.length) console.error(`[overlay] raccourcis non disponibles (déjà pris par une autre appli ?) : ${shortcutErrors.join(', ')}`);
}

// ------------------------------------------------------------------ icône de notification
let tray = null;
function trayIcon() {
  for (const f of [path.join(DIR, 'icon.png'), path.join(DIR, '..', 'web', 'icons', 'icon-192.png')]) {
    const img = nativeImage.createFromPath(f);
    if (!img.isEmpty()) return img.resize({ width: 32, height: 32, quality: 'best' });
  }
  return nativeImage.createEmpty();
}
function opacityMenu(kind) {
  const cur = opacity(kind);
  return [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4].map((v) => ({
    label: `${Math.round(v * 100)} %`, type: 'radio', checked: Math.abs(cur - v) < 0.05,
    click: () => { STATE[kind === 'hud' ? 'opaciteHud' : 'opaciteGps'] = v; saveState(); applyPage(kind); },
  }));
}
function updateTray() {
  if (!tray) return;
  const R = CFG.raccourcis;
  const cur = targetDisplay();
  const displays = screen.getAllDisplays().map((d, i) => ({
    label: `Écran ${i + 1} : ${d.size.width}×${d.size.height}${d.id === screen.getPrimaryDisplay().id ? ' (principal)' : ''}${d.scaleFactor !== 1 ? ` · ${Math.round(d.scaleFactor * 100)} %` : ''}`,
    type: 'radio', checked: d.id === cur.id,
    click: () => { STATE.ecran = d.id; saveState(); placeAll(); updateTray(); },
  }));
  const menu = Menu.buildFromTemplate([
    { label: 'RoadDeck Overlay', enabled: false },
    { type: 'separator' },
    { label: `Afficher le HUD (vitesse)\t${R.hud}`, type: 'checkbox', checked: STATE.hud.visible, click: (i) => setVisible('hud', i.checked) },
    { label: `Afficher le GPS\t${R.gps}`, type: 'checkbox', checked: STATE.gps.visible, click: (i) => setVisible('gps', i.checked) },
    { label: `Mode édition (déplacer, redimensionner)\t${R.edition}`, type: 'checkbox', checked: editMode, click: (i) => { editMode = i.checked; applyEdit(); } },
    { type: 'separator' },
    { label: 'Opacité du GPS', submenu: opacityMenu('gps') },
    { label: 'Opacité du HUD', submenu: opacityMenu('hud') },
    { label: 'Écran du jeu', submenu: displays },
    { label: 'Remettre les positions par défaut', click: () => { STATE.hud = { ...DEFAULT_STATE.hud, visible: STATE.hud.visible }; STATE.gps = { ...DEFAULT_STATE.gps, visible: STATE.gps.visible }; saveState(); placeAll(); } },
    { type: 'separator' },
    { label: 'Ouvrir le fichier de réglages (raccourcis…)', click: () => shell.openPath(CONFIG_FILE) },
    { label: 'Recharger les réglages et les pages', click: reloadAll },
    { type: 'separator' },
    { label: 'Quitter l’overlay', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
  tray.setToolTip(`RoadDeck Overlay · GPS ${R.gps} · HUD ${R.hud} · édition ${R.edition}${shortcutErrors.length ? `\nRaccourcis indisponibles : ${shortcutErrors.join(', ')}` : ''}`);
}
function reloadAll() {
  CFG = loadConfig();
  registerShortcuts();
  placeAll();
  for (const kind of Object.keys(W)) { const w = W[kind]; if (w && !w.isDestroyed()) w.loadURL(pageUrl(kind)); }
  updateTray();
}

// ------------------------------------------------------------------ démarrage
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Annonces vocales éventuelles sans geste préalable ; pas d'accélération de défilement inutile
  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  app.on('second-instance', () => { editMode = !editMode; applyEdit(); });
  app.whenReady().then(() => {
    if (process.platform === 'win32') app.setAppUserModelId('RoadDeck.Overlay');
    createWindow('hud');
    createWindow('gps');
    registerShortcuts();
    tray = new Tray(trayIcon());
    tray.on('click', () => tray.popUpContextMenu());
    updateTray();
    if (editMode) applyEdit();
    // Rester au-dessus (certaines fenêtres plein écran repassent devant)
    setInterval(() => {
      for (const w of Object.values(W)) if (w && !w.isDestroyed() && w.isVisible()) w.setAlwaysOnTop(true, 'screen-saver');
    }, 3000);
    screen.on('display-added', () => { placeAll(); updateTray(); });
    screen.on('display-removed', () => { placeAll(); updateTray(); });
    screen.on('display-metrics-changed', () => { placeAll(); updateTray(); });
    console.log(`[overlay] serveur ${CFG.serveur} · écran ${targetDisplay().id} · raccourcis GPS ${CFG.raccourcis.gps}, HUD ${CFG.raccourcis.hud}, édition ${CFG.raccourcis.edition}`);
    if (shortcutErrors.length) {
      dialog.showMessageBox({ type: 'warning', title: 'RoadDeck Overlay', message: `Raccourcis indisponibles : ${shortcutErrors.join(', ')}`, detail: `Choisissez-en d'autres dans ${CONFIG_FILE}, puis « Recharger les réglages » dans le menu de l'icône.` });
    }
  });
  app.on('will-quit', () => { globalShortcut.unregisterAll(); writeJson(STATE_FILE, STATE); });
  app.on('window-all-closed', () => app.quit());
}
