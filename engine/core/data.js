// Загрузка пакета данных и запросы «что происходит в году Y».

export async function loadJSON(url, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      const r = await fetch(url, { cache: 'no-cache' });
      if (!r.ok) throw Object.assign(new Error(`${url}: ${r.status}`), { final: true });
      return await r.json();
    } catch (e) {
      // обрыв соединения — пробуем ещё раз; ответ сервера с ошибкой или битый JSON повторять бессмысленно
      if (e.final || e instanceof SyntaxError || i >= tries) throw e;
      await new Promise((ok) => setTimeout(ok, 250 * i));
    }
  }
}

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

export function validEvent(e) {
  return e && typeof e.id === 'string' && isNum(e.year) && isNum(e.lon) && isNum(e.lat) && typeof e.title === 'string';
}

export function validPolity(p) {
  return p && typeof p.id === 'string' && isNum(p.start) && isNum(p.end) && typeof p.name === 'string'
    && Array.isArray(p.shapes) && p.shapes.length > 0
    && p.shapes.every((s) => isNum(s.from) && Array.isArray(s.poly) && s.poly.length >= 3);
}

const isPoint = (s) => Array.isArray(s) && isNum(s[0]) && isNum(s[1]);

export function validPlace(p) {
  return p && typeof p.id === 'string' && typeof p.name === 'string' && isNum(p.lon) && isNum(p.lat) && isNum(p.start);
}

export function validRegion(r) {
  return r && typeof r.id === 'string' && typeof r.parent === 'string' && typeof r.name === 'string'
    && isNum(r.start) && isNum(r.end) && Array.isArray(r.seeds) && r.seeds.length > 0 && r.seeds.every(isPoint)
    && (r.stages === undefined || (Array.isArray(r.stages)
      && r.stages.every((s) => isNum(s.from) && Array.isArray(s.seeds) && s.seeds.length > 0 && s.seeds.every(isPoint))));
}

// Пакет = pack.json + файлы событий и держав рядом с ним. Отсутствующий или битый файл не роняет сайт.
export async function loadPack(url) {
  const pack = await loadJSON(url);
  const base = url.replace(/[^/]+$/, '');
  const problems = [];
  const grab = async (list, ok) => {
    const parts = await Promise.all(list.map((f) => loadJSON(base + f).catch((e) => {
      problems.push(`${f}: ${e.message}`);
      return [];
    })));
    const all = parts.flat();
    const good = all.filter(ok);
    if (good.length !== all.length) problems.push(`пропущено записей с ошибками: ${all.length - good.length}`);
    return good;
  };
  // списки городов, областей и сражений необязательны
  const [events, polities, places, allRegions, index] = await Promise.all([
    grab(pack.files.events, validEvent),
    grab(pack.files.polities, validPolity),
    grab(pack.files.places || [], validPlace),
    grab(pack.files.regions || [], validRegion),
    pack.battles ? loadJSON(base + pack.battles).catch(() => []) : [],
  ]);
  // город без end существует до конца шкалы; open — чтобы не выдавать это за год гибели
  for (const p of places) if (!isNum(p.end)) { p.end = pack.timeline.max; p.open = true; }
  const parents = new Set(polities.map((p) => p.id));
  const regions = allRegions.filter((r) => parents.has(r.parent));
  if (regions.length !== allRegions.length) problems.push(`областей без державы: ${allRegions.length - regions.length}`);
  const battles = (Array.isArray(index) ? index : []).filter((b) => b && typeof b.id === 'string' && isNum(b.lon) && isNum(b.lat));
  return { pack, events, polities, places, regions, battles, problems };
}

// Расстояние в годах от года y до события (0, если событие в этот год идёт).
export function dist(e, y) {
  const end = e.end ?? e.year;
  return y < e.year ? e.year - y : y > end ? y - end : 0;
}

// gaps — перерывы [с, по]: в эти годы державы, области или города не было.
export const activeAt = (p, y) => p.start <= y && y <= p.end
  && !(Array.isArray(p.gaps) && p.gaps.some((g) => y >= g[0] && y <= g[1]));

// Название державы в году y: необязательный список names = [{from, name}] задаёт переименования.
export function nameAt(p, y) {
  let n = p.name;
  if (Array.isArray(p.names)) for (const x of p.names) if (x.from <= y) n = x.name;
  return n;
}

// Действующие точки области в году y: этапы stages, а до первого из них — сами seeds.
export function stageAt(r, y) {
  let s = { from: r.start, seeds: r.seeds };
  for (const x of r.stages || []) if (x.from <= y) s = x;
  return s;
}

// Действующий этап границ державы в году y.
export function shapeAt(p, y) {
  let s = p.shapes[0];
  for (const x of p.shapes) if (x.from <= y) s = x;
  return s;
}
