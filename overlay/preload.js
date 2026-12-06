'use strict';
// Préchargé dans les pages de l'overlay (HUD et GPS) : cadre du mode édition (déplacer / redimensionner)
// et opacité. Les pages restent les pages normales du serveur RoadDeck.
const { ipcRenderer } = require('electron');

const CSS = `
#rd-edit-frame { position: fixed; inset: 0; z-index: 2147483647; box-sizing: border-box; border: 2px dashed #ffb547; border-radius: 12px; pointer-events: none;
  font: 600 12px "Segoe UI", system-ui, sans-serif; color: #ffb547; }
#rd-edit-frame.hud { background: rgba(8,14,26,.35); pointer-events: auto; -webkit-app-region: drag; cursor: move; }
#rd-edit-frame .rd-bar { position: absolute; left: 0; right: 0; top: 0; height: 28px; display: flex; align-items: center; gap: 8px; padding: 0 10px;
  background: rgba(13,20,36,.92); border-radius: 10px 10px 0 0; pointer-events: auto; -webkit-app-region: drag; cursor: move; white-space: nowrap; overflow: hidden; }
#rd-edit-frame.hud .rd-bar { border-radius: 10px 10px 0 0; }
#rd-edit-frame .rd-bar b { color: #fff; }
#rd-edit-frame .rd-bar span { color: #c9d6ee; font-weight: 500; overflow: hidden; text-overflow: ellipsis; }
#rd-edit-frame .rd-grip { position: absolute; right: 0; bottom: 0; width: 26px; height: 26px; pointer-events: auto; -webkit-app-region: no-drag; cursor: nwse-resize;
  background: linear-gradient(135deg, transparent 50%, #ffb547 50%); border-radius: 0 0 10px 0; }
`;

let frame = null;
function ensureFrame(kind, label, key) {
  if (!document.getElementById('rd-edit-style')) {
    const st = document.createElement('style');
    st.id = 'rd-edit-style';
    st.textContent = CSS;
    document.head.appendChild(st);
  }
  if (!frame) {
    frame = document.createElement('div');
    frame.id = 'rd-edit-frame';
    frame.innerHTML = '<div class="rd-bar"><b></b><span></span></div><div class="rd-grip" title="Redimensionner"></div>';
    const grip = frame.querySelector('.rd-grip');
    let start = null;
    grip.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      grip.setPointerCapture(e.pointerId);
      start = { x: e.screenX, y: e.screenY };
      ipcRenderer.send('rd-resize-start');
    });
    grip.addEventListener('pointermove', (e) => {
      if (start) ipcRenderer.send('rd-resize', e.screenX - start.x, e.screenY - start.y);
    });
    const end = () => { if (start) { start = null; ipcRenderer.send('rd-resize-end'); } };
    grip.addEventListener('pointerup', end);
    grip.addEventListener('pointercancel', end);
  }
  frame.className = kind === 'hud' ? 'hud' : 'gps';
  frame.querySelector('b').textContent = label;
  frame.querySelector('span').textContent = kind === 'hud'
    ? `glisser pour déplacer · coin pour redimensionner · ${key} pour verrouiller`
    : `glisser cette barre pour déplacer · coin pour redimensionner · carte utilisable à la souris · ${key} pour verrouiller`;
  if (!frame.isConnected) document.body.appendChild(frame);
}

function whenReady(fn) {
  if (document.body) fn();
  else document.addEventListener('DOMContentLoaded', fn, { once: true });
}

ipcRenderer.on('rd-edit', (_e, on, kind, label, key) => whenReady(() => {
  document.documentElement.classList.toggle('rd-edit', !!on);
  if (on) ensureFrame(kind, label, key);
  else if (frame) frame.remove();
}));
ipcRenderer.on('rd-opacity', (_e, v) => whenReady(() => {
  document.documentElement.style.opacity = String(v);
}));
