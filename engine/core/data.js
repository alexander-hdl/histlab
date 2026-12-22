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
  const [events, polities] = await Promise.all([
    grab(pack.files.events, validEvent),
    grab(pack.files.polities, validPolity),
  ]);
  return { pack, events, polities, problems };
}

// Расстояние в годах от года y до события (0, если событие в этот год идёт).
export function dist(e, y) {
  const end = e.end ?? e.year;
  return y < e.year ? e.year - y : y > end ? y - end : 0;
}

export const activeAt = (p, y) => p.start <= y && y <= p.end;

// Название державы в году y: необязательный список names = [{from, name}] задаёт переименования.
export function nameAt(p, y) {
  let n = p.name;
  if (Array.isArray(p.names)) for (const x of p.names) if (x.from <= y) n = x.name;
  return n;
}

// Действующий этап границ державы в году y.
export function shapeAt(p, y) {
  let s = p.shapes[0];
  for (const x of p.shapes) if (x.from <= y) s = x;
  return s;
}
