'use strict';
// RoadDeck - annonce mDNS (Bonjour / Multicast DNS, RFC 6762) du nom « roaddeck.local » sur le réseau local.
//
// Répondeur minimal, sans dépendance : il ne répond qu'aux questions A (IPv4) / ANY sur son propre nom, avec l'adresse
// IPv4 du PC située dans le même sous-réseau que l'appareil qui demande. Les questions AAAA reçoivent une réponse
// négative (NSEC) pour que le téléphone n'attende pas une adresse IPv6 qui n'existe pas.
//
// Compatibilité (voir docs/connexion.md) : iPhone/iPad, macOS, Windows 10+, Linux (avahi) résolvent les noms .local ;
// Android seulement depuis la version 12 (résolveur système) et jamais sur VPN ou données mobiles. Le QR code garde donc
// l'adresse IP ; le nom sert d'adresse courte à taper.
//
// Utilisation : const m = startMdns({ name: 'roaddeck', addresses: () => [{ address, name }], log });
//               await m.ready; m.host -> 'roaddeck.local' (ou 'roaddeck-2.local' si le nom est déjà pris) ; m.stop()

const dgram = require('dgram');
const os = require('os');

const MDNS_ADDR = '224.0.0.251';
const MDNS_PORT = 5353;
const TYPE_A = 1, TYPE_AAAA = 28, TYPE_NSEC = 47, TYPE_ANY = 255;
const TTL = 120;

// ------------------------------------------------------------------ encodage / décodage DNS

function encodeName(name) {
  const parts = name.replace(/\.$/, '').split('.');
  const bufs = parts.map((p) => { const b = Buffer.from(p, 'utf8'); return Buffer.concat([Buffer.from([b.length]), b]); });
  return Buffer.concat([...bufs, Buffer.from([0])]);
}

function readName(buf, off) {
  const labels = [];
  let jumped = false, end = off, guard = 0;
  while (guard++ < 128) {
    if (off >= buf.length) throw new Error('nom tronqué');
    const len = buf[off];
    if (len === 0) { if (!jumped) end = off + 1; break; }
    if ((len & 0xc0) === 0xc0) {
      if (off + 1 >= buf.length) throw new Error('pointeur tronqué');
      if (!jumped) end = off + 2;
      off = ((len & 0x3f) << 8) | buf[off + 1];
      jumped = true;
      continue;
    }
    labels.push(buf.toString('utf8', off + 1, off + 1 + len));
    off += 1 + len;
  }
  return { name: labels.join('.'), end };
}

function parse(buf) {
  if (buf.length < 12) throw new Error('paquet trop court');
  const h = { id: buf.readUInt16BE(0), flags: buf.readUInt16BE(2), qd: buf.readUInt16BE(4), an: buf.readUInt16BE(6), ns: buf.readUInt16BE(8), ar: buf.readUInt16BE(10) };
  let off = 12;
  const questions = [], records = [];
  for (let i = 0; i < h.qd; i++) {
    const n = readName(buf, off);
    off = n.end;
    questions.push({ name: n.name, type: buf.readUInt16BE(off), qu: !!(buf.readUInt16BE(off + 2) & 0x8000) });
    off += 4;
  }
  const total = h.an + h.ns + h.ar;
  for (let i = 0; i < total && off < buf.length; i++) {
    const n = readName(buf, off);
    off = n.end;
    const type = buf.readUInt16BE(off), ttl = buf.readUInt32BE(off + 4), len = buf.readUInt16BE(off + 8);
    const data = buf.subarray(off + 10, off + 10 + len);
    records.push({ name: n.name, type, ttl, data, section: i < h.an ? 'an' : i < h.an + h.ns ? 'ns' : 'ar' });
    off += 10 + len;
  }
  return { ...h, response: !!(h.flags & 0x8000), questions, records };
}

function record(name, type, cls, ttl, rdata) {
  const n = encodeName(name);
  const h = Buffer.alloc(10);
  h.writeUInt16BE(type, 0);
  h.writeUInt16BE(cls, 2);
  h.writeUInt32BE(ttl, 4);
  h.writeUInt16BE(rdata.length, 8);
  return Buffer.concat([n, h, rdata]);
}
const ipBytes = (ip) => Buffer.from(ip.split('.').map((n) => +n));
// NSEC : seul le type A existe pour ce nom (fenêtre 0, 1 octet de bitmap, bit du type 1)
const nsecData = (name) => Buffer.concat([encodeName(name), Buffer.from([0, 1, 0x40])]);

function packet({ id = 0, answers = [], additionals = [], question = null }) {
  const h = Buffer.alloc(12);
  h.writeUInt16BE(id, 0);
  h.writeUInt16BE(0x8400, 2); // réponse, autoritaire
  h.writeUInt16BE(question ? 1 : 0, 4);
  h.writeUInt16BE(answers.length, 6);
  h.writeUInt16BE(0, 8);
  h.writeUInt16BE(additionals.length, 10);
  return Buffer.concat([h, ...(question ? [question] : []), ...answers, ...additionals]);
}

function query(name, type, qu) {
  const h = Buffer.alloc(12);
  h.writeUInt16BE(1, 4);
  const q = Buffer.alloc(4);
  q.writeUInt16BE(type, 0);
  q.writeUInt16BE(qu ? 0x8001 : 1, 2);
  return Buffer.concat([h, encodeName(name), q]);
}

// ------------------------------------------------------------------ réseau

const toInt = (ip) => ip.split('.').reduce((a, n) => ((a << 8) | (+n & 255)) >>> 0, 0);
function sameSubnet(a, b, mask) { const m = toInt(mask); return ((toInt(a) & m) >>> 0) === ((toInt(b) & m) >>> 0); }

// Interfaces IPv4 utilisables (avec masque), dans l'ordre de préférence donné par addresses()
function interfaces(addresses) {
  const masks = {};
  for (const list of Object.values(os.networkInterfaces())) for (const i of list || []) if (i.family === 'IPv4' || i.family === 4) masks[i.address] = i.netmask;
  return addresses().filter((a) => masks[a.address]).map((a) => ({ ...a, netmask: masks[a.address] }));
}

function startMdns(opts = {}) {
  const base = String(opts.name || 'roaddeck').toLowerCase().replace(/[^a-z0-9-]/g, '') || 'roaddeck';
  const log = opts.log || (() => {});
  const addresses = opts.addresses || (() => []);
  const state = { host: `${base}.local`, ok: false, error: null, answered: 0, conflict: null };
  // appareils entendus en mDNS (téléphones, box, imprimantes...) : si aucun, le multicast ne passe sans doute pas sur
  // ce réseau (Wi-Fi invité, isolement des clients) et le nom .local n'y marchera pas
  const heard = new Set();
  let sock = null, stopped = false, joined = new Set(), rejoinTimer = null, probing = null;

  const ifs = () => interfaces(addresses);
  const own = () => new Set(ifs().map((i) => i.address));
  // adresse du PC à donner à l'appareil qui demande : celle de son sous-réseau, sinon la principale
  function addressFor(from) {
    const list = ifs();
    if (!list.length) return null;
    const m = list.find((i) => sameSubnet(i.address, from, i.netmask));
    return (m || list[0]).address;
  }

  function join() {
    if (!sock) return;
    for (const i of ifs()) {
      if (joined.has(i.address)) continue;
      try { sock.addMembership(MDNS_ADDR, i.address); joined.add(i.address); } catch (e) { /* interface sans multicast */ }
    }
  }

  // envoi multicast sur chaque interface, l'une après l'autre (setMulticastInterface puis send)
  function sendMulticast(buildFor) {
    const list = ifs();
    const next = (k) => {
      if (k >= list.length || !sock || stopped) return;
      const buf = buildFor(list[k].address);
      if (!buf) return next(k + 1);
      try { sock.setMulticastInterface(list[k].address); } catch {}
      sock.send(buf, MDNS_PORT, MDNS_ADDR, () => next(k + 1));
    };
    next(0);
  }

  function answerA(ip, cls, ttl) { return record(state.host, TYPE_A, cls, ttl, ipBytes(ip)); }

  function announce(ttl = TTL) {
    sendMulticast((ip) => packet({ answers: [answerA(ip, 0x8001, ttl)] }));
  }

  function onMessage(buf, rinfo) {
    let p;
    try { p = parse(buf); } catch { return; }
    if (heard.size < 64 && !own().has(rinfo.address)) heard.add(rinfo.address);
    const host = state.host.toLowerCase();
    if (p.response) {
      // détection de conflit : un autre appareil annonce notre nom avec une autre adresse
      const mine = own();
      for (const r of p.records) {
        if (r.type !== TYPE_A || r.name.toLowerCase() !== host || r.data.length !== 4 || r.ttl === 0) continue;
        const ip = [...r.data].join('.');
        if (!mine.has(ip) && !mine.has(rinfo.address)) {
          if (probing) probing.conflict = ip;
          else if (state.conflict !== ip) { state.conflict = ip; log(`[mDNS] attention : ${state.host} est aussi annoncé par ${ip}`); }
        }
      }
      return;
    }
    if (probing) return; // pas de réponse pendant la vérification du nom
    const legacy = rinfo.port !== MDNS_PORT; // requête « one-shot » (Android, nslookup) : réponse en unicast
    for (const q of p.questions) {
      if (q.name.toLowerCase() !== host) continue;
      const ip = addressFor(rinfo.address);
      if (!ip) continue;
      const wantA = q.type === TYPE_A || q.type === TYPE_ANY;
      const wantAAAA = q.type === TYPE_AAAA;
      if (!wantA && !wantAAAA) continue;
      state.answered++;
      if (legacy) {
        const answers = wantA ? [answerA(ip, 1, 10)] : [record(state.host, TYPE_NSEC, 1, 10, nsecData(state.host))];
        const qsec = Buffer.concat([encodeName(q.name), Buffer.from([q.type >> 8, q.type & 255, 0, 1])]);
        sock.send(packet({ id: p.id, answers, question: qsec }), rinfo.port, rinfo.address);
        continue;
      }
      const res = wantA
        ? packet({ answers: [answerA(ip, 0x8001, TTL)], additionals: [record(state.host, TYPE_NSEC, 0x8001, TTL, nsecData(state.host))] })
        : packet({ answers: [record(state.host, TYPE_NSEC, 0x8001, TTL, nsecData(state.host))], additionals: [answerA(ip, 0x8001, TTL)] });
      if (q.qu) sock.send(res, rinfo.port, rinfo.address); // question « QU » : réponse unicast directe
      else {
        try { sock.setMulticastInterface(ip); } catch {}
        sock.send(res, MDNS_PORT, MDNS_ADDR);
      }
    }
  }

  // Vérifie que le nom est libre (3 questions à 250 ms, puis 250 ms d'écoute) ; sinon essaie roaddeck-2, -3...
  async function probe() {
    for (let n = 1; n <= 9 && !stopped; n++) {
      state.host = n === 1 ? `${base}.local` : `${base}-${n}.local`;
      probing = { conflict: null };
      for (let k = 0; k < 3 && !stopped; k++) {
        sendMulticast(() => query(state.host, TYPE_ANY, true));
        await new Promise((r) => setTimeout(r, 250));
      }
      await new Promise((r) => setTimeout(r, 250));
      const c = probing.conflict;
      probing = null;
      if (!c) return true;
      log(`[mDNS] ${state.host} est déjà utilisé par ${c}, essai d'un autre nom`);
    }
    return false;
  }

  const ready = new Promise((resolve) => {
    sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    sock.on('error', (e) => {
      state.ok = false;
      state.error = e.code || e.message;
      log(`[mDNS] désactivé : ${e.message}`);
      try { sock.close(); } catch {}
      sock = null;
      resolve(state);
    });
    sock.on('message', onMessage);
    sock.bind(MDNS_PORT, '0.0.0.0', async () => {
      try { sock.setMulticastTTL(255); sock.setMulticastLoopback(true); } catch {}
      join();
      const free = await probe();
      if (stopped || !sock) return resolve(state);
      if (!free) { state.error = 'nom déjà utilisé'; log('[mDNS] aucun nom libre, annonce abandonnée'); return resolve(state); }
      state.ok = true;
      announce();
      setTimeout(() => { if (!stopped) announce(); }, 1000);
      // nouvelles interfaces (Wi-Fi qui revient, câble branché) : rejoindre le groupe et réannoncer
      let last = [...own()].sort().join(',');
      rejoinTimer = setInterval(() => {
        const now = [...own()].sort().join(',');
        if (now !== last) { last = now; joined = new Set([...joined].filter((a) => now.includes(a))); join(); announce(); }
      }, 15000);
      rejoinTimer.unref();
      log(`[mDNS] annonce de ${state.host} (${ifs().map((i) => i.address).join(', ')})`);
      resolve(state);
    });
    sock.unref();
  });

  return {
    ready,
    get host() { return state.host; },
    status: () => ({ host: state.host, ok: state.ok, error: state.error || undefined, answered: state.answered, heard: heard.size, conflict: state.conflict || undefined }),
    stop() {
      if (stopped) return;
      stopped = true;
      if (rejoinTimer) clearInterval(rejoinTimer);
      if (!sock) return;
      if (state.ok) announce(0); // « au revoir » : TTL 0
      const s = sock;
      sock = null;
      setTimeout(() => { try { s.close(); } catch {} }, 200);
    },
  };
}

// Résolution d'un nom .local par une question mDNS « one-shot » (pour les tests et le diagnostic)
function resolveOnce(name, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const done = (v) => { clearTimeout(t); try { s.close(); } catch {} resolve(v); };
    const t = setTimeout(() => done(null), timeoutMs);
    s.on('error', () => done(null));
    s.on('message', (buf) => {
      try {
        const p = parse(buf);
        const a = p.records.find((r) => r.type === TYPE_A && r.name.toLowerCase() === name.toLowerCase() && r.data.length === 4);
        if (a) done([...a.data].join('.'));
      } catch {}
    });
    s.bind(0, () => { const q = query(name, TYPE_A, false); q.writeUInt16BE(0x1234, 0); s.send(q, MDNS_PORT, MDNS_ADDR); });
  });
}

module.exports = { startMdns, resolveOnce, _test: { parse, encodeName, packet, record, query } };
