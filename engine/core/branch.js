// Ветки альтернативной истории. Ветка — набор отличий от базового пакета:
//   remove — чего нет, patch — что изменилось, add — что появилось.
// Движок накладывает ветку на базу и помечает каждую запись статусом.
import { loadJSON } from './data.js';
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
    add: { events: [], polities: [] },
    ...meta,
  };
}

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
  const added = branch ? (kind === 'event' ? branch.add.events : branch.add.polities) : [];
  for (const a of added) out.push({ ...a, _kind: kind, _status: 'added' });
  return out;
}

// База + ветка → мир, где у каждой записи есть _status: same | changed | removed | added.
export function buildWorld(base, branch) {
  return {
    events: mergeList(base.events, branch, 'event'),
    polities: mergeList(base.polities, branch, 'polity'),
  };
}

// Режим просмотра: real — как было, alt — мир ветки, diff — всё сразу с пометками.
export function viewOf(world, mode) {
  const pick = (it) => {
    if (mode === 'diff') return it;
    if (mode === 'alt') return it._status === 'removed' ? null : it;
    if (it._status === 'added') return null;
    if (it._status === 'changed') return { ...it._orig, _kind: it._kind, _status: 'same' };
    if (it._status === 'removed') return { ...it, _status: 'same' };
    return it;
  };
  const run = (list) => list.map(pick).filter(Boolean);
  return { events: run(world.events), polities: run(world.polities) };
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
    return b.add.events.some((e) => e.id === id) || b.add.polities.some((p) => p.id === id);
  }

  // Убрать запись из мира ветки: добавленную — удалить совсем, реальную — пометить отменённой.
  removeItem(b, id) {
    if (this.isAdded(b, id)) {
      b.add.events = b.add.events.filter((e) => e.id !== id);
      b.add.polities = b.add.polities.filter((p) => p.id !== id);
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
    const list = b.add.events.some((e) => e.id === id) ? b.add.events
      : b.add.polities.some((p) => p.id === id) ? b.add.polities : null;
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
    (kind === 'event' ? b.add.events : b.add.polities).push(it);
    this.save(b);
    return it;
  }

  changeCount(b) {
    return b.remove.length + Object.keys(b.patch).length + b.add.events.length + b.add.polities.length;
  }
}
