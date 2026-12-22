"""Сборка слоя ориентиров (реки, озёра, города) из набора Natural Earth.

    python -I tools/build_geo.py <папка с исходными .geojson> [папка назначения = vendor/geo]

Нужны три файла Natural Earth (https://github.com/nvkelso/natural-earth-vector, папка geojson):
    ne_10m_rivers_lake_centerlines.geojson, ne_10m_lakes.geojson, ne_50m_populated_places.geojson

Что делает: упрощает линии, округляет координаты до сотых градуса, оставляет только нужные поля.
Выкидывает то, чего в истории не было: водохранилища, каналы, научные станции.
Русские названия рек берутся из tools/river-names.ru.json (в наборе их нет), озёр и городов — из самого набора.
"""
import json
import math
import os
import re
import sys

TOL = 0.012          # допуск упрощения, градусы (около километра)
MAX_RANK = 9         # реки и озёра мельче не берём

# подписи озёр: исправления и то, что подписывать не нужно ('' — без подписи)
LAKE_NAMES = {
    'South Aral Sea': 'Аральское море', 'North Aral Sea': '', 'Lake Turkana': 'Туркана', 'Lake of the Woods': 'Лесное озеро',
    'Kaliningradskiy Zaliv': '', 'Zalew Wislany': 'Вислинский залив', 'IJsselmeer': '', 'McLeod Bay': '', 'Whitefish Bay': '',
    'Saginaw Bay': '', 'North Channel': '', 'Georgian Bay': '', 'St. Marys River': '', 'Laguna Madre': '', 'Lake Eyre North': 'Эйр',
    'Lake Winnebago': 'Виннебаго', 'Hongze Hu': 'Хунцзэху', 'Syvash': 'Сиваш',
}
LAKE_DROP = {'Salton Sea'}   # появилось в XX веке


def simplify(pts, tol):
    """Алгоритм Дугласа — Пекера без рекурсии."""
    n = len(pts)
    if n < 3:
        return pts
    keep = [False] * n
    keep[0] = keep[-1] = True
    stack = [(0, n - 1)]
    while stack:
        a, b = stack.pop()
        ax, ay = pts[a]
        bx, by = pts[b]
        dx, dy = bx - ax, by - ay
        d2 = dx * dx + dy * dy
        worst, wi = 0.0, -1
        for i in range(a + 1, b):
            px, py = pts[i]
            if d2 == 0:
                d = math.hypot(px - ax, py - ay)
            else:
                t = max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / d2))
                d = math.hypot(px - ax - t * dx, py - ay - t * dy)
            if d > worst:
                worst, wi = d, i
        if worst > tol:
            keep[wi] = True
            stack.append((a, wi))
            stack.append((wi, b))
    return [p for p, k in zip(pts, keep) if k]


def rnd(pts):
    out = []
    for x, y in pts:
        p = [round(x, 2), round(y, 2)]
        if not out or out[-1] != p:
            out.append(p)
    return out


def length(pts):
    return sum(math.hypot(b[0] - a[0], b[1] - a[1]) for a, b in zip(pts, pts[1:]))


def midpoint(pts):
    """Точка на середине линии по длине."""
    half = length(pts) / 2
    run = 0.0
    for a, b in zip(pts, pts[1:]):
        seg = math.hypot(b[0] - a[0], b[1] - a[1])
        if seg and run + seg >= half:
            t = (half - run) / seg
            return [round(a[0] + (b[0] - a[0]) * t, 2), round(a[1] + (b[1] - a[1]) * t, 2)]
        run += seg
    return pts[len(pts) // 2]


def area2(ring):
    """Удвоенная площадь со знаком: плюс — обход против часовой стрелки."""
    return sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(ring, ring[1:]))


def load(src, name):
    with open(os.path.join(src, name + '.geojson'), encoding='utf-8') as f:
        return json.load(f)['features']


def clean(s):
    return re.sub(r'\s+', ' ', (s or '').replace('́', '')).strip()  # заодно убираем знак ударения


def build_rivers(src, names):
    out = []
    unnamed = set()
    for f in load(src, 'ne_10m_rivers_lake_centerlines'):
        p = f['properties']
        en = clean(p.get('name_en') or p.get('name'))
        if re.search(r'canal|csatorna|channel', en, re.I):
            continue
        rank = int(p['scalerank'])
        if rank == 0:
            rank = 8  # единственная запись с рангом 0 — небольшая река в Новой Зеландии
        if rank > MAX_RANK or not f['geometry']:
            continue
        lines = []
        for line in f['geometry']['coordinates']:
            pts = rnd(simplify([(c[0], c[1]) for c in line], TOL if rank <= 6 else TOL * 1.6))
            if len(pts) >= 2:
                lines.append(pts)
        if not lines:
            continue
        ru = names.get(en, '')
        if en and not ru and rank <= 5:
            unnamed.add(en)
        longest = max(lines, key=length)
        rec = {'r': rank, 'l': lines}
        if ru and length(longest) > 0.6:
            rec['n'] = ru
            rec['at'] = midpoint(longest)
            rec['len'] = round(sum(length(l) for l in lines), 1)
        out.append(rec)
    out.sort(key=lambda r: (r['r'], -r.get('len', 0)))
    return out, sorted(unnamed)


def build_lakes(src):
    out = []
    for f in load(src, 'ne_10m_lakes'):
        p = f['properties']
        if p['featurecla'] == 'Reservoir' or p.get('name') in LAKE_DROP or not f['geometry']:
            continue
        rank = int(p['scalerank'])
        if rank > MAX_RANK:
            continue
        g = f['geometry']
        polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates']
        recs = []
        for poly in polys:
            rings = []
            for i, ring in enumerate(poly):
                pts = rnd(simplify([(c[0], c[1]) for c in ring], TOL))
                if len(pts) < 4:
                    continue
                if pts[0] != pts[-1]:
                    pts.append(pts[0])
                # d3 считает на сфере: внешний контур — по часовой стрелке, дыры — против
                ccw = area2(pts) > 0
                if (i == 0) == ccw:
                    pts.reverse()
                rings.append(pts)
            if rings and len(poly[0]) >= 4 and rings[0][0] == rings[0][-1] and abs(area2(rings[0])) > 0:
                recs.append({'r': rank, 'p': rings, 'a': abs(area2(rings[0])) / 2})
        if not recs:
            continue
        big = max(recs, key=lambda r: r['a'])
        name = LAKE_NAMES.get(p.get('name'), clean(p.get('name_ru')))
        name = re.sub(r'^(озеро|залив)\s+', '', name)
        if name and rank <= 6:
            xs = [c[0] for c in big['p'][0]]
            ys = [c[1] for c in big['p'][0]]
            big['n'] = name
            big['at'] = [round((min(xs) + max(xs)) / 2, 2), round((min(ys) + max(ys)) / 2, 2)]
        for r in recs:
            r['a'] = round(r['a'], 3)
            out.append(r)
    out.sort(key=lambda r: (r['r'], -r['a']))
    return out


def build_places(src):
    out = []
    for f in load(src, 'ne_50m_populated_places'):
        p = f['properties']
        if p['FEATURECLA'] == 'Scientific station' or not f['geometry']:
            continue
        name = clean(re.sub(r'\s*\(.*?\)', '', p.get('NAME_RU') or ''))
        if not name:
            continue
        lon, lat = f['geometry']['coordinates'][:2]
        out.append((int(p['SCALERANK']), -int(p.get('POP_MAX') or 0), [round(lon, 2), round(lat, 2), name, int(p['SCALERANK'])]))
    out.sort(key=lambda t: (t[0], t[1]))
    return [t[2] for t in out]


def write(path, obj):
    with open(path, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(obj, f, ensure_ascii=False, separators=(',', ':'))
    return os.path.getsize(path)


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    src = sys.argv[1]
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    dst = sys.argv[2] if len(sys.argv) > 2 else os.path.join(root, 'vendor', 'geo')
    os.makedirs(dst, exist_ok=True)
    with open(os.path.join(root, 'tools', 'river-names.ru.json'), encoding='utf-8') as f:
        names = {k: v for k, v in json.load(f).items() if k != '_'}

    rivers, unnamed = build_rivers(src, names)
    lakes = build_lakes(src)
    places = build_places(src)
    note = 'Natural Earth (общественное достояние), пересборка: tools/build_geo.py'
    for name, key, data in (('rivers', 'rivers', rivers), ('lakes', 'lakes', lakes), ('places', 'places', places)):
        size = write(os.path.join(dst, name + '.json'), {'source': note, key: data})
        print(f'{name}: {len(data)} записей, {size // 1024} КБ')
    print('рек с подписью:', sum(1 for r in rivers if 'n' in r), '· озёр с подписью:', sum(1 for r in lakes if 'n' in r))
    used = {r['n'] for r in rivers if 'n' in r}
    missing = sorted(k for k, v in names.items() if v not in used)
    if missing:
        print('в таблице есть, в наборе не нашлись:', len(missing))
    if unnamed:
        print('крупные реки без русского названия:', len(unnamed))


if __name__ == '__main__':
    main()
