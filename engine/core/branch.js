// Ветки альтернативной истории. Ветка — набор отличий от базового пакета:
//   remove — чего нет, patch — что изменилось, add — что появилось.
// Движок накладывает ветку на базу и помечает каждую запись статусом.
import { loadJSON, routeLines } from './data.js';
import { cleanBranch } from './clean.js';

const LS_KEY = 'histlab.branches';

export function emptyBranch(meta = {}) {
  return {
    id: 'b-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    title: 'Новая ветка',
    author: '',
    color: '#b23a2e',
    divergence: { year: 1, title: '', text: '' },
    remove: [],
    patch: {},
    add: { events: [], polities: [], places: [], regions: [], routes: [] },
    ...meta,
  };
}

// вид записи → список в add
const LISTS = { event: 'events', polity: 'polities', place: 'places', region: 'regions', route: 'routes' };
const addLists = (b) => Object.values(LISTS).map((k) => b.add[k] || (b.add[k] = []));

function mergeList(items, branch, kind) {
  const rm = new Set(branch ? branch.remove : []);
  const patch = branch ? branch.patch : {};
  const from = kind === 'event' ? 'year' : 'start';
  const out = items.map((it) => {
    if (rm.has(it.id)) return { ...it, _kind: kind, _status: 'removed' };
    if (patch[it.id]) {
      const m = { ...it, ...patch[it.id], _kind: kind, _status: 'changed', _orig: it };
      if (m.end != null && m.end < m[from]) m.end = m[from]; // начало сдвинули дальше прежнего конца
      return m;
    }
    return { ...it, _kind: kind, _status: 'same' };
  });
  const added = (branch && branch.add[LISTS[kind]]) || [];
  for (const a of added) out.push({ ...a, _kind: kind, _status: 'added' });
  return out;
}

// Город без года гибели живёт до конца шкалы; open — чтобы не выдавать это за год гибели (как в loadPack).
function openPlaces(list, max) {
  for (const p of list) {
    if (p._status !== 'changed' && p._status !== 'added') continue;
    if (p.end == null || p.end >= max) { p.end = max; p.open = true; } else delete p.open;
    if (p.end < p.start) p.end = p.start;
  }
  return list;
}

// Что ветка делает с областями сама: отменяет их вместе с державой и двигает крайние годы вслед за ней.
function followParents(regions, polities) {
  const byId = new Map(polities.map((p) => [p.id, p]));
  const out = [];
  for (const r of regions) {
    const p = byId.get(r.parent);
    const gone = !p || p._status === 'removed';
    if (gone) {
      // область, добавленная веткой в отменённую державу, не показывается совсем: в реальности её не было
      if (r._status !== 'added' && p) out.push({ ...(r._orig || r), _kind: 'region', _status: 'removed', _inherited: true });
      continue;
    }
    // отменённая веткой область тоже следует за державой — иначе в «Различиях» её не увидеть в новые годы
    if ((r._status !== 'same' && r._status !== 'removed') || p._status !== 'changed') { out.push(r); continue; }
    const m = { ...r };
    if (r.start === p._orig.start) m.start = p.start;
    if (r.end === p._orig.end) m.end = p.end;
    if (m.start === r.start && m.end === r.end) out.push(r);
    else if (m.end < m.start) out.push({ ...r, _status: 'removed', _inherited: true });
    else if (r._status === 'removed') out.push({ ...m, _orig: r });
    else out.push({ ...m, _status: 'changed', _orig: r, _auto: true });
  }
  return out;
}

// Схемы сражений не правятся: сражение отменено, если отменено оно само или его событие.
function battleList(battles, events, branch) {
  const rm = new Set(branch ? branch.remove : []);
  const byId = new Map(events.map((e) => [e.id, e]));
  return (battles || []).map((b) => {
    const ev = byId.get(b.event);
    const inherited = !!b.event && (rm.has(b.event) || (!!ev && ev._status === 'removed'));
    return {
      ...b, _kind: 'battle', _status: inherited || rm.has(b.id) ? 'removed' : 'same',
      _inherited: inherited, _eventChanged: !!ev && ev._status === 'changed',
    };
  });
}

// База + ветка → мир, где у каждой записи есть _status: same | changed | removed | added.
export function buildWorld(base, branch) {
  const events = mergeList(base.events, branch, 'event');
  const polities = mergeList(base.polities, branch, 'polity');
  return {
    events,
    polities,
    places: openPlaces(mergeList(base.places || [], branch, 'place'), base.pack.timeline.max),
    regions: followParents(mergeList(base.regions || [], branch, 'region'), polities),
    // у изменённых и добавленных путей точки пересчитываются
    routes: mergeList(base.routes || [], branch, 'route').map((r) => (r._status === 'changed' || r._status === 'added' ? { ...r, lines: routeLines(r) } : r)),
    battles: battleList(base.battles, events, branch),
  };
}

// Режим просмотра: real — как было, alt — мир ветки, diff — всё сразу с пометками.
export function viewOf(world, mode) {
  const pick = (it) => {
    if (mode === 'diff') return it;
    if (mode === 'alt') return it._status === 'removed' ? null : it;
    if (it._status === 'added') return null;
    if (it._status === 'changed') return { ...it._orig, _kind: it._kind, _status: 'same' };
    if (it._status === 'removed') return { ...(it._orig || it), _kind: it._kind, _status: 'same' };
    return it;
  };
  const run = (list) => list.map(pick).filter(Boolean);
  // в реальной истории не бывает «изменённого» события у сражения
  const battles = run(world.battles).map((b) => (mode === 'real' && b._eventChanged ? { ...b, _eventChanged: false } : b));
  return { events: run(world.events), polities: run(world.polities), places: run(world.places), regions: run(world.regions), routes: run(world.routes), battles };
}

// Хранилище веток: поставляемые с сайтом (только чтение) и свои (в браузере).
export class BranchStore {
  constructor() {
    this.bundled = [];
    this.local = [];
    this.listeners = [];
    this.unsaved = false; // последняя запись в хранилище браузера не удалась
    this.adopt(this.read());
    // другая вкладка записала ветки — подхватываем
    window.addEventListener('storage', (e) => {
      if (e.key !== LS_KEY || this.unsaved) return;
      this.adopt(this.read());
      this.changed();
    });
  }

  read() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_KEY));
      return (Array.isArray(raw) ? raw : []).map((b) => cleanBranch(b).branch).filter((b) => b && b.id);
    } catch {
      return [];
    }
  }

  // Принять список веток из хранилища. Знакомые ветки обновляются на месте, чтобы ссылки на них
  // в открытых диалогах не устарели; ветка keepId остаётся такой, какая она сейчас в этой вкладке.
  adopt(stored, keepId = null) {
    const mine = new Map(this.local.map((b) => [b.id, b]));
    const next = stored.map((b) => {
      const cur = mine.get(b.id);
      return !cur ? b : b.id === keepId ? cur : Object.assign(cur, b);
    });
    if (keepId && mine.has(keepId) && !next.some((b) => b.id === keepId)) next.push(mine.get(keepId));
    this.local = next;
  }

  async loadBundled(indexUrl) {
    try {
      const base = indexUrl.replace(/[^/]+$/, '');
      const files = await loadJSON(indexUrl);
      const loaded = await Promise.all(files.map((f) => loadJSON(base + f).catch(() => null)));
      this.bundled = loaded.filter(Boolean).map((b) => cleanBranch(b).branch).filter(Boolean).map((b) => ({ ...b, _bundled: true }));
    } catch {
      this.bundled = [];
    }
  }

  onChange(fn) { this.listeners.push(fn); }

  all() { return [...this.bundled, ...this.local]; }

  get(id) { return this.all().find((b) => b.id === id) || null; }

  isEditable(id) { return this.local.some((b) => b.id === id); }

  changed() { this.listeners.forEach((fn) => fn()); }

  // Записать изменённую ветку. Остальные берём из хранилища: их могла изменить другая вкладка.
  save(branch) {
    if (!this.unsaved) this.adopt(this.read(), branch.id);
    this.write();
  }

  write() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(this.local));
      this.unsaved = false;
    } catch (e) {
      this.unsaved = true;
      console.warn('Не удалось сохранить ветки в браузере', e);
    }
    this.changed();
  }

  add(branch) { return this.import(branch).branch; }

  // Добавить ветку, проверив её содержимое. dropped — сколько негодных записей пропущено.
  import(raw) {
    const { branch: b, dropped } = cleanBranch(raw);
    if (!b) throw new Error('это не ветка истории');
    if (!b.id) b.id = emptyBranch().id;
    while (this.get(b.id)) b.id += '-' + Math.random().toString(36).slice(2, 5);
    this.local.push(b);
    this.save(b);
    return { branch: b, dropped };
  }

  copy(id) {
    const src = this.get(id);
    if (!src) return null;
    const b = structuredClone(src);
    b.id = emptyBranch().id;
    b.title = src.title + ' (копия)';
    return this.add(b);
  }

  delete(id) {
    if (!this.unsaved) this.adopt(this.read());
    this.local = this.local.filter((b) => b.id !== id);
    this.write();
  }

  export(id) {
    const b = structuredClone(this.get(id));
    delete b._bundled;
    return b;
  }

  // ——— правки ветки ———

  isAdded(b, id) {
    return addLists(b).some((l) => l.some((x) => x.id === id));
  }

  // Убрать запись из мира ветки: добавленную — удалить совсем, реальную — пометить отменённой.
  removeItem(b, id) {
    if (this.isAdded(b, id)) {
      for (const k of Object.values(LISTS)) b.add[k] = (b.add[k] || []).filter((x) => x.id !== id);
      // вместе с добавленной державой уходят и области, добавленные в неё
      b.add.regions = b.add.regions.filter((r) => r.parent !== id);
    } else {
      if (!b.remove.includes(id)) b.remove.push(id);
      delete b.patch[id];
    }
    this.save(b);
  }

  // Вернуть реальную запись к исходному виду.
  restoreItem(b, id) {
    b.remove = b.remove.filter((x) => x !== id);
    delete b.patch[id];
    this.save(b);
  }

  // Изменить запись. Для реальной сохраняются только поля, отличающиеся от оригинала.
  patchItem(b, original, fields) {
    const id = original.id;
    const list = addLists(b).find((l) => l.some((x) => x.id === id));
    if (list) {
      Object.assign(list.find((x) => x.id === id), fields);
    } else {
      // прежние правки других полей остаются; поле, вернувшееся к исходному значению, из разницы уходит
      const diff = { ...b.patch[id] };
      for (const [k, v] of Object.entries(fields)) {
        if (JSON.stringify(original[k] ?? null) !== JSON.stringify(v ?? null)) diff[k] = v;
        else delete diff[k];
      }
      b.remove = b.remove.filter((x) => x !== id);
      if (Object.keys(diff).length) b.patch[id] = diff;
      else delete b.patch[id];
    }
    this.save(b);
  }

  addItem(b, kind, item) {
    const it = { ...item };
    if (!it.id) it.id = 'alt-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    addLists(b); // у старых веток списков городов, областей и путей может не быть
    b.add[LISTS[kind]].push(it);
    this.save(b);
    return it;
  }

  changeCount(b) {
    return b.remove.length + Object.keys(b.patch).length + addLists(b).reduce((n, l) => n + l.length, 0);
  }
}
