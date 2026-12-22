// Проверка записей, пришедших извне: из файла ветки, из хранилища браузера, от языковой модели.
// Поля с неверным типом или вне диапазона отбрасываются: дальше движок полагается на то, что число — это число.
import { validEvent, validPolity } from './data.js';

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const list = (v) => (Array.isArray(v) ? v : []);

// Ссылка, которую можно безопасно показать на странице: только обычный веб-адрес.
export const isUrl = (v) => typeof v === 'string' && /^https?:\/\/[^\s]+$/i.test(v);

// Каждое правило возвращает проверенное значение или undefined, если оно не годится.
const text = (v) => (typeof v === 'string' ? v : undefined);
const year = (v) => (isNum(v) ? Math.round(v) || 1 : undefined);
const within = (min, max) => (v) => (isNum(v) && v >= min && v <= max ? v : undefined);
const oneOf = (...allowed) => (v) => (allowed.includes(v) ? v : undefined);

function poly(v) {
  // долгота бывает больше 180: так записываются ареалы, пересекающие 180-й меридиан
  const ok = Array.isArray(v) && v.length >= 3
    && v.every((p) => Array.isArray(p) && isNum(p[0]) && Math.abs(p[0]) <= 360 && isNum(p[1]) && Math.abs(p[1]) <= 90);
  return ok ? v.map((p) => [p[0], p[1]]) : undefined;
}

function shapes(v) {
  const out = list(v).map((s) => (isObj(s) ? { from: year(s.from), poly: poly(s.poly) } : {}))
    .filter((s) => s.from !== undefined && s.poly).sort((a, b) => a.from - b.from);
  return out.length ? out : undefined;
}

function names(v) {
  const out = list(v).filter((n) => isObj(n) && isNum(n.from) && typeof n.name === 'string').map((n) => ({ from: n.from, name: n.name }));
  return out.length ? out : undefined;
}

// Перерывы в существовании: пары [с, по].
function gaps(v) {
  const out = list(v).filter((g) => Array.isArray(g) && isNum(g[0]) && isNum(g[1]) && g[0] <= g[1]).map((g) => [g[0], g[1]]);
  return out.length ? out : undefined;
}

const RULES = {
  id: text, title: text, name: text, text, place: text, region: text, cat: text, why: text,
  year, end: year, start: year,
  lon: within(-180, 180), lat: within(-90, 90),
  weight: oneOf(1, 2, 3), kind: oneOf('state', 'culture'),
  approx: (v) => (typeof v === 'boolean' ? v : undefined),
  links: (v) => list(v).filter((x) => typeof x === 'string'),
  sources: (v) => list(v).filter(isUrl),
  shapes, names, gaps,
};

// Оставить в записи только известные поля с допустимыми значениями.
export function cleanFields(o) {
  const out = {};
  if (!isObj(o)) return out;
  for (const [k, rule] of Object.entries(RULES)) {
    if (!Object.hasOwn(o, k)) continue;
    const v = rule(o[k]);
    if (v !== undefined) out[k] = v;
  }
  return out;
}

// Ветка из внешнего источника → { branch, dropped }; dropped — сколько записей не прошло проверку.
// Если это вообще не ветка, branch = null.
export function cleanBranch(b) {
  if (!isObj(b)) return { branch: null, dropped: 0 };
  let dropped = 0;
  const keep = (items, defaults, valid) => list(items).map((x) => ({ ...defaults, ...cleanFields(x) })).filter((x) => {
    const ok = valid(x);
    if (!ok) dropped++;
    return ok;
  });
  const add = isObj(b.add) ? b.add : {};
  const div = isObj(b.divergence) ? b.divergence : {};
  const patch = {};
  for (const [id, fields] of Object.entries(isObj(b.patch) ? b.patch : {})) {
    const f = cleanFields(fields);
    delete f.id;
    if (id === '__proto__' || !Object.keys(f).length) dropped++;
    else patch[id] = f;
  }
  const branch = {
    id: text(b.id) || '',
    title: text(b.title) || 'Без названия',
    author: text(b.author) || '',
    color: /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#b23a2e',
    divergence: { year: year(div.year) ?? 1, title: text(div.title) || '', text: text(div.text) || '' },
    remove: list(b.remove).filter((x) => typeof x === 'string'),
    patch,
    add: {
      events: keep(add.events, { weight: 2, text: '' }, validEvent),
      polities: keep(add.polities, { kind: 'state', text: '' }, validPolity),
    },
  };
  return { branch, dropped };
}
