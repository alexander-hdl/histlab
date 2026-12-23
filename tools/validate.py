"""Проверка данных исторической лаборатории.

    python tools/validate.py            — проверить весь пакет data/real и ветки
    python tools/validate.py файл.json  — проверить отдельные файлы событий, держав, городов, областей, путей
"""
import json
import pathlib
import re
import sys

sys.stdout.reconfigure(encoding="utf-8")

ROOT = pathlib.Path(__file__).resolve().parent.parent
PACK = ROOT / "data" / "real"
pack = json.loads((PACK / "pack.json").read_text(encoding="utf-8"))
REGIONS = {r["id"] for r in pack["regions"]}
CATS = {c["id"] for c in pack["categories"]}
YMIN, YMAX = pack["timeline"]["min"], pack["timeline"]["max"]
errors, warnings = [], []


def err(where, msg):
    errors.append(f"{where}: {msg}")


def check_point(where, lon, lat, lon_max=180):
    if not isinstance(lon, (int, float)) or not isinstance(lat, (int, float)):
        err(where, "координаты должны быть числами")
    elif not (-180 <= lon <= lon_max and -90 <= lat <= 90):
        err(where, f"координаты вне диапазона: {lon}, {lat}")


def check_year(where, y, name="year"):
    if not isinstance(y, int) or isinstance(y, bool):
        err(where, f"{name} должен быть целым числом")
        return False
    if y == 0:
        err(where, f"{name}: нулевого года нет")
    if not (YMIN - 2000 <= y <= YMAX + 100):
        err(where, f"{name}={y} вне шкалы")
    return True


def check_sources(o, where):
    if "sources" not in o:
        return
    src = o["sources"]
    if not isinstance(src, list) or not src:
        err(where, "sources должен быть непустым списком ссылок")
        return
    for u in src:
        if not isinstance(u, str) or not re.fullmatch(r"https?://\S+", u):
            err(where, f"sources: не похоже на ссылку: {u}")


def check_event(e, where, partial=False):
    check_sources(e, where)
    need = ["id", "year", "title", "text", "place", "lon", "lat", "region", "cat", "weight"]
    if not partial:
        for k in need:
            if k not in e:
                err(where, f"нет поля {k}")
    if "year" in e and check_year(where, e["year"]) and "end" in e:
        if check_year(where, e["end"], "end") and e["end"] < e["year"]:
            err(where, "end раньше year")
    if isinstance(e.get("year"), int) and e.get("end", e["year"]) < YMIN:
        warnings.append(f"{where}: событие целиком раньше начала шкалы ({YMIN}) и на сайте не появится")
    if "lon" in e and "lat" in e:
        check_point(where, e["lon"], e["lat"])
    if "region" in e and e["region"] not in REGIONS:
        err(where, f"неизвестный регион {e['region']}")
    if "cat" in e and e["cat"] not in CATS:
        err(where, f"неизвестная категория {e['cat']}")
    if "weight" in e and e["weight"] not in (1, 2, 3):
        err(where, "weight должен быть 1, 2 или 3")
    if len(e.get("title", "")) > 70:
        warnings.append(f"{where}: длинный заголовок ({len(e['title'])})")
    if len(e.get("text", "")) > 450:
        warnings.append(f"{where}: длинный текст ({len(e['text'])})")


def is_int(v):
    return isinstance(v, int) and not isinstance(v, bool)


def check_names(o, where):
    names = o.get("names", [])
    if not isinstance(names, list):
        err(where, "names должен быть списком")
        return
    prev = None
    for i, n in enumerate(names):
        if not isinstance(n, dict) or not is_int(n.get("from")) or not isinstance(n.get("name"), str):
            err(where, f"names[{i}]: нужны поля from (год) и name (строка)")
            continue
        if prev is not None and n["from"] <= prev:
            err(where, "names должны идти по возрастанию from")
        prev = n["from"]


def check_gaps(o, where):
    if "gaps" not in o:
        return
    gaps = o["gaps"]
    if not isinstance(gaps, list) or not all(isinstance(g, list) and len(g) == 2 and all(map(is_int, g)) for g in gaps):
        err(where, "gaps: нужен список пар [с, по] из целых лет")
        return
    start, end = o.get("start"), o.get("end", YMAX)
    prev = None
    for a, b in gaps:
        if a == 0 or b == 0:
            err(where, "gaps: нулевого года нет")
        if b < a:
            err(where, f"gaps: пара [{a}, {b}] задом наперёд")
        if is_int(start) and is_int(end) and not (start < a and b < end):
            err(where, f"gaps: [{a}, {b}] выходит за срок существования")
        if prev is not None and a <= prev:
            err(where, "gaps пересекаются или идут не по порядку")
        prev = b


def check_fields(o, where, need, strings):
    for k in need:
        if k not in o:
            err(where, f"нет поля {k}")
    for k in strings:
        if k in o and (not isinstance(o[k], str) or not o[k].strip()):
            err(where, f"{k} должен быть непустой строкой")
    for k in ("start", "end"):
        if k in o:
            check_year(where, o[k], k)
    if is_int(o.get("start")) and is_int(o.get("end")) and o["end"] < o["start"]:
        err(where, "end раньше start")
    check_names(o, where)
    check_gaps(o, where)
    check_sources(o, where)


def check_place(p, where, prefix="pl-"):
    check_fields(p, where, ["id", "name", "lon", "lat", "region", "start", "rank", "text"], ["id", "name", "text"])
    if not str(p.get("id", "")).startswith(prefix):
        err(where, f"id города начинается с {prefix}")
    if "lon" in p and "lat" in p:
        check_point(where, p["lon"], p["lat"])
    if "region" in p and p["region"] not in REGIONS:
        err(where, f"неизвестный регион {p['region']}")
    if "rank" in p and p["rank"] not in (1, 2, 3):
        err(where, "rank должен быть 1, 2 или 3")
    if "approx" in p and not isinstance(p["approx"], bool):
        err(where, "approx должен быть true или false")


def check_seeds(seeds, where):
    if not isinstance(seeds, list) or not 1 <= len(seeds) <= 4:
        err(where, "seeds: нужно от 1 до 4 точек")
        return
    for pt in seeds:
        if not (isinstance(pt, list) and len(pt) == 2):
            err(where, f"точка должна быть [lon, lat]: {pt}")
        else:
            check_point(where, pt[0], pt[1], lon_max=260)


def check_region(r, where, polities, places, prefix="rg-"):
    check_fields(r, where, ["id", "parent", "name", "kind", "start", "end", "seeds", "text"], ["id", "parent", "name", "kind", "text"])
    if not str(r.get("id", "")).startswith(prefix):
        err(where, f"id области начинается с {prefix}")
    parent = polities.get(r.get("parent"))
    if parent is None:
        if "parent" in r:
            err(where, f"нет державы {r['parent']}")
    elif all(is_int(x.get(k)) for x in (r, parent) for k in ("start", "end")):
        if r["start"] < parent["start"] or r["end"] > parent["end"]:
            err(where, f"годы {r['start']}..{r['end']} выходят за годы державы {parent['start']}..{parent['end']}")
    if "seeds" in r:
        check_seeds(r["seeds"], where)
    stages = r.get("stages", [])
    if not isinstance(stages, list):
        err(where, "stages должен быть списком")
        stages = []
    prev = None
    for i, s in enumerate(stages):
        w = f"{where} stages[{i}]"
        if not isinstance(s, dict) or not is_int(s.get("from")) or "seeds" not in s:
            err(w, "нужны поля from (год) и seeds")
            continue
        if prev is not None and s["from"] <= prev:
            err(w, "этапы должны идти по возрастанию from")
        prev = s["from"]
        check_seeds(s["seeds"], w)
    if "capital" in r and r["capital"] not in places:
        err(where, f"столицы {r['capital']} нет среди городов")


ROUTE_KINDS = ("campaign", "voyage", "migration", "trade")


def check_route(r, where, prefix="rt-"):
    check_fields(r, where, ["id", "title", "kind", "region", "start", "end", "weight", "text"], ["id", "title", "text"])
    if not str(r.get("id", "")).startswith(prefix):
        err(where, f"id пути начинается с {prefix}")
    if "kind" in r and r["kind"] not in ROUTE_KINDS:
        err(where, f"kind должен быть одним из: {', '.join(ROUTE_KINDS)}")
    if "region" in r and r["region"] not in REGIONS:
        err(where, f"неизвестный регион {r['region']}")
    if "weight" in r and r["weight"] not in (1, 2, 3):
        err(where, "weight должен быть 1, 2 или 3")
    if "approx" in r and not isinstance(r["approx"], bool):
        err(where, "approx должен быть true или false")
    if ("path" in r) == ("paths" in r):
        err(where, "нужно одно из двух: path или paths")
        return
    lines = r["paths"] if "paths" in r else [r["path"]]
    if not isinstance(lines, list) or not lines:
        err(where, "paths должен быть непустым списком линий")
        return
    grows = r.get("kind") != "trade"
    for i, line in enumerate(lines):
        w = f"{where} линия {i}" if "paths" in r else where
        if not isinstance(line, list) or len(line) < 2:
            err(w, "в линии должно быть не меньше двух точек")
            continue
        prev = None
        for j, p in enumerate(line):
            at = p.get("at") if isinstance(p, dict) else None
            if not (isinstance(at, list) and len(at) == 2):
                err(w, f"точка {j}: нужно поле at = [долгота, широта]")
                continue
            check_point(f"{w} точка {j}", at[0], at[1], lon_max=360)
            if "year" not in p:
                if grows and j in (0, len(line) - 1):
                    err(w, f"точка {j}: у первой и последней точки нужен year")
                continue
            y = p["year"]
            if not check_year(f"{w} точка {j}", y) or not grows:
                continue
            if prev is not None and y < prev:
                err(w, f"точка {j}: годы убывают ({prev} → {y})")
            prev = y
            if is_int(r.get("start")) and is_int(r.get("end")) and not r["start"] <= y <= r["end"]:
                err(w, f"точка {j}: год {y} вне {r['start']}..{r['end']}")


def check_polity(p, where, partial=False):
    check_sources(p, where)
    check_gaps(p, where)
    if not partial:
        for k in ["id", "name", "kind", "region", "start", "end", "text", "shapes"]:
            if k not in p:
                err(where, f"нет поля {k}")
    if "kind" in p and p["kind"] not in ("state", "culture"):
        err(where, "kind должен быть state или culture")
    if "region" in p and p["region"] not in REGIONS:
        err(where, f"неизвестный регион {p['region']}")
    for k in ("start", "end"):
        if k in p:
            check_year(where, p[k], k)
    if "start" in p and "end" in p and isinstance(p["start"], int) and isinstance(p["end"], int):
        if p["end"] < p["start"]:
            err(where, "end раньше start")
    for i, n in enumerate(p.get("names", [])):
        if not isinstance(n, dict) or not isinstance(n.get("from"), int) or not isinstance(n.get("name"), str):
            err(where, f"names[{i}]: нужны поля from (год) и name (строка)")
    if "shapes" in p:
        shapes = p["shapes"]
        if not isinstance(shapes, list) or not shapes:
            err(where, "shapes пуст")
            return
        prev = None
        for i, s in enumerate(shapes):
            w = f"{where} shapes[{i}]"
            if "from" not in s or "poly" not in s:
                err(w, "нужны поля from и poly")
                continue
            if prev is not None and s["from"] <= prev:
                err(w, "этапы должны идти по возрастанию from")
            prev = s["from"]
            if len(s["poly"]) < 4:
                err(w, "в контуре меньше 4 вершин")
            for pt in s["poly"]:
                if not (isinstance(pt, list) and len(pt) == 2):
                    err(w, f"вершина должна быть [lon, lat]: {pt}")
                else:
                    check_point(w, pt[0], pt[1], lon_max=260)
        if "start" in p and shapes and shapes[0].get("from") != p["start"]:
            warnings.append(f"{where}: первый этап начинается не в start")


def load(path):
    try:
        return json.loads(pathlib.Path(path).read_text(encoding="utf-8"))
    except Exception as ex:  # noqa: BLE001
        err(str(path), f"не читается как JSON: {ex}")
        return None


def kind_of(o):
    if "path" in o or "paths" in o:
        return "routes"
    if "parent" in o or "seeds" in o:
        return "regions"
    if "shapes" in o or "kind" in o:
        return "polities"
    if "year" not in o and ("start" in o or "rank" in o):
        return "places"
    return "events"


def is_polity(o):
    return "shapes" in o or "kind" in o


def records(kind):
    out = {}
    for rel in pack["files"].get(kind, []):
        p = PACK / rel
        if p.exists():
            out.update({o.get("id"): o for o in load(p) or [] if isinstance(o, dict)})
    return out


def check_branch(b, w, ids, polities, places):
    """Ветка: ссылки remove/patch и новые записи add. Правка проверяется на записи, какой она станет."""
    for k in ("id", "title", "divergence"):
        if k not in b:
            err(w, f"нет поля {k}")
    index = load(PACK / pack["battles"]) if pack.get("battles") else []
    battles = {x.get("id") for x in index or []}
    regions = records("regions")
    patches, add = b.get("patch", {}), b.get("add", {})
    for rid in b.get("remove", []):
        if rid not in ids and rid not in battles:
            warnings.append(f"{w}: remove ссылается на несуществующий id {rid}")
    all_polities = {i: {**p, **patches.get(i, {})} for i, p in polities.items()}
    all_polities.update({p.get("id"): p for p in add.get("polities", [])})
    all_places = dict(places)
    all_places.update({p.get("id"): p for p in add.get("places", [])})
    routes = records("routes")
    for pid, patch in patches.items():
        where = f"{w} patch {pid}"
        if pid in battles:
            err(where, "схемы сражений не правятся, их можно только убрать")
            continue
        if pid not in ids:
            warnings.append(f"{w}: patch ссылается на несуществующий id {pid}")
        if pid in routes:
            check_route({**routes[pid], **patch}, where)
        elif pid in places:
            check_place({**places[pid], **patch}, where)
        elif pid in regions:
            check_region({**regions[pid], **patch}, where, all_polities, all_places)
        else:
            (check_polity if is_polity(patch) else check_event)(patch, where, partial=True)
    for e in add.get("events", []):
        check_event(e, f"{w} add {e.get('id', '?')}")
    for p in add.get("polities", []):
        check_polity(p, f"{w} add {p.get('id', '?')}")
    for p in add.get("places", []):
        check_place(p, f"{w} add {p.get('id', '?')}", prefix="alt-")
    for r in add.get("regions", []):
        check_region(r, f"{w} add {r.get('id', '?')}", all_polities, all_places, prefix="alt-")
    for r in add.get("routes", []):
        check_route(r, f"{w} add {r.get('id', '?')}", prefix="alt-")


def check_file(path, ids, stats, refs):
    data = load(path)
    if data is None:
        return
    if not isinstance(data, list):
        err(str(path), "ожидается массив объектов")
        return
    name = pathlib.Path(path).name
    for i, o in enumerate(data):
        where = f"{name}[{i}] {o.get('id', '?')}"
        if o.get("id") in ids:
            err(where, "повтор id")
        ids.add(o.get("id"))
        stats["sourced"] += "sources" in o
        kind = kind_of(o)
        if kind == "routes":
            check_route(o, where)
            stats["routes"] += 1
        elif kind == "regions":
            check_region(o, where, *refs)
            stats["regions"] += 1
        elif kind == "places":
            check_place(o, where)
            stats["places"] += 1
        elif kind == "polities":
            check_polity(o, where)
            stats["polities"] += 1
        else:
            check_event(o, where)
            stats["events"] += 1
            stats["by_region"][o.get("region")] = stats["by_region"].get(o.get("region"), 0) + 1


# значения должны совпадать с engine/config.js; читаются из него, запасные — на случай смены записи
def config_list(name, default):
    text = (ROOT / "engine" / "config.js").read_text(encoding="utf-8")
    m = re.search(name + r":\s*\[([^\]]*)\]", text)
    return [int(x) for x in m.group(1).split(",") if x.strip()] if m else default


WINDOWS = config_list("windows", [5, 10, 25, 50, 100])
SPEEDS = config_list("speeds", [2, 5, 20, 50, 100])


def check_lessons():
    """Уроки из data/lessons/index.json: поля по data/SCHEMA.md и ссылки на записи базы. Возвращает их число."""
    ldir = ROOT / "data" / "lessons"
    if not (ldir / "index.json").exists():
        return 0
    base = {}  # id → (вид, запись)
    for kind in ("events", "polities", "places", "regions", "routes"):
        for i, o in records(kind).items():
            base[i] = (kind, o)
    battles = {b.get("id"): b for b in (load(PACK / pack["battles"]) or [])} if pack.get("battles") else {}
    branches = {}
    bdir = ROOT / "data" / "branches"
    for rel in (load(bdir / "index.json") if (bdir / "index.json").exists() else []) or []:
        b = load(bdir / rel)
        if b:
            branches[b.get("id")] = b
    seen = set()
    files = load(ldir / "index.json")
    if not isinstance(files, list):
        err("data/lessons/index.json", "ожидается массив имён файлов")
        return 0
    for rel in files:
        lesson = load(ldir / rel)
        if lesson is None:
            continue
        where = f"урок {rel}"
        if not isinstance(lesson, dict):
            err(where, "ожидается объект")
            continue
        lid = lesson.get("id")
        if not isinstance(lid, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9-]*", lid):
            err(where, "id: латиница, цифры, дефис")
        elif lid in seen:
            err(where, f"повтор id урока {lid}")
        seen.add(lid)
        if not str(lesson.get("title") or "").strip():
            err(where, "нет поля title")
        for k in ("title", "subtitle", "grade", "author", "intro"):
            if k in lesson and not isinstance(lesson[k], str):
                err(where, f"{k} должно быть строкой")
        if "minutes" in lesson and not (isinstance(lesson["minutes"], (int, float)) and lesson["minutes"] > 0):
            err(where, "minutes — положительное число")
        for k in lesson:
            if k not in ("id", "title", "subtitle", "grade", "minutes", "author", "intro", "steps"):
                warnings.append(f"{where}: неизвестное поле {k}")
        steps = lesson.get("steps")
        if not isinstance(steps, list) or not steps:
            err(where, "steps: нужен хотя бы один шаг")
            continue
        check_steps(where, steps, base, battles, branches)
    return len(files)


def check_steps(lesson_where, steps, base, battles, branches):
    year, window, branch = None, 25, None
    known = ("title", "text", "year", "window", "view", "focus", "select", "branch", "mode",
             "play", "battle", "table", "cats", "question", "answer")
    for n, s in enumerate(steps, 1):
        where = f"{lesson_where} шаг {n}"
        if not isinstance(s, dict):
            err(where, "шаг должен быть объектом")
            continue
        for k in s:
            if k not in known:
                warnings.append(f"{where}: неизвестное поле {k}")
        if not str(s.get("title") or "").strip():
            err(where, "нет поля title")
        for k in ("title", "text", "question", "answer"):
            if k in s and not isinstance(s[k], str):
                err(where, f"{k} должно быть строкой")
        if n == 1 and ("year" not in s or ("view" not in s and not s.get("focus"))):
            err(where, "у первого шага должны быть year и view (или focus)")
        if "year" in s:
            check_year(where, s["year"])
            if is_int(s["year"]) and not YMIN <= s["year"] <= YMAX:
                err(where, f"year={s['year']} вне шкалы {YMIN}…{YMAX}")
            if is_int(s["year"]):
                year = s["year"]
        if "window" in s:
            if s["window"] not in WINDOWS:
                err(where, f"window: одно из {WINDOWS}")
            else:
                window = s["window"]
        v = s.get("view")
        if "view" in s and v != "world":
            if not (isinstance(v, list) and len(v) == 4 and all(isinstance(x, (int, float)) for x in v)):
                err(where, "view: 4 числа [запад, юг, восток, север] или \"world\"")
            elif not (v[0] < v[2] and v[1] < v[3] and -180 <= v[0] and v[2] <= 360 and -90 <= v[1] and v[3] <= 90):
                err(where, f"view: нужно запад < восток, юг < север в пределах карты: {v}")
        if "branch" in s:
            branch = s["branch"]
            if branch is not None and branch not in branches:
                err(where, f"нет ветки {branch}")
                branch = None
        if "mode" in s and s["mode"] not in ("real", "alt", "diff"):
            err(where, "mode: real, alt или diff")
        # записи мира этого шага: база плюс добавленное веткой
        world = dict(base)
        added_battles = set()
        if branch:
            b = branches[branch]
            for kind, items in b.get("add", {}).items():
                for o in items:
                    world[o.get("id")] = (kind, o)
            for i, p in b.get("patch", {}).items():
                if i in world:
                    world[i] = (world[i][0], {**world[i][1], **p})
            added_battles = set(b.get("remove", []))
        f = s.get("focus")
        if f is not None:
            kinds = {"polity": "polities", "region": "regions", "place": "places"}
            if not isinstance(f, dict) or f.get("kind") not in kinds:
                err(where, "focus: {kind: polity | region | place, id}")
            elif world.get(f.get("id"), (None,))[0] != kinds[f["kind"]]:
                err(where, f"focus: нет записи {f.get('id')} вида {f['kind']}")
        sel = s.get("select")
        if sel is not None:
            kind, o = world.get(sel, (None, None))
            if kind not in ("events", "polities", "routes"):
                err(where, f"select: нет события, державы или пути {sel}")
            elif is_int(year):
                if kind == "events":
                    if o.get("year", 0) - window > year or year > o.get("end", o.get("year", 0)) + window:
                        warnings.append(f"{where}: событие {sel} не попадает в окно {year} ±{window}")
                elif not (o.get("start", year) <= year <= o.get("end", year)):
                    warnings.append(f"{where}: {sel} не существует в {year} году")
        if "play" in s:
            p = s["play"]
            if not isinstance(p, dict) or not is_int(p.get("to")) or p.get("to") == 0:
                err(where, "play: {to: год, speed}")
            else:
                check_year(where, p["to"], "play.to")
                if "speed" in p and p["speed"] not in SPEEDS:
                    err(where, f"play.speed: одно из {SPEEDS}")
                if is_int(year) and p["to"] <= year:
                    err(where, "play.to должен быть позже year")
        if "battle" in s and s["battle"] not in battles:
            err(where, f"нет схемы сражения {s['battle']}")
        if "table" in s and s["table"] not in (500, 100, 50, 25, 10):
            err(where, "table: 500, 100, 50, 25 или 10")
        if "cats" in s and not (isinstance(s["cats"], list) and all(c in CATS for c in s["cats"])):
            err(where, "cats: список id тем")


def main():
    ids, stats = set(), {"events": 0, "polities": 0, "places": 0, "regions": 0, "routes": 0, "sourced": 0, "by_region": {}}
    refs = (records("polities"), records("places"))
    args = sys.argv[1:]
    if args:
        for a in args:
            check_file(a, ids, stats, refs)
    else:
        files = dict(pack["files"])
        if "routes" not in files:
            misplaced = next((r["routes"] for r in pack["regions"] if "routes" in r), None)
            if misplaced:
                warnings.append("pack.json: список routes записан внутри региона, а не в files")
                files["routes"] = misplaced
                pack["files"]["routes"] = misplaced
        for kind in ("events", "polities", "places", "regions", "routes"):
            for rel in files.get(kind, []):
                p = PACK / rel
                if p.exists():
                    check_file(p, ids, stats, refs)
                else:
                    warnings.append(f"нет файла {rel}")
        # ссылки между событиями
        for rel in pack["files"]["events"]:
            p = PACK / rel
            if p.exists():
                for o in load(p) or []:
                    for l in o.get("links", []):
                        if l not in ids:
                            warnings.append(f"{o.get('id')}: ссылка на несуществующий id {l}")
        for rel in pack["files"].get("routes", []):
            p = PACK / rel
            if p.exists():
                for o in load(p) or []:
                    for l in o.get("links", []):
                        if l not in ids:
                            err(f"{pathlib.Path(rel).name} {o.get('id')}", f"links: нет записи {l}")
        # таблица связей «название в срезе границ → держава»
        mfile = PACK / pack.get("borders", {}).get("match", "borders/match.json")
        if pack.get("borders") and mfile.exists():
            for name, plist in (load(mfile) or {}).items():
                for pid in plist:
                    if pid not in ids:
                        warnings.append(f"borders/match.json: «{name}» ссылается на несуществующую державу {pid}")
        bdir = ROOT / "data" / "branches"
        index = bdir / "index.json"
        if index.exists():
            for rel in load(index) or []:
                b = load(bdir / rel)
                if not b:
                    continue
                check_branch(b, f"ветка {rel}", ids, *refs)
    lessons = 0 if args else check_lessons()
    for w in warnings:
        print("предупреждение:", w)
    for e in errors:
        print("ОШИБКА:", e)
    print(f"событий: {stats['events']}, держав: {stats['polities']}, городов: {stats['places']}, областей: {stats['regions']}, путей: {stats['routes']}, по регионам: {stats['by_region']}")
    print(f"записей с источниками: {stats['sourced']} из {stats['events'] + stats['polities'] + stats['places'] + stats['regions'] + stats['routes']}")
    print(f"уроков: {lessons}")
    print("ошибок:", len(errors), "предупреждений:", len(warnings))
    sys.exit(1 if errors else 0)


main()
