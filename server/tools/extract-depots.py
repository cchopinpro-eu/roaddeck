# RoadDeck - extraction des positions des sociétés (dépôts) du mod « Île-de-France Map ».
# Lit l'archive du mod en LECTURE SEULE (zip .scs) et écrit server/data/idf-depots.json :
#   { depots: [ { company, companyName, city, cityName, x, z } ... ] }
# Usage : python -I tools/extract-depots.py ["chemin\vers\paris_suburbs_map_....scs"]
#
# Principe (format des secteurs .base, comme dans le projet open source ts-map) : un élément « company »
# contient le jeton de la ville, puis (16 octets plus loin) le jeton de la société, suivi de l'UID de son
# nœud principal ; la position du nœud est lue dans la liste des nœuds (UID + x, y, z en entiers / 256).
# Les jetons SCS sont des chaînes encodées en base 38 sur 64 bits.
import glob, json, os, re, struct, sys, zipfile

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, '..', 'data', 'idf-depots.json')
MOD_DIR = os.path.join(os.path.expanduser('~'), 'Documents', 'Euro Truck Simulator 2', 'mod')
CH = '\0' + '0123456789abcdefghijklmnopqrstuvwxyz_'

def tok(s): return sum(CH.index(c) * (38 ** i) for i, c in enumerate(s))
def ok(k): return 0 < len(k) <= 12 and all(c in CH[1:] for c in k)

def find_mod():
    if len(sys.argv) > 1: return sys.argv[1]
    c = sorted(glob.glob(os.path.join(MOD_DIR, '*paris*suburb*.scs')) + glob.glob(os.path.join(MOD_DIR, '*idf*.scs')), key=os.path.getmtime)
    if not c: sys.exit('Archive du mod introuvable dans ' + MOD_DIR)
    return c[-1]

def main():
    path = find_mod()
    z = zipfile.ZipFile(path)  # lecture seule
    names = z.namelist()
    companies, cities = {}, {}
    for n in names:
        if re.match(r'def/company/[^/]+\.sui$', n):
            t = z.read(n).decode('utf-8', 'replace')
            m = re.search(r'company\.permanent\.(\w+)', t); nm = re.search(r'\bname:\s*"([^"]*)"', t)
            if m and ok(m.group(1)): companies[m.group(1)] = nm.group(1) if nm else m.group(1)
        elif n.startswith('def/city/') and n.endswith('.sii'):
            t = z.read(n).decode('utf-8', 'replace')
            for m in re.finditer(r'city_data\s*:\s*city\.(\w+)\s*\{[^}]*?city_name:\s*"([^"]*)"', t, re.S):
                if ok(m.group(1)): cities[m.group(1)] = m.group(2)
    ctok = {struct.pack('<Q', tok(k)): k for k in companies}
    vtok = {struct.pack('<Q', tok(k)): k for k in cities}
    files = {n: z.read(n) for n in names if re.match(r'map/[^/]+/sec[-+]\d{4}[-+]\d{4}\.base$', n)}

    def node_pos(uid):
        for b in files.values():
            for m in re.finditer(re.escape(uid), b):
                x, y, zz = struct.unpack_from('<iii', b, m.end())
                if abs(x) < 256 * 200000 and abs(zz) < 256 * 200000 and abs(y) < 256 * 3000:
                    return x / 256, y / 256, zz / 256
        return None

    res, miss = [], 0
    for b in files.values():
        for ct, comp in ctok.items():
            for m in re.finditer(re.escape(ct), b):
                o = m.start()
                city = vtok.get(b[o - 16:o - 8])
                if not city: continue
                p = node_pos(b[o + 8:o + 16])
                if not p: miss += 1; continue
                res.append({'company': comp, 'companyName': companies[comp], 'city': city, 'cityName': cities[city], 'x': round(p[0], 1), 'z': round(p[2], 1)})
    res.sort(key=lambda r: (r['cityName'], r['companyName']))
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    with open(OUT, 'w', encoding='utf-8') as f:
        json.dump({'source': os.path.basename(path), 'depots': res}, f, ensure_ascii=False, indent=1)
    print(f'{len(companies)} sociétés, {len(cities)} villes : {len(res)} dépôts localisés ({miss} sans nœud) -> {os.path.normpath(OUT)}')

main()
