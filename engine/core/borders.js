// Срезы исторических границ. Пакет данных может описать их в pack.json:
//   "borders": { "index": "borders/index.json", "match": "borders/match.json", "names": "borders/names.ru.json" }
// index — список срезов [{year, file}], match — «название в срезе → id держав пакета», names — переводы названий.
// Срез действует с его года до следующего среза; файлы подгружаются по мере надобности.
import { loadJSON } from './data.js';

export class Borders {
  constructor(base, cfg, onReady) {
    this.dir = (base + cfg.index).replace(/[^/]+$/, '');
    this.base = base;
    this.cfg = cfg;
    this.onReady = onReady;
    this.index = [];
    this.match = {};
    this.names = {};
    this.cache = new Map();
  }

  async init() {
    try {
      this.index = (await loadJSON(this.base + this.cfg.index)).sort((a, b) => a.year - b.year);
    } catch {
      this.index = [];
    }
    const opt = (file) => (file ? loadJSON(this.base + file).catch(() => ({})) : {});
    [this.match, this.names] = await Promise.all([opt(this.cfg.match), opt(this.cfg.names)]);
    return this.index.length > 0;
  }

  entry(y) {
    let e = null;
    for (const x of this.index) {
      if (x.year > y) break;
      e = x;
    }
    return e;
  }

  // Срез для года y; null, пока файл не загружен (после загрузки вызывается onReady).
  get(y) {
    const e = this.entry(y);
    if (!e) return null;
    this.load(e, true);
    const next = this.index[this.index.indexOf(e) + 1];
    if (next) this.load(next, false); // следующий срез — заранее, чтобы ход времени не запинался
    const s = this.cache.get(e.year);
    return s && s.features ? s : null;
  }

  pending(y) {
    const e = this.entry(y);
    return !!e && !(this.cache.get(e.year) || {}).features;
  }

  load(e, notify) {
    if (this.cache.has(e.year)) return;
    this.cache.set(e.year, {});
    loadJSON(this.dir + e.file).then((d) => {
      d.year = e.year;
      this.cache.set(e.year, d);
      if (notify) this.onReady(e.year);
    }).catch(() => this.cache.delete(e.year));
  }

  label(name) {
    return this.names[name] || name;
  }

  ids(name) {
    return this.match[name] || [];
  }
}
