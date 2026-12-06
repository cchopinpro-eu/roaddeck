"""RoadDeck Screen - aperçus SANS le jeu : rend des scènes RDS1 avec le moteur de rendu de la DLL
(plugin/build/hooktest.exe render) puis les cadre comme les écrans GPS du jeu.

Usage : python preview.py <hooktest.exe> <sortie> <scene.txt | url> [...]
    une URL (http://127.0.0.1:<port>/ingame/scene.txt) est téléchargée d'abord (instance de test du serveur)
"""
import os
import subprocess
import sys
import urllib.request

from PIL import Image, ImageDraw

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_mod import CROPS, SIG_H, SIG_W, crop_preview  # noqa: E402


def main():
    exe, out, sources = os.path.abspath(sys.argv[1]), sys.argv[2], sys.argv[3:]
    os.makedirs(out, exist_ok=True)
    for i, src in enumerate(sources):
        if src.startswith("http"):
            name = "serveur%d" % (i + 1)
            path = os.path.join(out, name + ".txt")
            with urllib.request.urlopen("%s?w=%d&h=%d" % (src, SIG_W, SIG_H), timeout=5) as r, open(path, "wb") as f:
                f.write(r.read())
        else:
            path = src
            name = os.path.splitext(os.path.basename(src))[0].replace("scene_", "")
        full = os.path.join(out, "texture_%s.png" % name)
        r = subprocess.run([exe, "render", os.path.abspath(path), os.path.abspath(full), str(SIG_W), str(SIG_H)], capture_output=True, text=True)
        if r.returncode:
            print("échec du rendu de %s : %s" % (src, r.stdout + r.stderr))
            continue
        im = Image.open(full).convert("RGBA")
        # texture entière avec les cadres des deux types d'écran
        guide = im.copy()
        d = ImageDraw.Draw(guide)
        for (l, rr, b, t), col in zip(CROPS.values(), ((255, 255, 0, 255), (0, 220, 255, 255))):
            d.rectangle((l * SIG_W, (1 - t) * SIG_H, rr * SIG_W, (1 - b) * SIG_H), outline=col, width=3)
        guide.save(os.path.join(out, "texture_%s_cadres.png" % name))
        for cname, crop in CROPS.items():
            crop_preview(im, crop, (512, 512) if cname == "standard" else (768, 432)).save(os.path.join(out, "gps_%s_%s.png" % (cname, name)))
        print("aperçus : %s" % name)


if __name__ == "__main__":
    main()
