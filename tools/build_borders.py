"""Подготовка срезов исторических границ из набора historical-basemaps (github.com/aourednik/historical-basemaps, GPL-3.0).

    python -I tools/build_borders.py <папка geojson из набора> [файл для списка названий]

Что делает: берёт world_*.geojson в пределах шкалы пакета, упрощает контуры, округляет координаты,
выставляет обход колец так, как его ждёт d3-geo, считает точку подписи и пишет лёгкие файлы
в data/real/borders/ вместе с index.json.
"""
import json
import pathlib
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")
ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "real" / "borders"
pack = json.loads((ROOT / "data" / "real" / "pack.json").read_text(encoding="utf-8"))
MIN_YEAR, MAX_YEAR = pack["timeline"]["min"], pack["timeline"]["max"]
TOL = 0.04          # допуск упрощения, градусы (~4 км)
MIN_AREA = 0.004    # мельче этого островки отбрасываются, если у страны есть части крупнее


def year_of(name):
    m = re.fullmatch(r"world_(bc)?(\d+)\.geojson", name)
    if not m:
        return None
    return -int(m[2]) if m[1] else int(m[2])


def simplify(pts, tol):
    """Дуглас — Пекер без рекурсии."""
    n = len(pts)
    if n < 5:
        return pts
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    t2 = tol * tol
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        length = dx * dx + dy * dy
        best, bd = -1, t2
        for i in range(a + 1, b):
            px, py = pts[i]
            if length == 0:
                d = (px - ax) ** 2 + (py - ay) ** 2
            else:
                t = ((px - ax) * dx + (py - ay) * dy) / length
                t = 0 if t < 0 else 1 if t > 1 else t
                d = (px - ax - t * dx) ** 2 + (py - ay - t * dy) ** 2
            if d > bd:
                bd, best = d, i
        if best >= 0:
            keep[best] = True
            stack.append((a, best))
            stack.append((best, b))
    return [p for p, k in zip(pts, keep) if k]


def signed_area(r):
    s = 0.0
    for i in range(len(r) - 1):
        s += r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]
    return s / 2


def centroid(r):
    a = signed_area(r)
    if abs(a) < 1e-9:
        return [r[0][0], r[0][1]]
    cx = cy = 0.0
    for i in range(len(r) - 1):
        f = r[i][0] * r[i + 1][1] - r[i + 1][0] * r[i][1]
        cx += (r[i][0] + r[i + 1][0]) * f
        cy += (r[i][1] + r[i + 1][1]) * f
    return [round(cx / (6 * a), 2), round(cy / (6 * a), 2)]


def clean_ring(ring):
    pts = []
    for p in ring:
        if not isinstance(p, list) or len(p) < 2:
            continue
        q = (round(float(p[0]), 2), round(float(p[1]), 2))
        if not pts or pts[-1] != q:
            pts.append(q)
    if len(pts) < 4:
        return None
    if pts[0] != pts[-1]:
        pts.append(pts[0])
    pts = simplify(pts, TOL)
    return pts if len(pts) >= 4 else None


def convert(geom):
    """→ (список многоугольников, площадь, точка подписи). Внешнее кольцо по часовой стрелке, дыры — против."""
    if not geom:
        return [], 0, None
    polys = geom["coordinates"] if geom["type"] == "MultiPolygon" else [geom["coordinates"]] if geom["type"] == "Polygon" else []
    out = []
    for poly in polys:
        if not poly:
            continue
        ext = clean_ring(poly[0])
        if not ext:
            continue
        a = signed_area(ext)
        if abs(a) < 1e-6:
            continue
        if a > 0:
            ext = ext[::-1]
        rings = [ext]
        for h in poly[1:]:
            hole = clean_ring(h)
            if hole and abs(signed_area(hole)) > 0.05:
                rings.append(hole if signed_area(hole) > 0 else hole[::-1])
        out.append((abs(a), rings))
    if not out:
        return [], 0, None
    out.sort(key=lambda x: -x[0])
    kept = [out[0]] + [o for o in out[1:] if o[0] >= MIN_AREA]
    total = sum(o[0] for o in kept)
    return [[[list(p) for p in ring] for ring in rings] for _, rings in kept], round(total, 2), centroid(kept[0][1][0])


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src = pathlib.Path(sys.argv[1])
    OUT.mkdir(parents=True, exist_ok=True)
    index, names = [], {}
    files = sorted((year_of(f.name), f) for f in src.glob("world_*.geojson") if year_of(f.name) is not None)
    for year, f in files:
        if year < MIN_YEAR or year > MAX_YEAR:
            continue
        data = json.loads(f.read_text(encoding="utf-8"))
        feats = []
        for ft in data.get("features", []):
            pr = ft.get("properties") or {}
            name = (pr.get("NAME") or "").strip()
            if not name:
                continue
            polys, area, c = convert(ft.get("geometry"))
            if not polys:
                continue
            props = {"n": name, "c": c, "a": area}
            subj = (pr.get("SUBJECTO") or "").strip()
            if subj and subj != name:
                props["s"] = subj
            feats.append({"type": "Feature", "properties": props,
                          "geometry": {"type": "MultiPolygon", "coordinates": polys}})
            rec = names.setdefault(name, [year, year, 0.0])
            rec[1] = year
            rec[2] = max(rec[2], area)
        out_name = f"{year}.json"
        (OUT / out_name).write_text(json.dumps({"type": "FeatureCollection", "year": year, "features": feats},
                                               ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        index.append({"year": year, "file": out_name, "count": len(feats)})
        print(f"{year:>6}: {len(feats):>4} областей, {(OUT / out_name).stat().st_size // 1024} КБ")
    (OUT / "index.json").write_text(json.dumps(index, ensure_ascii=False, indent=1), encoding="utf-8")
    if len(sys.argv) > 2:
        lines = [f"{n}\t{a}\t{b}\t{s}" for n, (a, b, s) in sorted(names.items())]
        pathlib.Path(sys.argv[2]).write_text("\n".join(lines), encoding="utf-8")
    total = sum(p.stat().st_size for p in OUT.glob("*.json"))
    print(f"срезов: {len(index)}, названий: {len(names)}, всего {total / 1e6:.1f} МБ")


main()
