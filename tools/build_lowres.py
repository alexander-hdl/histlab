"""Сборка облегчённой береговой линии для общего вида карты.

    python -I tools/build_lowres.py

Читает vendor/land-50m.json (TopoJSON), упрощает контуры, отбрасывает мелкие острова и пишет
vendor/land-lowres.json (GeoJSON). Полный контур остаётся для приближения и всех расчётов.
"""
import json
import math
import os
import sys

sys.dont_write_bytecode = True
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_geo import area2, simplify, write  # noqa: E402

TOL = 0.11        # допуск упрощения, градусы: меньше пикселя, пока на общем виде k < 2.5
MIN_AREA = 0.05   # острова и озёра мельче (кв. градусы с поправкой на широту, около 600 км²) не берём


def decode(topo):
    """Дуги TopoJSON: приращения в целых числах -> градусы."""
    (sx, sy), (tx, ty) = topo['transform']['scale'], topo['transform']['translate']
    out = []
    for arc in topo['arcs']:
        x = y = 0
        pts = []
        for dx, dy in arc:
            x += dx
            y += dy
            pts.append((x * sx + tx, y * sy + ty))
        out.append(pts)
    return out


def polygons(obj):
    if obj['type'] == 'GeometryCollection':
        for g in obj['geometries']:
            yield from polygons(g)
    elif obj['type'] == 'Polygon':
        yield obj['arcs']
    elif obj['type'] == 'MultiPolygon':
        yield from obj['arcs']


def ring(arcs, ids):
    pts = []
    for i in ids:
        a = arcs[i] if i >= 0 else arcs[~i][::-1]
        pts.extend(a[1:] if pts else a)
    return pts


def thin(pts):
    """Упрощение замкнутого контура. Разрез по 180-му меридиану и полюс не трогаем."""
    far = max(range(len(pts)), key=lambda i: math.dist(pts[i], pts[0]))
    anchors = {0, far, len(pts) - 1}
    anchors.update(i for i, (x, y) in enumerate(pts) if abs(x) > 179.99 or y < -89)
    anchors = sorted(anchors)
    out = [pts[0]]
    for a, b in zip(anchors, anchors[1:]):
        out.extend(simplify(pts[a:b + 1], TOL)[1:])
    return out


def size(pts):
    lat = sum(p[1] for p in pts) / len(pts)
    return abs(area2(pts)) / 2 * math.cos(math.radians(lat))


def main():
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    with open(os.path.join(root, 'vendor', 'land-50m.json'), encoding='utf-8') as f:
        topo = json.load(f)
    arcs = decode(topo)
    out, before, after = [], 0, 0
    for poly in polygons(topo['objects']['land']):
        rings = []
        for i, ids in enumerate(poly):
            pts = ring(arcs, ids)
            before += len(pts)
            # контур, разрезанный меридианом, может дать почти нулевую площадь на плоскости — он крупный
            keep = size(pts) >= MIN_AREA or any(abs(x) > 179.99 for x, _ in pts)
            low = [[round(x, 2), round(y, 2)] for x, y in thin(pts)] if keep else []
            if len(low) < 4:
                if i == 0:
                    break  # нет внешнего контура — не нужны и дыры
                continue
            rings.append(low)
            after += len(low)
        if rings:
            out.append(rings)
    path = os.path.join(root, 'vendor', 'land-lowres.json')
    data = {'type': 'Feature', 'properties': {'source': 'из vendor/land-50m.json, сборка: tools/build_lowres.py'},
            'geometry': {'type': 'MultiPolygon', 'coordinates': out}}
    bytes_ = write(path, data)
    print(f'точек: {before} -> {after} (в {before / after:.1f} раза меньше), контуров: {len(out)}, {bytes_ // 1024} КБ')


if __name__ == '__main__':
    main()
