"""RoadDeck Screen - construit le mod SCS (aucun fichier du jeu n'est lu ni redistribué).

Contenu du mod (tout est généré ici) :
    manifest.sii, roaddeck_screen_icon.jpg (276 x 162), roaddeck_screen_description.txt
    material/ui/dashboard/bare_map.mat        SEUL fichier du jeu remplacé (6 lignes de texte écrites ici) :
                                              l'image de carte des UI GPS pointe vers la texture RoadDeck
    material/ui/roaddeck_screen/screen.tobj   descripteur binaire (format des conversion tools SCS 2.21)
    material/ui/roaddeck_screen/screen.dds    1024 x 1012, B8G8R8A8_UNORM_SRGB, 1 mip, non compressée :
                                              taille « signature » reconnue par roaddeck_screen.dll ; l'image
                                              elle-même est un message d'aide affiché si la DLL est absente

Sorties (dossier build/) :
    RoadDeck_Screen.scs          mod classique (gestionnaire de mods, dossier Documents/.../mod)
    workshop/                    même mod au format Steam Workshop (versions.sii + universal/)
    preview_*.png                aperçus de l'image d'attente telle que les écrans GPS la cadrent

Usage : python build_mod.py <dossier_build> [--version 1.1.0]
"""
import argparse
import os
import re
import shutil
import struct
import sys
import zipfile

from PIL import Image, ImageDraw, ImageFont

SIG_W, SIG_H = 1024, 1012               # doit correspondre à SIG_W / SIG_H de roaddeck_screen.cpp
TEX_DIR = "material/ui/roaddeck_screen"
TEX_PATH = "/" + TEX_DIR + "/screen"
# Nom d'unité SII du paquet (« mod_package : .rd_screen ») : chaque morceau d'un nom d'unité SCS fait 12 caractères
# au plus (a-z, 0-9, _). « .roaddeck_screen » (15) était refusé par le jeu (« The unit name '_nameless.roaddeck_screen'
# is in wrong format ») : manifest ignoré, mod affiché sans nom, version ni auteur.
PACKAGE = "rd_screen"
assert re.fullmatch(r"[a-z0-9_]{1,12}", PACKAGE), "nom d'unité SII invalide"
GAME_VERSIONS = ["1.62.*"]

# Cadrages des UI GPS du jeu (left, right, bottom, top de <img src=.../bare_map.mat ...>)
CROPS = {"standard": (0.25, 0.75, 0.25, 0.75), "large": (0.125, 0.875, 0.289, 0.7109)}
SAFE = (0.25, 0.75, 0.29, 0.71)         # zone visible sur tous les écrans (x0, x1, y0, y1)

FONT_DIR = os.path.join(os.environ.get("WINDIR", r"C:\Windows"), "Fonts")


def font(name, size):
    for n in (name, "segoeui.ttf", "arial.ttf"):
        try:
            return ImageFont.truetype(os.path.join(FONT_DIR, n), size)
        except OSError:
            continue
    return ImageFont.load_default()


def centered(d, cx, y, text, f, fill):
    w = d.textlength(text, font=f)
    d.text((cx - w / 2, y), text, font=f, fill=fill)


# --- image d'attente (affichée par le jeu quand roaddeck_screen.dll n'est pas installée) ----------------
def placeholder():
    im = Image.new("RGBA", (SIG_W, SIG_H), (21, 23, 27, 255))
    d = ImageDraw.Draw(im)
    # quelques « routes » pour que l'écran ne paraisse pas éteint
    for pts, w in (([(0, 820), (380, 640), (640, 600), (1024, 380)], 26), ([(470, 1012), (500, 700), (560, 0)], 18)):
        d.line(pts, fill=(60, 66, 77, 255), width=w, joint="curve")
    x0, x1, y0, y1 = (SAFE[0] * SIG_W, SAFE[1] * SIG_W, SAFE[2] * SIG_H, SAFE[3] * SIG_H)
    d.rounded_rectangle((x0 + 8, y0 + 8, x1 - 8, y1 - 8), radius=18, fill=(14, 18, 24, 245), outline=(42, 50, 64, 255), width=2)
    cx = SIG_W / 2
    centered(d, cx, y0 + 40, "RoadDeck", font("segoeuib.ttf", 58), (255, 138, 30, 255))
    centered(d, cx, y0 + 125, "Écran GPS RoadDeck", font("segoeuib.ttf", 32), (255, 255, 255, 255))
    small = font("segoeui.ttf", 24)
    for i, line in enumerate(["Le plugin roaddeck_screen.dll", "n'est pas installé dans", "bin\\win_x64\\plugins du jeu.",
                              "Désactivez ce mod pour", "retrouver la carte du jeu."]):
        centered(d, cx, y0 + 190 + i * 34, line, small, (184, 192, 204, 255))
    return im


def dds_bytes(im):
    """DDS avec en-tête DX10, DXGI_FORMAT_B8G8R8A8_UNORM_SRGB (91), 1 niveau, lignes de haut en bas."""
    w, h = im.size
    head = struct.pack("<4sIIIIIII", b"DDS ", 124, 0x1007, h, w, 0, 0, 1) + b"\0" * 44
    head += struct.pack("<II4sIIIII", 32, 4, b"DX10", 0, 0, 0, 0, 0)          # DDS_PIXELFORMAT
    head += struct.pack("<IIIII", 0x1000, 0, 0, 0, 0)                          # caps, caps2..4, réservé
    head += struct.pack("<IIIII", 91, 3, 0, 1, 0)                              # en-tête DX10
    assert len(head) == 148
    r, g, b, a = im.convert("RGBA").split()
    return head + Image.merge("RGBA", (b, g, r, a)).tobytes()


def tobj_bytes(dds_path, compress=False):
    """Descripteur .tobj binaire, octet pour octet comme ceux des conversion tools SCS 2.21
    (« map 2d ... / addr clamp_to_edge clamp_to_edge / nomips / nocompress »)."""
    p = dds_path.encode("ascii")
    head = bytes.fromhex("010ab170" + "00" * 16 + "01000000" + "02000303" + "02000202")
    head += bytes([0x00, 0x00 if compress else 0x01, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00])
    return head + struct.pack("<Q", len(p)) + p


BARE_MAP_MAT = """effect : "ui.rfx" {
	texture : "texture" {
		source : "%s.tobj"
		u_address : clamp
		v_address : clamp
	}
}
""" % TEX_PATH


def manifest(version, workshop=False):
    lines = ["SiiNunit", "{", "mod_package : .%s" % PACKAGE, "{", '\tpackage_version: "%s"' % version]
    if not workshop:
        lines.append('\tdisplay_name: "RoadDeck Screen - carte RoadDeck sur le GPS"')
    lines += ['\tauthor: "RoadDeck"', '\tcategory[]: "ui"', '\tcategory[]: "interior"',
              '\ticon: "roaddeck_screen_icon.jpg"', '\tdescription_file: "roaddeck_screen_description.txt"']
    if not workshop:
        lines += ['\tcompatible_versions[]: "%s"' % v for v in GAME_VERSIONS]
    lines += ["\tmp_mod_optional: true", "}", "}", ""]
    return "\n".join(lines)


DESCRIPTION = """[orange]RoadDeck Screen[/orange] affiche la carte et le guidage de RoadDeck sur l'écran GPS de la cabine.

Ce mod remplace l'image de carte des écrans GPS du jeu par celle de RoadDeck :
carte générée depuis les fichiers du jeu, itinéraire RoadDeck, prochaine manœuvre,
distance et durée restantes, en « cap en haut ».

[yellow]Nécessite[/yellow] :
- le plugin roaddeck_screen.dll dans bin\\win_x64\\plugins (jeu en DirectX 11) ;
- le serveur RoadDeck lancé sur le même PC.
Sans le plugin, l'écran GPS affiche un message d'aide : désactivez alors ce mod
pour retrouver la carte du jeu.

Compatible avec tous les camions dont l'écran GPS utilise l'image de carte standard
du jeu (camions SCS et la plupart des camions de mods). Un seul petit fichier du jeu
est remplacé (material/ui/dashboard/bare_map.mat) : placez ce mod au-dessus des mods
qui le modifient aussi.
Version %s.
"""


def icon():
    im = Image.new("RGB", (276, 162), (14, 18, 24))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle((150, 18, 262, 144), radius=14, fill=(27, 30, 35), outline=(60, 66, 77), width=2)
    d.line([(206, 144), (210, 96), (236, 18)], fill=(196, 207, 223), width=9)
    d.line([(206, 144), (210, 96), (236, 18)], fill=(255, 138, 30), width=5)
    d.polygon([(206, 92), (218, 120), (206, 113), (194, 120)], fill=(255, 255, 255))
    d.text((16, 40), "RoadDeck", font=font("segoeuib.ttf", 30), fill=(255, 138, 30))
    d.text((16, 82), "Screen", font=font("segoeuib.ttf", 30), fill=(255, 255, 255))
    d.text((16, 124), "GPS de la cabine", font=font("segoeui.ttf", 15), fill=(184, 192, 204))
    return im


def write_content(root, version, workshop=False):
    os.makedirs(os.path.join(root, TEX_DIR), exist_ok=True)
    os.makedirs(os.path.join(root, "material", "ui", "dashboard"), exist_ok=True)
    with open(os.path.join(root, "manifest.sii"), "w", encoding="utf-8", newline="\n") as f:
        f.write(manifest(version, workshop))
    with open(os.path.join(root, "roaddeck_screen_description.txt"), "w", encoding="utf-8", newline="\n") as f:
        f.write(DESCRIPTION % version)
    icon().save(os.path.join(root, "roaddeck_screen_icon.jpg"), quality=92)
    with open(os.path.join(root, "material", "ui", "dashboard", "bare_map.mat"), "w", encoding="utf-8", newline="\n") as f:
        f.write(BARE_MAP_MAT)
    im = placeholder()
    with open(os.path.join(root, TEX_DIR, "screen.dds"), "wb") as f:
        f.write(dds_bytes(im))
    with open(os.path.join(root, TEX_DIR, "screen.tobj"), "wb") as f:
        f.write(tobj_bytes(TEX_PATH + ".dds"))
    return im


def zip_dir(src, out):
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as z:
        for dp, dns, fns in os.walk(src):
            dns.sort()
            rel = os.path.relpath(dp, src).replace(os.sep, "/")
            if rel != ".":
                z.writestr(rel + "/", b"")
            for fn in sorted(fns):
                p = os.path.join(dp, fn)
                z.write(p, os.path.relpath(p, src).replace(os.sep, "/"))


def crop_preview(im, crop, size=(512, 512)):
    l, r, b, t = crop
    w, h = im.size
    # UI : v vers le haut ; les cadrages du jeu sont symétriques, donc identiques en coordonnées image
    box = (round(l * w), round((1 - t) * h), round(r * w), round((1 - b) * h))
    return im.crop(box).resize(size, Image.LANCZOS)


def validate(src, scs):
    """Contrôles : fichiers attendus, en-têtes, absence de tout autre fichier du jeu remplacé."""
    expected = {"manifest.sii", "roaddeck_screen_icon.jpg", "roaddeck_screen_description.txt",
                "material/ui/dashboard/bare_map.mat", TEX_DIR + "/screen.tobj", TEX_DIR + "/screen.dds"}
    with zipfile.ZipFile(scs) as z:
        files = {n for n in z.namelist() if not n.endswith("/")}
        dds = z.read(TEX_DIR + "/screen.dds")
        tobj = z.read(TEX_DIR + "/screen.tobj")
        man = z.read("manifest.sii").decode("utf-8")
    errors = []
    if not re.search(r"^mod_package : \.[a-z0-9_]{1,12}$", man, re.M):
        errors.append("manifest.sii : nom d'unité du paquet invalide (12 caractères au plus, a-z 0-9 _)")
    if files != expected:
        errors.append("contenu inattendu : %s" % sorted(files ^ expected))
    h, w = struct.unpack("<II", dds[12:20])
    fmt, = struct.unpack("<I", dds[128:132])
    mips, = struct.unpack("<I", dds[28:32])
    if (w, h, fmt, mips) != (SIG_W, SIG_H, 91, 1) or len(dds) != 148 + SIG_W * SIG_H * 4:
        errors.append("screen.dds : %dx%d format %d mips %d" % (w, h, fmt, mips))
    if not tobj.endswith((TEX_PATH + ".dds").encode()):
        errors.append("screen.tobj : chemin incorrect")
    with Image.open(os.path.join(src, "roaddeck_screen_icon.jpg")) as ic:
        if ic.size != (276, 162):
            errors.append("icône : %s au lieu de 276x162" % (ic.size,))
    return errors


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("build")
    ap.add_argument("--version", default="1.1.0")
    a = ap.parse_args()
    build = os.path.abspath(a.build)
    src = os.path.join(build, "mod_src")
    shutil.rmtree(src, ignore_errors=True)
    im = write_content(src, a.version)
    scs = os.path.join(build, "RoadDeck_Screen.scs")
    zip_dir(src, scs)
    errors = validate(src, scs)
    if errors:
        print("ERREURS :\n  " + "\n  ".join(errors))
        sys.exit(1)
    # Steam Workshop : versions.sii à la racine, contenu dans universal/ (manifest sans display_name ni versions)
    ws = os.path.join(build, "workshop")
    shutil.rmtree(ws, ignore_errors=True)
    write_content(os.path.join(ws, "universal"), a.version, workshop=True)
    with open(os.path.join(ws, "versions.sii"), "w", encoding="utf-8", newline="\n") as f:
        f.write('SiiNunit\n{\npackage_version_info : .universal\n{\n\tpackage_name: "universal"\n}\n}\n')
    for name, crop in CROPS.items():
        crop_preview(im, crop, (512, 512) if name == "standard" else (768, 432)).save(os.path.join(build, "preview_attente_%s.png" % name))
    print("Mod prêt : %s (%d Ko)" % (scs, os.path.getsize(scs) // 1024))
    print("Workshop : %s" % ws)


if __name__ == "__main__":
    main()
