# RoadDeck - extraction des villes du mod « Île-de-France Map » (positions des zones de ville).
# Lit l'archive du mod en LECTURE SEULE (zip .scs) et écrit server/data/cities-idf.json :
#   { cities: [ { id, name, short, kind, x, z, pts: [[x, z, demi-taille], ...] } ... ] }
# Usage : python -I tools/extract-cities.py ["chemin\vers\paris_suburbs_map_....scs"]
#
# Principe (format des secteurs .base, comme dans le projet open source ts-map) : un élément « city »
# (type 12) contient, 0x39 octets après son début, le jeton de la ville, puis largeur et hauteur (float)
# et l'UID de son nœud ; la position du nœud est lue dans la liste des nœuds (UID + x, y, z entiers / 256).
# Une ville a souvent plusieurs zones : on les garde toutes (points d'échantillonnage) + un centre pondéré.
# Les villes sans zone dans la carte reprennent, à défaut, le centre de leurs dépôts (data/idf-depots.json).
import glob, json, os, re, struct, sys, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'data', 'cities-idf.json')
DEPOTS = os.path.join(HERE, '..', 'data', 'idf-depots.json')
MOD_DIR = os.path.join(os.path.expanduser('~'), 'Documents', 'Euro Truck Simulator 2', 'mod')
CH = '\0' + '0123456789abcdefghijklmnopqrstuvwxyz_'
CITY_ITEM = 12

def tok(s): return sum(CH.index(c) * (38 ** i) for i, c in enumerate(s))
def ok(k): return 0 < len(k) <= 12 and all(c in CH[1:] for c in k)

def find_mod():
    if len(sys.argv) > 1: return sys.argv[1]
    c = sorted(glob.glob(os.path.join(MOD_DIR, '*paris*suburb*.scs')) + glob.glob(os.path.join(MOD_DIR, '*idf*.scs')), key=os.path.getmtime)
    if not c: sys.exit('Archive du mod introuvable dans ' + MOD_DIR)
    return c[-1]

def kind_of(path, cid):
    if '/autoroutes/' in path: return 'highway'
    if '/depot_bus/' in path or '/garage/' in path or '/bus/' in path or cid == 'dev': return 'other'
    if re.match(r'paris\d+$', cid): return 'paris'
    return 'city'

def short_of(name, kind):
    if kind == 'paris': return 'Paris'
    return name

def main():
    path = find_mod()
    z = zipfile.ZipFile(path)  # lecture seule
    names = z.namelist()
    cities = {}
    for n in names:
        if n.startswith('def/city') and n.endswith('.sii'):
            t = z.read(n).decode('utf-8', 'replace')
            for m in re.finditer(r'city_data\s*:\s*city\.(\w+)\s*\{[^}]*?city_name:\s*"([^"]*)"', t, re.S):
                if ok(m.group(1)) and m.group(2).strip(): cities[m.group(1)] = (m.group(2).strip(), n)
    files = {n: z.read(n) for n in names if re.match(r'map/[^/]+/sec[-+]\d{4}[-+]\d{4}\.base$', n)}

    cache = {}
    def node_pos(uid):
        if uid in cache: return cache[uid]
        res = None
        for b in files.values():
            for m in re.finditer(re.escape(uid), b):
                if m.end() + 12 > len(b): continue
                x, y, zz = struct.unpack_from('<iii', b, m.end())
                if abs(x) < 256 * 200000 and abs(zz) < 256 * 200000 and abs(y) < 256 * 3000:
                    res = (x / 256, y / 256, zz / 256); break
            if res: break
        cache[uid] = res
        return res

    depots = []
    try:
        with open(DEPOTS, encoding='utf-8') as f: depots = json.load(f).get('depots', [])
    except Exception: pass

    out = []
    for cid, (name, src) in sorted(cities.items()):
        tb = struct.pack('<Q', tok(cid))
        rects = []
        for b in files.values():
            for m in re.finditer(re.escape(tb), b):
                o = m.start()
                if o < 0x39 or o + 24 > len(b) or struct.unpack_from('<I', b, o - 0x39)[0] != CITY_ITEM: continue
                w, h = struct.unpack_from('<ff', b, o + 8)
                if not (0 < w < 50000 and 0 < h < 50000): continue
                p = node_pos(b[o + 16:o + 24])
                if p: rects.append((p[0], p[2], w, h))
        kind = kind_of(src, cid)
        pts, source = [], 'zones'
        if rects:
            A = sum(max(1, w * h) for _, _, w, h in rects)
            cx = sum((x + w / 2) * max(1, w * h) for x, _, w, h in rects) / A
            cz = sum((zz + h / 2) * max(1, w * h) for _, zz, w, h in rects) / A
            pts = [[round(x + w / 2, 1), round(zz + h / 2, 1), round(max(w, h) / 2, 1)] for x, zz, w, h in rects]
        else:
            d = [r for r in depots if r.get('city') == cid]
            if not d: continue
            cx = sum(r['x'] for r in d) / len(d); cz = sum(r['z'] for r in d) / len(d); source = 'depots'
        for r in depots:  # les dépôts de la ville servent aussi de points d'échantillonnage
            if r.get('city') == cid: pts.append([r['x'], r['z'], 0])
        out.append({'id': cid, 'name': name, 'short': short_of(name, kind), 'kind': kind, 'source': source,
                    'x': round(cx, 1), 'z': round(cz, 1), 'pts': pts})
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump({'source': os.path.basename(path), 'cities': out}, f, ensure_ascii=False, indent=1)
    print(f'{len(cities)} villes définies : {len(out)} localisées ({sum(1 for c in out if c["source"] == "zones")} par leurs zones) -> {os.path.normpath(OUT)}')

main()
