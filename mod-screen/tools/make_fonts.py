"""RoadDeck Screen - police Inter intégrée à la DLL (même police que l'appli web).

Lit les fichiers Inter de l'appli (web/fonts/inter-latin*.woff2, variables, SIL Open Font License 1.1), fige
les graisses utilisées par l'écran GPS (500, 600, 800), fusionne latin + latin étendu, et écrit un en-tête C++
(tableaux d'octets) inclus par roaddeck_screen.cpp quand RDS_INTER est défini (voir plugin/build.bat).
La DLL charge ces polices en mémoire (DirectWrite) : rien à installer dans Windows ni dans le jeu.

Usage : python make_fonts.py <sortie.h>      (nécessite fontTools et brotli : pip install fonttools brotli)
"""
import io
import os
import sys

from fontTools import merge
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SRC = os.path.join(ROOT, "web", "fonts")
WEIGHTS = (500, 600, 800)


def instance(weight, tmp):
    parts = []
    for name in ("inter-latin", "inter-latin-ext"):
        font = TTFont(os.path.join(SRC, name + ".woff2"))
        static = instancer.instantiateVariableFont(font, {"wght": weight}, updateFontNames=True)
        static.flavor = None
        path = os.path.join(tmp, "%s-%d.ttf" % (name, weight))
        static.save(path)
        parts.append(path)
    merged = merge.Merger().merge(parts)
    buf = io.BytesIO()
    merged.save(buf)
    return buf.getvalue()


def main():
    out = os.path.abspath(sys.argv[1])
    tmp = os.path.join(os.path.dirname(out), "fonts_tmp")
    os.makedirs(tmp, exist_ok=True)
    lines = ["// Généré par mod-screen/tools/make_fonts.py : Inter (SIL OFL 1.1, Copyright 2016 The Inter Project Authors)",
             "#pragma once"]
    table = []
    for w in WEIGHTS:
        data = instance(w, tmp)
        lines.append("static const unsigned char inter_%d[%d] = {" % (w, len(data)))
        for i in range(0, len(data), 32):
            lines.append(",".join(str(b) for b in data[i:i + 32]) + ",")
        lines.append("};")
        table.append("{inter_%d, sizeof inter_%d}" % (w, w))
        print("Inter %d : %d Ko" % (w, len(data) // 1024))
    lines.append("struct RdsFont { const unsigned char *data; unsigned size; };")
    lines.append("static const RdsFont rds_fonts[] = {%s};" % ", ".join(table))
    with open(out, "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print("En-tête : %s" % out)


if __name__ == "__main__":
    main()
