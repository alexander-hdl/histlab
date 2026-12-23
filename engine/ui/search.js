// Поиск по базе: поле в шапке и выпадающий список (события, державы, области, города, сражения, годы).
import { activeAt } from '../core/data.js';
import { fmtYear, fmtSpan, fmtCentury } from '../core/time.js';
import { esc } from './dom.js';

const LIMIT = 12;
const KINDS = { year: 'год', event: 'событие', polity: 'держава', region: 'область', place: 'город', battle: 'сражение', route: 'путь' };
// ступени ранжирования: чем меньше, тем выше
const EXACT = 0, PREFIX = 1, WORD = 2, INSIDE = 3, PLACE = 4, TEXT = 5;

// регистр и «ё/е» не различаются; длина строки сохраняется — позиции годятся для подсветки
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е');
const isWord = (c) => /[\p{L}\p{N}]/u.test(c);

// Где в строке s нашёлся запрос q: {tier, at} или null.
function match(s, q) {
  const n = norm(s);
  let at = n.indexOf(q);
  if (at < 0) return null;
  if (at === 0) return { tier: n === q ? EXACT : PREFIX, at };
  for (let i = at; i >= 0; i = n.indexOf(q, i + 1)) if (!isWord(n[i - 1])) return { tier: WORD, at: i };
  return { tier: INSIDE, at };
}

// Строка с подсвеченным совпадением.
function mark(s, at, len) {
  if (at == null || at < 0) return esc(s);
  return `${esc(s.slice(0, at))}<mark>${esc(s.slice(at, at + len))}</mark>${esc(s.slice(at + len))}`;
}

// Короткий отрывок текста вокруг совпадения, по границам слов.
function excerpt(s, at, len) {
  let a = Math.max(0, at - 35);
  let b = Math.min(s.length, at + len + 45);
  if (a > 0) { const i = s.indexOf(' ', a); if (i >= 0 && i < at) a = i + 1; }
  if (b < s.length) { const i = s.lastIndexOf(' ', b); if (i >= at + len) b = i; }
  return (a > 0 ? '…' : '') + mark(s.slice(a, b), at - a, len) + (b < s.length ? '…' : '');
}

// «1242», «-500», «500 до н.э.», «XII век» → {year, note} или null.
function parseYear(q) {
  const bc = /\s*до\s*н\.?\s*э\.?$/;
  let s = q.replace(/−/g, '-');
  const before = bc.test(s);
  s = s.replace(bc, '').replace(/\s*н\.\s*э\.?$/, '').trim();
  // римские цифры нередко набирают русскими «х» и «і»
  const c = s.replace(/х/g, 'x').replace(/і/g, 'i').match(/^([ivx]+|\d{1,2})\s*(в\.?|вв\.?|век[ае]?)$/);
  if (c) {
    let n = Number(c[1]);
    if (!n) {
      if (!/^x{0,3}(ix|iv|v?i{0,3})$/.test(c[1])) return null;
      const d = { i: 1, v: 5, x: 10 };
      n = [...c[1]].reduce((sum, ch, i, a) => sum + (d[ch] < (d[a[i + 1]] || 0) ? -d[ch] : d[ch]), 0);
    }
    if (!n) return null;
    const year = (before ? -1 : 1) * (n * 100 - 50); // середина века
    return { year, note: `середина ${fmtCentury(year)}` };
  }
  const m = s.match(/^(-)?\s*(\d{1,4})\s*(г\.?|год[ау]?)?$/);
  if (!m) return null;
  const year = (m[1] || before ? -1 : 1) * Number(m[2]);
  return year ? { year, note: '' } : null;
}

// Ближайший к y год, когда город, область или держава есть (с учётом перерывов gaps).
function nearestYear(it, y) {
  const edges = [it.start, it.end, ...(it.gaps || []).flatMap((g) => [g[0] - 1, g[1] + 1])]
    .map((v) => v || 1)
    .filter((v) => activeAt(it, v));
  return edges.sort((a, b) => Math.abs(a - y) - Math.abs(b - y))[0] ?? it.start;
}

let serial = 0;

export class Search {
  constructor(el, ctx) {
    this.el = el;
    this.ctx = ctx;
    this.items = [];
    this.active = -1;
    this.index = null;

    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../../styles/search.css', import.meta.url).href;
    document.head.append(link);

    const id = `search-list-${++serial}`;
    el.innerHTML = `
      <input class="search-input" type="text" inputmode="search" enterkeyhint="search" placeholder="Поиск…"
        role="combobox" aria-label="Поиск по базе" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}"
        title="Поиск по базе ( / или Ctrl+K )" autocomplete="off" spellcheck="false">
      <div class="search-pop" hidden>
        <ul class="search-list" id="${id}" role="listbox" aria-label="Результаты поиска"></ul>
        <p class="search-empty" hidden>Ничего не найдено</p>
      </div>
      <span class="search-live" aria-live="polite"></span>`;
    this.input = el.querySelector('.search-input');
    this.pop = el.querySelector('.search-pop');
    this.list = el.querySelector('.search-list');
    this.empty = el.querySelector('.search-empty');
    this.live = el.querySelector('.search-live');

    this.input.addEventListener('input', () => this._update());
    this.input.addEventListener('focus', () => { if (this.input.value) this._update(); });
    this.input.addEventListener('keydown', (e) => this._key(e));
    el.addEventListener('focusout', (e) => { if (!el.contains(e.relatedTarget)) this._close(); });
    // щелчок по списку не должен уводить фокус из поля
    this.pop.addEventListener('pointerdown', (e) => e.preventDefault());
    this.pop.addEventListener('mousedown', (e) => e.preventDefault());
    this.list.addEventListener('mousemove', (e) => {
      const li = e.target.closest('[data-i]');
      if (li) this._activate(Number(li.dataset.i), false);
    });
    this.list.addEventListener('click', (e) => {
      const li = e.target.closest('[data-i]');
      if (li) this._go(this.items[Number(li.dataset.i)]);
    });
    // щелчок вне поиска: карта отменяет смену фокуса, поэтому убираем его сами
    document.addEventListener('pointerdown', (e) => {
      if (el.contains(e.target)) return;
      this._close();
      if (document.activeElement === this.input) this.input.blur();
    }, true);
    document.addEventListener('keydown', (e) => this._hotkey(e));
    window.addEventListener('resize', () => this._place());
    // ветка, её правки или режим изменились — индекс строится заново
    ctx.onWorld(() => {
      this.index = null;
      if (!this.pop.hidden) this._update();
    });
  }

  focus() {
    this.input.focus();
    this.input.select();
  }

  clear() {
    this.input.value = '';
    this._close();
  }

  // «/» и Ctrl+K — если не набирают в другом поле и поверх страницы ничего не открыто.
  _hotkey(e) {
    const ctrlK = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.code === 'KeyK';
    // e.code — чтобы клавиша работала и в русской раскладке
    const slash = !e.ctrlKey && !e.metaKey && !e.altKey && (e.key === '/' || (e.code === 'Slash' && !e.shiftKey));
    if (!ctrlK && !slash) return;
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable], dialog')) return;
    if (document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])')) return;
    const r = this.input.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    if (top && !this.el.contains(top)) return; // поле закрыто полноэкранным слоем
    e.preventDefault();
    this.focus();
  }

  _key(e) {
    if (e.isComposing) return;
    e.stopPropagation(); // клавиши из поля не управляют картой и ходом времени
    if ((e.ctrlKey || e.metaKey) && e.code === 'KeyK') { e.preventDefault(); this.input.select(); return; }
    const open = !this.pop.hidden;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { this._update(); return; }
      const n = this.items.length;
      if (n) this._activate((this.active + (e.key === 'ArrowDown' ? 1 : n - 1)) % n, true);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (open && this.items[this.active]) this._go(this.items[this.active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      if (open || this.input.value) this.clear();
      else this.input.blur();
    }
  }

  _buildIndex() {
    const full = this.ctx.full();
    const polityById = new Map(full.polities.map((p) => [p.id, p]));
    const list = [];
    const add = (kind, item, o) => {
      const names = [item.name ?? item.title, ...(Array.isArray(item.names) ? item.names.map((n) => n.name) : [])];
      const region = item.region || polityById.get(item.parent)?.region;
      list.push({ kind, item, names: [...new Set(names.filter(Boolean))], color: this.ctx.regionById[region]?.color || '#777', ...o });
    };
    // важность: вес события 1…3; у городов rank 1 — главный
    for (const e of full.events) add('event', e, { weight: e.weight || 1, year: e.year });
    for (const p of full.polities) add('polity', p, { weight: 2.5, year: p.start });
    for (const r of full.regions) add('region', r, { weight: 1.5, year: r.start });
    for (const p of full.places) add('place', p, { weight: 4 - (p.rank || 2), year: p.start });
    for (const b of full.battles) add('battle', b, { weight: 2, year: b.year });
    for (const r of full.routes) add('route', r, { weight: r.weight || 2, year: r.start });
    return list;
  }

  _search(q) {
    this.index ||= this._buildIndex();
    const found = [];
    for (const rec of this.index) {
      const it = rec.item;
      let best = null;
      for (const name of rec.names) {
        const m = match(name, q);
        if (m && (!best || m.tier < best.tier)) best = { ...m, name };
      }
      if (!best && rec.kind === 'route') {
        const p = it.lines.flat().find((x) => x.label && match(x.label, q));
        if (p) best = { tier: PLACE, at: match(p.label, q).at, name: rec.names[0], field: 'point', point: p.label };
      }
      if (!best && (rec.kind === 'event' || rec.kind === 'battle')) {
        const m = it.place && match(it.place, q);
        if (m) best = { tier: PLACE, at: m.at, name: rec.names[0], field: 'place' };
        const side = !best && rec.kind === 'battle' && (it.sides || []).find((s) => match(s, q));
        if (side) best = { tier: PLACE, at: match(side, q).at, name: rec.names[0], field: 'side', side };
        const t = !best && it.text && match(it.text, q);
        if (t) best = { tier: TEXT, at: t.at, name: rec.names[0], field: 'text' };
      }
      if (best) found.push({ rec, ...best });
    }
    found.sort((a, b) => a.tier - b.tier || b.rec.weight - a.rec.weight
      || a.name.length - b.name.length || a.rec.year - b.rec.year);
    return found;
  }

  _update() {
    const q = norm(this.input.value).trim().replace(/\s+/g, ' ');
    if (q.length < 2) { this._close(); return; }
    const items = [];
    const y = parseYear(q);
    const { min, max } = this.ctx.scale;
    if (y && y.year >= min && y.year <= max) items.push({ kind: 'year', ...y });
    for (const f of this._search(q)) {
      if (items.length >= LIMIT) break;
      items.push({ kind: f.rec.kind, ...f, len: q.length });
    }
    this.items = items;
    this.list.innerHTML = items.map((x, i) => this._row(x, i)).join('');
    this.list.hidden = !items.length;
    this.empty.hidden = !!items.length;
    this.live.textContent = items.length ? `Найдено: ${items.length}` : 'Ничего не найдено';
    this.pop.hidden = false;
    this.input.setAttribute('aria-expanded', 'true');
    this._place();
    this.pop.scrollTop = 0;
    this.active = -1;
    if (items.length) this._activate(0, false);
    else this.input.removeAttribute('aria-activedescendant');
  }

  _row(x, i) {
    const open = `<li class="search-item" role="option" id="${this.list.id}-${i}" data-i="${i}" data-kind="${x.kind}" aria-selected="false"`;
    if (x.kind === 'year') {
      return `${open}><span class="search-dot search-dot-year" aria-hidden="true">→</span>
        <span class="search-body"><span class="search-title">Перейти к ${esc(fmtYear(x.year))}</span>${
  x.note ? `<span class="search-sub">${esc(x.note)}</span>` : ''}</span>
        <span class="search-meta"><span class="search-kind">${KINDS.year}</span></span></li>`;
    }
    const { item: it, color } = x.rec;
    const sub = [];
    if (x.kind === 'event' || x.kind === 'battle') {
      if (it.place) sub.push(x.field === 'place' ? mark(it.place, x.at, x.len) : esc(it.place));
      if (x.field === 'side') sub.push(`сторона: ${mark(x.side, x.at, x.len)}`);
    } else if (x.kind === 'route') {
      if (x.field === 'point') sub.push(`точка: ${mark(x.point, x.at, x.len)}`);
    } else {
      // найдено прежнее название — показываем и основное, и нынешнее (или последнее)
      const names = Array.isArray(it.names) ? [...it.names].sort((a, b) => a.from - b.from) : [];
      const last = names.length ? names[names.length - 1].name : it.name;
      const gone = !it.open && it.end < this.ctx.scale.max;
      const word = gone ? 'позже' : 'ныне';
      if (it.name !== x.name) sub.push(esc(it.name === last ? `${word} ${it.name}` : it.name));
      // «Бирма (Конбаун и позднее)» уже содержит последнее название — не повторяем
      if (last !== x.name && !it.name.includes(last)) sub.push(esc(`${word} ${last}`));
    }
    let years;
    if (x.kind === 'battle') years = fmtYear(it.year);
    else if (x.kind === 'event') years = fmtSpan(it.year, it.end, it.approx);
    else if (x.kind === 'route') years = fmtSpan(it.start, it.end, it.approx);
    else if (it.open) years = `с ${fmtYear(it.start)}`;
    else years = fmtSpan(it.start, it.end);
    const title = x.field ? esc(x.name) : mark(x.name, x.at, x.len);
    const status = it._status === 'removed' ? ' st-removed' : it._status === 'added' ? ' st-added' : '';
    const note = status ? `<span class="search-live"> (${it._status === 'removed' ? 'отменено в ветке' : 'добавлено в ветке'})</span>` : '';
    return `${open.replace('search-item', `search-item${status}`)}>
      <span class="search-dot" style="--c:${esc(color)}" aria-hidden="true"></span>
      <span class="search-body"><span class="search-title">${title}</span>${note}
        ${sub.length ? `<span class="search-sub">${sub.join(' · ')}</span>` : ''}
        ${x.field === 'text' ? `<span class="search-text">${excerpt(it.text, x.at, x.len)}</span>` : ''}</span>
      <span class="search-meta"><span class="search-kind">${KINDS[x.kind]}</span><span>${esc(years)}</span></span></li>`;
  }

  _activate(i, scroll) {
    const rows = this.list.children;
    if (rows[this.active]) rows[this.active].setAttribute('aria-selected', 'false');
    this.active = i;
    const row = rows[i];
    if (!row) return;
    row.setAttribute('aria-selected', 'true');
    this.input.setAttribute('aria-activedescendant', row.id);
    if (scroll) row.scrollIntoView({ block: 'nearest' });
  }

  // Список не выходит за края окна, где бы ни оказалось поле в шапке.
  _place() {
    if (this.pop.hidden) return;
    const r = this.el.getBoundingClientRect();
    const w = Math.min(440, window.innerWidth - 16);
    const top = r.bottom + 6;
    this.pop.style.width = `${w}px`;
    this.pop.style.left = `${Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8))}px`;
    this.pop.style.top = `${top}px`;
    this.pop.style.maxHeight = `${Math.max(120, window.innerHeight - top - 8)}px`;
  }

  _close() {
    this.pop.hidden = true;
    this.items = [];
    this.active = -1;
    this.live.textContent = '';
    this.input.setAttribute('aria-expanded', 'false');
    this.input.removeAttribute('aria-activedescendant');
  }

  _go(x) {
    const { ctx } = this;
    // сначала закрыть и отдать фокус странице: схема сражения запоминает, куда его вернуть
    this.clear();
    this.input.blur();
    ctx.store.set({ playing: false });
    if (x.kind === 'year') { ctx.goto(x.year); return; }
    const it = x.rec.item;
    if (x.kind === 'battle') { ctx.openBattle(it.id); return; }
    if (x.kind === 'event') { ctx.select(it.id, { jump: true }); return; }
    if (x.kind === 'route') { ctx.select(it.id); ctx.goto(it.start); return; }
    const y = Math.round(ctx.store.state.year);
    if (!activeAt(it, y)) ctx.goto(nearestYear(it, y));
    if (x.kind === 'polity') ctx.select(it.id, { jump: true });
    else ctx.focus({ kind: x.kind, id: it.id });
  }
}
