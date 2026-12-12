#!/usr/bin/env python3
"""Warstwice do hero strony głównej z modelu terenu raportu demo.

Czyta data/<id>/dem.png (256 poziomów między dem.min i dem.max z report.json),
wygładza, wyznacza warstwice co --step metrów i zapisuje uproszczone linie jako
SVG bez stylów (kolory i animację nadaje styles.css po wstawieniu do strony).

    python3 scripts/hero_contours.py szczyrk site/assets/img/topo.svg
Wymaga: numpy, scipy, matplotlib, Pillow (tylko przy generowaniu, nie w buildzie).
"""
import argparse, json, pathlib
import numpy as np
from PIL import Image
from scipy.ndimage import gaussian_filter
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt


def rdp(pts, eps):
    """Upraszczanie linii (Douglas-Peucker), iteracyjnie."""
    if len(pts) < 3:
        return pts
    keep = np.zeros(len(pts), bool); keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        if b <= a + 1:
            continue
        p, q = pts[a], pts[b]; d = q - p; n = np.hypot(*d) or 1e-9
        seg = pts[a + 1:b]
        dist = np.abs(d[0] * (seg[:, 1] - p[1]) - d[1] * (seg[:, 0] - p[0])) / n
        i = int(np.argmax(dist))
        if dist[i] > eps:
            m = a + 1 + i; keep[m] = True; stack += [(a, m), (m, b)]
    return pts[keep]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("id"); ap.add_argument("out")
    ap.add_argument("--step", type=float, default=20)
    ap.add_argument("--index", type=int, default=5, help="co która warstwica gruba")
    ap.add_argument("--sigma", type=float, default=2.5)
    ap.add_argument("--eps", type=float, default=0.6)
    ap.add_argument("--min-len", type=int, default=12)
    a = ap.parse_args()
    root = pathlib.Path(__file__).resolve().parent.parent / "site" / "data" / a.id
    dem = json.loads((root / "report.json").read_text())["dem"]
    px = np.asarray(Image.open(root / "dem.png").convert("L"), float)
    z = gaussian_filter(dem["min"] + px / 255 * (dem["max"] - dem["min"]), a.sigma)
    n = z.shape[0]
    lo = np.ceil(z.min() / a.step) * a.step
    levels = np.arange(lo, z.max(), a.step)
    cs = plt.contour(np.arange(z.shape[1]), np.arange(n), z, levels=levels)
    out = [f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {z.shape[1]} {n}" preserveAspectRatio="xMidYMid slice" fill="none">']
    count = 0
    for lev, segs in zip(cs.levels, cs.allsegs):
        ix = round(lev / a.step) % a.index == 0
        for s in segs:
            if len(s) < a.min_len:
                continue
            s = rdp(np.asarray(s), a.eps)
            d = "M" + " ".join(f"{x:.1f} {y:.1f}" for x, y in s)
            out.append(f'<path{" class=\"ix\"" if ix else ""} pathLength="1" d="{d}"/>')
            count += 1
    out.append("</svg>")
    pathlib.Path(a.out).write_text("\n".join(out) + "\n")
    print(f"{count} linii, {len(levels)} poziomów, {pathlib.Path(a.out).stat().st_size / 1024:.0f} kB")


if __name__ == "__main__":
    main()
