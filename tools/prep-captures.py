"""Prépare les captures en jeu (F12 dans ETS2, dossier Documents\\Euro Truck Simulator 2\\screenshot) pour le
README et la page de présentation.

Pour chaque capture, dans l'ordre donné (N = 1, 2, 3...) :
  - recadrage au rapport voulu (16:9 par défaut, centré ; --rapport 0 pour garder l'image entière) ;
  - JPEG qualité 82, sans métadonnées, en 1920 px de large (jeu-N.jpg) et 960 px de large (jeu-N-960.jpg) ;
  - copiés dans docs/img/ et dans site/img/ ;
  - le bloc « En jeu » de site/index.html (entre <!-- jeu:debut --> et <!-- jeu:fin -->) est réécrit avec ces
    images ; avec --hero N, l'image principale du héro (entre <!-- hero:debut --> et <!-- hero:fin -->) devient
    la capture N.
Sans capture, la page garde son repli : les aperçus du rendu du plugin (img/ecran-cabine.webp).

AVANT de publier : vérifiez qu'aucun nom de profil, de société ou de joueur n'est lisible sur les captures.

Usage :
  python tools/prep-captures.py cap1.png cap2.png cap3.png [--legendes "Texte 1|Texte 2|Texte 3"]
      [--hero 1] [--rapport 16:9] [--sans-page]
Il faut Python 3 et Pillow (pip install pillow).
"""
import argparse
import html
import os
import re
import sys

from PIL import Image

RACINE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DOCS = os.path.join(RACINE, "docs", "img")
SITE = os.path.join(RACINE, "site", "img")
PAGE = os.path.join(RACINE, "site", "index.html")
TAILLES = ((1920, ""), (960, "-960"))
QUALITE = 82


def recadrer(im, rapport):
    if not rapport:
        return im
    w, h = im.size
    if w / h > rapport:  # trop large : on coupe les côtés
        nw = round(h * rapport)
        x = (w - nw) // 2
        return im.crop((x, 0, x + nw, h))
    nh = round(w / rapport)
    y = (h - nh) // 2
    return im.crop((0, y, w, y + nh))


def enregistrer(im, largeur, chemin):
    if im.width > largeur:
        im = im.resize((largeur, round(im.height * largeur / im.width)), Image.LANCZOS)
    im.save(chemin, "JPEG", quality=QUALITE, optimize=True, progressive=True)  # sans EXIF
    return im.size


def remplacer_bloc(texte, nom, contenu):
    motif = re.compile(r"(<!-- %s:debut[^>]*-->\n)(.*?)(\s*<!-- %s:fin -->)" % (nom, nom), re.S)
    if not motif.search(texte):
        sys.exit("bloc <!-- %s:debut --> introuvable dans site/index.html" % nom)
    return motif.sub(lambda m: m.group(1) + contenu.rstrip("\n") + m.group(3), texte, count=1)


def figure(n, taille, legende, premiere, lazy=True):
    w, h = taille
    alt = html.escape(legende or "Capture en jeu : l'écran GPS de la cabine affiche RoadDeck")
    leg = html.escape(legende) if legende else ""
    return (
        '        <figure>\n'
        '          <a href="img/jeu-{n}.jpg"><img src="img/jeu-{n}-960.jpg" srcset="img/jeu-{n}-960.jpg 960w, img/jeu-{n}.jpg 1920w" '
        'sizes="{sizes}" width="{w}" height="{h}"{lazy} alt="{alt}"></a>\n'
        '{cap}'
        '        </figure>\n'
    ).format(n=n, w=w, h=h, alt=alt, lazy=' loading="lazy"' if lazy else "",
             sizes="(min-width: 1240px) 1180px, 100vw" if premiere else "(min-width: 760px) 33vw, 100vw",
             cap=('          <figcaption>%s</figcaption>\n' % leg) if leg else "")


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass
    ap = argparse.ArgumentParser(description="Prépare les captures en jeu pour docs/img et site/img.")
    ap.add_argument("captures", nargs="+", help="captures PNG du jeu, dans l'ordre d'affichage (3 ou 4 conseillées)")
    ap.add_argument("--legendes", default="", help="légendes séparées par | (dans l'ordre des captures)")
    ap.add_argument("--hero", type=int, default=0, help="numéro de la capture à mettre en image principale du héro")
    ap.add_argument("--rapport", default="16:9", help="rapport du recadrage centré, ex. 16:9 ou 21:9 ; 0 = aucun")
    ap.add_argument("--sans-page", action="store_true", help="ne pas modifier site/index.html")
    a = ap.parse_args()

    rapport = 0
    if a.rapport not in ("0", ""):
        x, y = a.rapport.split(":")
        rapport = float(x) / float(y)
    legendes = [l.strip() for l in a.legendes.split("|")] if a.legendes else []
    os.makedirs(DOCS, exist_ok=True)
    os.makedirs(SITE, exist_ok=True)

    tailles = []
    for i, src in enumerate(a.captures, 1):
        im = recadrer(Image.open(src).convert("RGB"), rapport)
        for dossier in (DOCS, SITE):
            for largeur, suffixe in TAILLES:
                t = enregistrer(im, largeur, os.path.join(dossier, "jeu-%d%s.jpg" % (i, suffixe)))
                if largeur == 960 and dossier == SITE:
                    tailles.append(t)
        ko = os.path.getsize(os.path.join(SITE, "jeu-%d.jpg" % i)) // 1024
        print("jeu-%d.jpg : %s -> %dx%d (%d Ko en 1920)" % (i, os.path.basename(src), im.width, im.height, ko))

    if a.sans_page:
        return
    with open(PAGE, encoding="utf-8") as f:
        texte = f.read()
    leg = lambda i: legendes[i - 1] if i - 1 < len(legendes) else ""
    bloc = '      <div class="shots">\n' + "".join(
        figure(i, tailles[i - 1], leg(i), i == 1) for i in range(1, len(a.captures) + 1)) + '      </div>\n'
    texte = remplacer_bloc(texte, "jeu", bloc)
    if a.hero:
        n = a.hero
        w, h = tailles[n - 1]
        hero = (
            '      <figure class="hero-shot">\n'
            '        <img src="img/jeu-{n}-960.jpg" srcset="img/jeu-{n}-960.jpg 960w, img/jeu-{n}.jpg 1920w" '
            'sizes="(min-width: 960px) 54vw, 100vw" width="{w}" height="{h}" alt="{alt}">\n'
            '        <figcaption>Capture en jeu : RoadDeck sur l’écran GPS de la cabine.</figcaption>\n'
            '      </figure>\n'
        ).format(n=n, w=w, h=h, alt=html.escape(leg(n) or "Capture en jeu : l'écran GPS de la cabine affiche le guidage RoadDeck"))
        texte = remplacer_bloc(texte, "hero", hero)
    with open(PAGE, "w", encoding="utf-8", newline="\n") as f:
        f.write(texte)
    print("site/index.html : bloc « En jeu » mis à jour%s" % (", héro : capture %d" % a.hero if a.hero else ""))
    print("README.md : ajoutez par exemple ![En jeu](docs/img/jeu-1-960.jpg)")


if __name__ == "__main__":
    main()
