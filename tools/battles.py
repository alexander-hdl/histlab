"""Проверка схем сражений и сборка их списка для движка.

    python tools/battles.py

Проверяет data/real/battles/bt-*.json по разделу «Сражение» из data/SCHEMA.md.
Файлы без ошибок попадают в data/real/battles/index.json; код возврата 1, если ошибки есть.
"""
import json
import math
import pathlib
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")

PACK = pathlib.Path(__file__).resolve().parent.parent / "data" / "real"
DIR = PACK / "battles"
KINDS = {"infantry", "cavalry", "ranged", "artillery", "ships", "chariots", "elephants", "armor", "hq"}
MOVES = {"move", "attack", "retreat", "rout"}
LINES, POLYS, POINTS = {"river", "road", "wall"}, {"water", "forest", "marsh"}, {"hill", "town", "camp", "bridge"}
END_TOLERANCE = 0.3  # км: насколько конец стрелки может не доходить до отряда


def is_num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def is_str(v):
    return isinstance(v, str) and bool(v.strip())


def as_list(v, what, err):
    if v is None:
        return []
    if not isinstance(v, list):
        err(f"{what} должен быть списком")
        return []
    return v


def check(b, stem, regions, events):
    errors = []
    err = errors.append
    if not isinstance(b, dict):
        return ["в файле должен быть один объект"]
    for k in ("id", "title", "place", "region", "outcome", "note"):
        if not is_str(b.get(k)):
            err(f"нет строки «{k}»")
    for k in ("date", "war", "event", "losses"):
        if k in b and b[k] is not None and not is_str(b[k]):
            err(f"«{k}» должно быть строкой")
    if b.get("id") != stem or not stem.startswith("bt-"):
        err(f"id «{b.get('id')}» должен начинаться с bt- и совпадать с именем файла")
    y = b.get("year")
    if not isinstance(y, int) or isinstance(y, bool) or y == 0:
        err("year должен быть целым числом, не нулём")
    lon, lat = b.get("lon"), b.get("lat")
    if not (is_num(lon) and is_num(lat) and -180 <= lon <= 180 and -90 <= lat <= 90):
        err("lon/lat: нужны числа в допустимых пределах")
    if is_str(b.get("region")) and b["region"] not in regions:
        err(f"region «{b['region']}» нет в pack.json")
    if is_str(b.get("event")) and b["event"] not in events:
        err(f"event «{b['event']}» нет в data/real/events")
    if "approx" in b and not isinstance(b["approx"], bool):
        err("approx должен быть true или false")
    if "sources" in b and not isinstance(b["sources"], list):
        err("sources должен быть списком")

    field = b.get("field")
    if not (isinstance(field, list) and len(field) == 4 and all(map(is_num, field)) and field[0] < field[2] and field[1] < field[3]):
        err("field: нужно [x0, y0, x1, y1] с x0<x1 и y0<y1")
        return errors
    x0, y0, x1, y1 = field
    ratio = (x1 - x0) / (y1 - y0)
    if not 1 - 1e-9 <= ratio <= 2 + 1e-9:
        err(f"field: отношение ширины к высоте {ratio:.2f}, нужно от 1 до 2")

    def point(p, where, size=2):
        if not (isinstance(p, list) and len(p) == size and all(map(is_num, p))):
            err(f"{where}: нужно {size} числа")
            return False
        if not (x0 <= p[0] <= x1 and y0 <= p[1] <= y1):
            err(f"{where}: точка [{p[0]}, {p[1]}] вне field")
        return True

    sides = as_list(b.get("sides"), "sides", err)
    side_ids = []
    if len(sides) != 2:
        err("сторон должно быть ровно две")
    for s in sides:
        if not isinstance(s, dict) or not is_str(s.get("id")) or not is_str(s.get("name")):
            err("у стороны должны быть id и name")
            continue
        side_ids.append(s["id"])
        if not (isinstance(s.get("color"), str) and re.fullmatch(r"#[0-9a-fA-F]{6}", s["color"])):
            err(f"сторона {s['id']}: color должен быть вида #rrggbb")
        for k in ("leader", "strength"):
            if k in s and not is_str(s[k]):
                err(f"сторона {s['id']}: «{k}» должно быть строкой")
    if len(set(side_ids)) != len(side_ids) or set(side_ids) - {"a", "b"}:
        err("id сторон — «a» и «b»")

    for i, t in enumerate(as_list(b.get("terrain"), "terrain", err)):
        where = f"terrain[{i}]"
        if not isinstance(t, dict) or t.get("type") not in LINES | POLYS | POINTS:
            err(f"{where}: неизвестный type")
            continue
        kind = t["type"]
        if "name" in t and not is_str(t["name"]):
            err(f"{where}: name должно быть строкой")
        if kind in POINTS:
            point(t.get("at"), f"{where}.at")
            if kind == "hill" and not (is_num(t.get("r")) and t["r"] > 0):
                err(f"{where}: у высоты нужен r > 0")
            if "side" in t and t["side"] not in side_ids:
                err(f"{where}: нет стороны «{t['side']}»")
        else:
            key, least = ("line", 2) if kind in LINES else ("poly", 3)
            pts = t.get(key)
            if not isinstance(pts, list) or len(pts) < least:
                err(f"{where}: {key} — не меньше {least} точек")
                continue
            for j, p in enumerate(pts):
                point(p, f"{where}.{key}[{j}]")

    units = {}
    for u in as_list(b.get("units"), "units", err):
        if not isinstance(u, dict) or not is_str(u.get("id")):
            err("units: у отряда должен быть id")
            continue
        uid = u["id"]
        if uid in units:
            err(f"отряд «{uid}» описан дважды")
        units[uid] = u
        if u.get("side") not in side_ids:
            err(f"{uid}: нет стороны «{u.get('side')}»")
        if u.get("kind") not in KINDS:
            err(f"{uid}: неизвестный kind «{u.get('kind')}»")
        if not is_str(u.get("name")):
            err(f"{uid}: нет name")
        if type(u.get("size")) is not int or not 1 <= u["size"] <= 3:
            err(f"{uid}: size — 1, 2 или 3")
    if not units:
        err("нет отрядов")

    phases = as_list(b.get("phases"), "phases", err)
    if not 3 <= len(phases) <= 7:
        err(f"фаз должно быть от 3 до 7, а не {len(phases)}")
    pos, gone = {}, set()
    for n, p in enumerate(phases, 1):
        where = f"фаза {n}"
        if not isinstance(p, dict):
            err(f"{where}: должна быть объектом")
            continue
        for k in ("title", "text"):
            if not is_str(p.get(k)):
                err(f"{where}: нет «{k}»")
        if "when" in p and not is_str(p["when"]):
            err(f"{where}: when должно быть строкой")

        def ref(uid):
            if not isinstance(uid, str) or uid not in units:
                err(f"{where}: нет отряда «{uid}»")
                return False
            if uid in gone:
                err(f"{where}: отряд «{uid}» уже выбыл")
            return True

        at = p.get("at") or {}
        if not isinstance(at, dict):
            err(f"{where}: at должен быть объектом")
            at = {}
        if n == 1 and not at:
            err("в первой фазе нужен at")
        for uid, v in at.items():
            if ref(uid) and point(v, f"{where}, at «{uid}»", 3):
                pos[uid] = v
        ends = {}
        for m in as_list(p.get("moves"), f"{where}: moves", err):
            if not isinstance(m, dict) or not ref(m.get("unit")):
                continue
            uid = m["unit"]
            if m.get("kind") not in MOVES:
                err(f"{where}, {uid}: неизвестный kind стрелки «{m.get('kind')}»")
            path = m.get("path")
            if not isinstance(path, list) or len(path) < 2:
                err(f"{where}, {uid}: path — не меньше двух точек")
                continue
            if all([point(q, f"{where}, path «{uid}»") for q in path]):
                ends.setdefault(uid, []).append(path[-1])
            if uid not in pos:
                err(f"{where}: у отряда «{uid}» стрелка, но он ещё не появился")
        for uid, list_ in ends.items():
            # у отряда может быть несколько стрелок: достаточно, чтобы одна вела на его место
            if uid in at and uid in pos:
                gap = min(math.dist(e, pos[uid][:2]) for e in list_)
                if gap > END_TOLERANCE + 1e-9:
                    err(f"{where}, {uid}: конец path в {gap:.2f} км от положения в at")
        for j, c in enumerate(as_list(p.get("clash"), f"{where}: clash", err)):
            point(c, f"{where}, clash[{j}]")
        out = as_list(p.get("out"), f"{where}: out", err)
        for uid in out:
            if ref(uid) and uid not in pos:
                err(f"{where}: отряд «{uid}» выбывает, не появившись")
        gone.update(x for x in out if isinstance(x, str))
    for uid in units:
        if uid not in pos:
            err(f"отряд «{uid}» ни разу не поставлен на поле (at)")
    return errors


def main():
    regions = {r["id"] for r in json.loads((PACK / "pack.json").read_text(encoding="utf-8"))["regions"]}
    events = set()
    for f in (PACK / "events").glob("*.json"):
        try:
            events.update(e.get("id") for e in json.loads(f.read_text(encoding="utf-8")))
        except (ValueError, AttributeError, TypeError) as e:
            print(f"предупреждение: events/{f.name} не прочитан: {e}")

    index, bad, total = [], 0, 0
    files = sorted(DIR.glob("bt-*.json"))
    for f in files:
        try:
            b = json.loads(f.read_text(encoding="utf-8"))
            errors = check(b, f.stem, regions, events)
        except (ValueError, TypeError, KeyError, AttributeError) as e:
            errors = [f"не читается: {e}"]
        if errors:
            bad += 1
            total += len(errors)
            for e in errors[:8]:
                print(f"{f.name}: {e}")
            if len(errors) > 8:
                print(f"{f.name}: …и ещё {len(errors) - 8}")
            continue
        entry = {"id": b["id"], "file": f.name}
        entry.update({k: b.get(k) for k in ("title", "year", "date", "place", "lon", "lat", "region", "event", "war")})
        entry["sides"] = [s["name"] for s in b["sides"]]
        index.append(entry)

    index.sort(key=lambda e: (e["year"], e["id"]))
    body = ",\n".join(" " + json.dumps(e, ensure_ascii=False) for e in index)
    (DIR / "index.json").write_text(f"[\n{body}\n]\n" if index else "[]\n", encoding="utf-8", newline="\n")
    print(f"Сражений: {len(files)}, в индексе: {len(index)}, с ошибками: {bad}" + (f" (ошибок: {total})" if total else ""))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
