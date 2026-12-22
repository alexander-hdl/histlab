"""Проверка данных исторической лаборатории.

    python tools/validate.py            — проверить весь пакет data/real и ветки
    python tools/validate.py файл.json  — проверить отдельные файлы событий, держав, городов, областей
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


def check_place(p, where):
    check_fields(p, where, ["id", "name", "lon", "lat", "region", "start", "rank", "text"], ["id", "name", "text"])
    if not str(p.get("id", "")).startswith("pl-"):
        err(where, "id города начинается с pl-")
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


def check_region(r, where, polities, places):
    check_fields(r, where, ["id", "parent", "name", "kind", "start", "end", "seeds", "text"], ["id", "parent", "name", "kind", "text"])
    if not str(r.get("id", "")).startswith("rg-"):
        err(where, "id области начинается с rg-")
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
        if kind == "regions":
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


def main():
    ids, stats = set(), {"events": 0, "polities": 0, "places": 0, "regions": 0, "sourced": 0, "by_region": {}}
    refs = (records("polities"), records("places"))
    args = sys.argv[1:]
    if args:
        for a in args:
            check_file(a, ids, stats, refs)
    else:
        for kind in ("events", "polities", "places", "regions"):
            for rel in pack["files"].get(kind, []):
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
                w = f"ветка {rel}"
                for k in ("id", "title", "divergence"):
                    if k not in b:
                        err(w, f"нет поля {k}")
                for rid in b.get("remove", []):
                    if rid not in ids:
                        warnings.append(f"{w}: remove ссылается на несуществующий id {rid}")
                for pid, patch in b.get("patch", {}).items():
                    if pid not in ids:
                        warnings.append(f"{w}: patch ссылается на несуществующий id {pid}")
                    (check_polity if is_polity(patch) else check_event)(patch, f"{w} patch {pid}", partial=True)
                for e in b.get("add", {}).get("events", []):
                    check_event(e, f"{w} add {e.get('id', '?')}")
                for p in b.get("add", {}).get("polities", []):
                    check_polity(p, f"{w} add {p.get('id', '?')}")
    for w in warnings:
        print("предупреждение:", w)
    for e in errors:
        print("ОШИБКА:", e)
    print(f"событий: {stats['events']}, держав: {stats['polities']}, городов: {stats['places']}, областей: {stats['regions']}, по регионам: {stats['by_region']}")
    print(f"записей с источниками: {stats['sourced']} из {stats['events'] + stats['polities'] + stats['places'] + stats['regions']}")
    print("ошибок:", len(errors), "предупреждений:", len(warnings))
    sys.exit(1 if errors else 0)


main()
