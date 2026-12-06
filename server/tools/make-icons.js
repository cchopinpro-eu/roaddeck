'use strict';
// Génère web/icons/icon-192.png et icon-512.png (même dessin que icon.svg) sans dépendance, ainsi que
// icon-maskable-192.png et icon-maskable-512.png (PWA « maskable » : fond plein jusqu'aux bords, flèche un peu réduite
// pour rester dans la zone sûre, cercle central de 80 % ; Android découpe lui-même la forme de l'icône).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(w, h, rgba) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    raw[y * (w * 4 + 1)] = 0;
    rgba.copy(raw, y * (w * 4 + 1) + 1, y * w * 4, (y + 1) * w * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
// Icône « Cockpit » (même dessin que web/icons/icon.svg) : carré arrondi orange en dégradé, reflet en haut, flèche blanche
const C1 = hex('#ffa64a'), C2 = hex('#ff6a00'), WHITE = [255, 255, 255];
const lerp = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
const P = [[256, 112], [362, 384], [256, 326], [150, 384]]; // flèche (triangle concave), trait de 18 à jointures rondes

// Échantillon en coordonnées 512x512 ; renvoie [r,g,b,a]
function sample(x, y, maskable) {
  // fond arrondi (r=116) ; maskable : carré plein, flèche réduite de 14 %
  const r = maskable ? 0 : 116;
  const qx = Math.max(Math.abs(x - 256) - (256 - r), 0), qy = Math.max(Math.abs(y - 256) - (256 - r), 0);
  if (Math.hypot(qx, qy) > r) return [0, 0, 0, 0];
  // dégradé diagonal (haut gauche -> bas droite)
  let col = lerp(C1, C2, Math.max(0, Math.min(1, (x + y) / 1024)));
  // reflet : blanc à 22 % en haut, nul à mi-hauteur
  if (y < 256) col = lerp(col, WHITE, 0.22 * (1 - y / 256));
  if (maskable) { x = 256 + (x - 256) / 0.86; y = 256 + (y - 256) / 0.86; } // flèche seule réduite
  const inside = (() => {
    let c = false;
    for (let i = 0, j = P.length - 1; i < P.length; j = i++) {
      const [xi, yi] = P[i], [xj, yj] = P[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  })();
  const segDist = (ax, ay, bx, by) => {
    const vx = bx - ax, vy = by - ay;
    const t = Math.max(0, Math.min(1, ((x - ax) * vx + (y - ay) * vy) / (vx * vx + vy * vy)));
    return Math.hypot(x - (ax + vx * t), y - (ay + vy * t));
  };
  let edge = Infinity;
  for (let i = 0; i < 4; i++) { const [ax, ay] = P[i], [bx, by] = P[(i + 1) % 4]; edge = Math.min(edge, segDist(ax, ay, bx, by)); }
  if (inside || edge <= 9) col = WHITE;
  return [col[0], col[1], col[2], 255];
}

function render(size, maskable) {
  const buf = Buffer.alloc(size * size * 4);
  const ss = 3, k = 512 / size;
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0, g = 0, b = 0, a = 0;
      for (let sy = 0; sy < ss; sy++) for (let sx = 0; sx < ss; sx++) {
        const c = sample((px + (sx + 0.5) / ss) * k, (py + (sy + 0.5) / ss) * k, maskable);
        r += c[0] * c[3]; g += c[1] * c[3]; b += c[2] * c[3]; a += c[3];
      }
      const o = (py * size + px) * 4;
      buf[o] = a ? r / a : 0; buf[o + 1] = a ? g / a : 0; buf[o + 2] = a ? b / a : 0; buf[o + 3] = a / (ss * ss);
    }
  }
  return png(size, size, buf);
}

// Dossier de sortie : web/icons par défaut, ou celui donné en argument (pour comparer sans écraser)
const out = process.argv[2] ? path.resolve(process.argv[2]) : path.resolve(__dirname, '..', '..', 'web', 'icons');
for (const s of [192, 512]) {
  fs.writeFileSync(path.join(out, `icon-${s}.png`), render(s));
  console.log(`icon-${s}.png généré`);
  fs.writeFileSync(path.join(out, `icon-maskable-${s}.png`), render(s, true));
  console.log(`icon-maskable-${s}.png généré`);
}
