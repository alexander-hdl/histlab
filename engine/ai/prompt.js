// Запрос к языковой модели и разбор её ответа. Не зависит от поставщика.
import { fmtYear } from '../core/time.js';
import { cleanFields } from '../core/clean.js';
import { activeAt, nameAt } from '../core/data.js';

const SYSTEM = `Ты — историк-консультант лаборатории альтернативной истории. Тебе дают точку развилки и список реальных событий после неё. Твоя задача — предложить правдоподобную цепочку последствий: что из реальной истории не произошло бы, что изменилось бы, какие новые события появились бы.

Правила:
- Рассуждай причинно: каждое изменение должно вытекать из развилки или из предыдущих изменений. Чем дальше от развилки, тем осторожнее.
- Смотри на весь мир, а не на один регион: торговля, эпидемии, миграции, технологии, религии связывают континенты.
- Не меняй ничего, что было до года развилки.
- Пиши по-русски, спокойно и по делу, без оценок. Текст события — 2–3 предложения: что произошло и почему это важно.
- Годы — целые числа, до н.э. — отрицательные. Координаты — десятичные градусы, восточная долгота и северная широта положительны.
- Ответ — только один JSON-объект, без пояснений до и после.`;

const line = (...parts) => parts.join(' | ');

export function buildPrompt({ pack, branch, world, horizon, count, notes }) {
  const y0 = branch.divergence.year;
  const y1 = y0 + horizon;
  const real = world.events.filter((e) => e._status !== 'added' && e.year >= y0 && e.year <= y1).sort((a, b) => a.year - b.year);
  const pols = world.polities.filter((p) => p._status !== 'added' && p.end >= y0 && p.start <= y1).sort((a, b) => a.start - b.start);
  // только крупные города, стоящие в год развилки: весь список для запроса велик
  const cities = (world.places || []).filter((p) => p._status !== 'added' && p.rank <= 2 && activeAt(p._orig || p, y0))
    .sort((a, b) => a.rank - b.rank).slice(0, 80);
  const done = [
    ...world.events.filter((e) => e._status === 'removed').map((e) => `не произошло: ${e.id} (${e.title})`),
    ...world.events.filter((e) => e._status === 'changed').map((e) => `изменено: ${e.id} → ${e.year}, ${e.title}`),
    ...world.events.filter((e) => e._status === 'added').map((e) => `добавлено: ${e.year}, ${e.title}`),
    ...(world.places || []).filter((p) => p._status !== 'same').map((p) => `город ${p._status === 'removed' ? 'не возник или отменён' : p._status === 'added' ? 'появился' : 'изменён'}: ${p.name}`),
    ...world.polities.filter((p) => p._status !== 'same').map((p) => `держава ${p._status === 'removed' ? 'не возникла' : p._status === 'added' ? 'появилась' : 'изменена'}: ${p.name} (${p.start}…${p.end})`),
  ];
  const user = `# Развилка
Год: ${y0} (${fmtYear(y0)})
Что пошло иначе: ${branch.divergence.title || branch.title}
${branch.divergence.text ? 'Подробности: ' + branch.divergence.text : ''}

# Что автор уже изменил в этой ветке
${done.length ? done.join('\n') : 'пока ничего'}

# Реальные события с ${y0} по ${y1} год (id | год | регион | тема | заголовок)
${real.map((e) => line(e.id, e.year, e.region, e.cat, e.title)).join('\n') || 'в базе нет'}

# Державы и культуры этого периода (id | название | годы | регион)
${pols.map((p) => line(p.id, p.name, `${p.start}…${p.end}`, p.region)).join('\n') || 'в базе нет'}

# Крупные города, стоящие в ${y0} году (id | название | регион)
${cities.map((p) => line(p.id, nameAt(p, y0), p.region)).join('\n') || 'в базе нет'}

# Справочники
Регионы: ${pack.regions.map((r) => `${r.id} — ${r.title}`).join('; ')}
Темы: ${pack.categories.map((c) => `${c.id} — ${c.title}`).join('; ')}
Значимость weight: 3 — веха мирового масштаба, 2 — важное для региона, 1 — деталь эпохи.

# Задание
Предложи последствия развилки на ${horizon} лет вперёд: около ${count} новых событий, а также реальные события, державы и города, которые следует отменить или изменить.${notes ? '\nПожелания автора: ' + notes : ''}

# Формат ответа — строго JSON
{
  "summary": "общая логика ветки, 3–5 предложений",
  "remove": [{ "id": "id реального события, державы или города", "why": "почему этого не случилось" }],
  "patch": [{ "id": "id реального события, державы или города", "changes": { "year": 1500, "title": "…", "text": "…" }, "why": "…" }],
  "add_events": [{ "year": 1500, "end": 1510, "title": "до 60 знаков", "text": "2–3 предложения", "place": "место словами", "lon": 0.0, "lat": 0.0, "region": "id региона", "cat": "id темы", "weight": 2, "why": "связь с развилкой" }],
  "add_polities": [{ "name": "…", "kind": "state", "region": "id региона", "start": 1500, "end": 1700, "text": "1–2 предложения", "poly": [[lon, lat], "… 6–12 вершин по обходу контура"], "why": "…" }],
  "add_places": [{ "name": "…", "start": 1500, "lon": 0.0, "lat": 0.0, "region": "id региона", "rank": 2, "text": "1–2 предложения", "why": "…" }]
}
В patch для события можно менять year, end, title, text, place, lon, lat, weight; для державы — name, start, end, text; для города — name, start, end, text, rank (end — год гибели, start — основания). Поле end в add_events указывай только для длящихся событий. Если какой-то раздел пуст, верни пустой массив.`;
  return { system: SYSTEM, user };
}

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const str = (v, max = 600) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Ответ модели → проверенные предложения. Всё, что не проходит проверку, отбрасывается с пометкой.
export function parseProposal(text, { pack, find, divergenceYear }) {
  let raw = String(text || '').trim().replace(/^```(?:json)?/i, '').replace(/```$/, '');
  const a = raw.indexOf('{');
  const b = raw.lastIndexOf('}');
  if (a < 0 || b <= a) throw new Error('В ответе не найден JSON-объект.');
  let data;
  try {
    data = JSON.parse(raw.slice(a, b + 1));
  } catch (e) {
    throw new Error('Ответ не разбирается как JSON: ' + e.message);
  }
  const regions = new Set(pack.regions.map((r) => r.id));
  const cats = new Set(pack.categories.map((c) => c.id));
  const skipped = [];
  const items = [];
  const arr = (v) => (Array.isArray(v) ? v : []);

  for (const r of arr(data.remove)) {
    const it = r && find(r.id);
    if (!it || it._status === 'added' || it._kind === 'region') { skipped.push(`отмена: неизвестный id ${r && r.id}`); continue; }
    if ((it.year ?? it.start) < divergenceYear) { skipped.push(`отмена «${it.title || it.name}»: началось раньше развилки`); continue; }
    items.push({ type: 'remove', id: it.id, label: it.title || it.name, year: it.year ?? it.start, why: str(r.why) });
  }
  for (const p of arr(data.patch)) {
    const it = p && find(p.id);
    if (!it || it._kind === 'region' || !p.changes || typeof p.changes !== 'object') { skipped.push(`изменение: неизвестный id ${p && p.id}`); continue; }
    const allowed = it._kind === 'polity' ? ['name', 'start', 'end', 'text']
      : it._kind === 'place' ? ['name', 'start', 'end', 'text', 'rank'] : ['year', 'end', 'title', 'text', 'place', 'lon', 'lat', 'weight'];
    const raw = {};
    for (const k of allowed) {
      if (!(k in p.changes)) continue;
      const isText = ['name', 'title', 'text', 'place'].includes(k);
      const v = isText ? str(p.changes[k]) : num(p.changes[k]);
      if (v !== null && v !== '') raw[k] = v;
    }
    const ch = cleanFields(raw);
    // прошлое до развилки не меняется: у того, что уже шло, можно изменить только дальнейшую судьбу
    const from = it._kind === 'event' ? 'year' : 'start';
    const label = it.title || it.name;
    if ((it.end ?? it[from]) < divergenceYear) { skipped.push(`изменение «${label}»: закончилось раньше развилки`); continue; }
    if (it[from] < divergenceYear) delete ch[from];
    if (ch[from] < divergenceYear || ch.end < divergenceYear) { skipped.push(`изменение «${label}»: новая дата раньше развилки`); continue; }
    // перенос начала без нового конца сохраняет длительность
    if (ch[from] !== undefined && ch.end === undefined && it.end != null && !it.open) ch.end = cleanFields({ end: it.end + ch[from] - it[from] }).end;
    if (ch.end !== undefined && ch.end < (ch[from] ?? it[from])) { skipped.push(`изменение «${label}»: конец раньше начала`); continue; }
    if (!Object.keys(ch).length) { skipped.push(`изменение ${it.id}: нет допустимых полей`); continue; }
    // у города с переименованиями название берётся из names: новое действует с развилки
    if (it._kind === 'place' && it.names && ch.name) {
      const since = Math.max(divergenceYear, ch.start ?? it.start);
      ch.names = [...it.names.filter((n) => n.from < since), { from: since, name: ch.name }];
    }
    items.push({ type: 'patch', id: it.id, label: ch.title || ch.name || it.title || it.name, year: ch.year ?? ch.start ?? it.year ?? it.start, changes: ch, why: str(p.why), orig: it });
  }
  for (const e of arr(data.add_events)) {
    const year = num(e && e.year);
    const lon = num(e && e.lon);
    const lat = num(e && e.lat);
    const title = str(e && e.title, 90);
    if (year === null || lon === null || lat === null || !title || Math.abs(lat) > 90 || Math.abs(lon) > 180) { skipped.push(`событие «${title || '?'}»: нет года, названия или координат`); continue; }
    if (year < divergenceYear) { skipped.push(`событие «${title}»: раньше развилки`); continue; }
    const ev = {
      year: Math.round(year) || 1, title, text: str(e.text), place: str(e.place, 120), lon, lat,
      region: regions.has(e.region) ? e.region : pack.regions[0].id,
      cat: cats.has(e.cat) ? e.cat : pack.categories[0].id,
      weight: [1, 2, 3].includes(e.weight) ? e.weight : 2,
    };
    const end = num(e.end);
    if (end !== null && end > ev.year) ev.end = Math.round(end);
    items.push({ type: 'event', label: title, year: ev.year, event: ev, why: str(e.why) });
  }
  for (const p of arr(data.add_polities)) {
    const start = num(p && p.start);
    const end = num(p && p.end);
    const name = str(p && p.name, 90);
    const poly = arr(p && p.poly).filter((pt) => Array.isArray(pt) && num(pt[0]) !== null && num(pt[1]) !== null && Math.abs(pt[0]) <= 360 && Math.abs(pt[1]) <= 90).map((pt) => [num(pt[0]), num(pt[1])]);
    if (start === null || end === null || !name || poly.length < 4) { skipped.push(`держава «${name || '?'}»: нет годов, названия или контура`); continue; }
    if (start < divergenceYear) { skipped.push(`держава «${name}»: раньше развилки`); continue; }
    items.push({
      type: 'polity', label: name, year: Math.round(start), why: str(p.why),
      polity: {
        name, kind: p.kind === 'culture' ? 'culture' : 'state', region: regions.has(p.region) ? p.region : pack.regions[0].id,
        start: Math.round(start) || 1, end: Math.max(Math.round(end), Math.round(start)), text: str(p.text),
        shapes: [{ from: Math.round(start) || 1, poly }],
      },
    });
  }
  for (const p of arr(data.add_places)) {
    const start = num(p && p.start);
    const lon = num(p && p.lon);
    const lat = num(p && p.lat);
    const name = str(p && p.name, 90);
    if (start === null || lon === null || lat === null || !name || Math.abs(lat) > 90 || Math.abs(lon) > 180) { skipped.push(`город «${name || '?'}»: нет года, названия или координат`); continue; }
    if (start < divergenceYear) { skipped.push(`город «${name}»: раньше развилки`); continue; }
    const place = cleanFields({
      name, lon, lat, start, text: str(p.text), rank: [1, 2, 3].includes(p.rank) ? p.rank : 3,
      region: regions.has(p.region) ? p.region : pack.regions[0].id,
    });
    const end = num(p.end);
    if (end !== null && end > place.start) place.end = Math.round(end);
    items.push({ type: 'place', label: name, year: place.start, place, why: str(p.why) });
  }
  items.sort((x, y) => x.year - y.year);
  return { summary: str(data.summary, 2000), items, skipped };
}
