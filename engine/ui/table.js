// Синхронная таблица «регионы × время»: полноэкранный слой. Столбцы — регионы, строки — отрезки времени.
// Свои фильтры (темы, важность, регионы) не меняют состояние приложения.
import { activeAt, nameAt, ROUTE_KINDS } from '../core/data.js';
import { fmtCentury, fmtSpan, fmtYear, fmtYearShort } from '../core/time.js';
import { esc } from './dom.js';

const STEPS = [[500, '500 лет'], [100, 'век'], [50, '50 лет'], [25, '25 лет'], [10, '10 лет']];
const WEIGHTS = [[1, 'все'], [2, 'важные'], [3, 'только вехи']];
const MAX_EVENTS = 4;
const MAX_POLITIES = 5;
const LS_STEP = 'histlab.table.step';
const LS_HIDDEN = 'histlab.table.hidden';

const isStep = (v) => STEPS.some(([s]) => s === v);

let cssReady = null;
function loadCss() {
  cssReady ||= new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../../styles/table.css', import.meta.url).href;
    link.onload = link.onerror = () => resolve();
    document.head.append(link);
  });
  return cssReady;
}

// Отрезки шкалы, пересекающие [a, b]. Шаг 100 — настоящие века (XII в. = 1101–1200), остальные — 1200–1249.
function buckets(step, a, b) {
  const shift = step === 100 ? 1 : 0; // на сколько начало положительного отрезка сдвинуто от кратного
  const rows = [];
  for (let k = Math.floor(a / step) - 1; k * step <= b; k++) {
    let from = k * step;
    let to = from + step - 1;
    if (shift && k >= 0) { from += 1; to += 1; }
    if (from === 0) from = 1; // нулевого года нет
    if (to < a || from > b) continue;
    rows.push({ from: Math.max(from, a), to: Math.min(to, b) });
  }
  // одинокий последний год (2000) не заслуживает своей строки
  const last = rows[rows.length - 1];
  if (rows.length > 1 && last.from === last.to) { rows.pop(); rows[rows.length - 1].to = last.to; }
  return rows;
}

function rowLabel(r, step) {
  if (step === 100) return fmtCentury(r.to).replace('в.', 'век');
  if (r.to < 0) return `${-r.from}–${-r.to} до н.э.`;
  if (r.from < 0) return `${fmtYearShort(r.from)} – ${r.to}`;
  return `${r.from}–${r.to}`;
}

// Первый год отрезка [from, to], в который держава существовала (с учётом перерывов gaps); иначе null.
function firstActive(p, from, to) {
  let y = Math.max(from, p.start);
  const end = Math.min(to, p.end);
  while (y <= end) {
    if (y !== 0 && activeAt(p, y)) return y;
    const gap = (p.gaps || []).find((g) => y >= g[0] && y <= g[1]);
    y = gap ? gap[1] + 1 : y + 1;
  }
  return null;
}

function plural(n, one, few, many) {
  const d = n % 10;
  const h = n % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

export class SyncTable {
  constructor(ctx) {
    this.ctx = ctx;
    this.onChange = null;
    this.root = null;
    this._step = 100;
    this._era = 0;
    this._eraPicked = false;
    this._weight = 1;
    this._cats = new Set();
    this._hidden = new Set();
    try {
      const saved = Number(localStorage.getItem(LS_STEP));
      if (isStep(saved)) this._step = saved;
      const hidden = JSON.parse(localStorage.getItem(LS_HIDDEN));
      if (Array.isArray(hidden)) this._hidden = new Set(hidden);
    } catch { /* хранилище недоступно — настройки по умолчанию */ }
    this._onKey = (e) => this._key(e);
    ctx.onWorld?.(() => { if (this.root) this._render('keep'); }); // сменилась ветка, её правки или режим
  }

  get step() { return this.root ? this._step : null; }

  // ---------- открытие и закрытие ----------

  open(opts = {}) {
    const step = isStep(Number(opts.step)) ? Number(opts.step) : this._step;
    if (this.root) { this._setStep(step); return; }
    this._step = step;
    this._cats = new Set(this.ctx.store.state.cats);
    this._eraPicked = false;
    this._era = this._eraOf(this.ctx.store.state.year);
    if (this.ctx.store.state.playing) this.ctx.store.set({ playing: false }); // под слоем время не идёт
    this._mount();
    this._render('now');
    const root = this.root;
    root.style.visibility = 'hidden'; // до загрузки стилей не показываем голую разметку
    loadCss().then(() => {
      if (this.root !== root) return;
      root.style.visibility = '';
      this._scrollNow();
      root.focus();
      this._scroller().focus({ preventScroll: true });
    });
    this.onChange?.();
  }

  close() {
    if (!this.root) return;
    window.removeEventListener('keydown', this._onKey, true);
    window.removeEventListener('keyup', this._onKey, true);
    this.root.remove();
    this.root = null;
    this._focusBack?.focus?.();
    this.onChange?.();
  }

  _setStep(step) {
    if (step === this._step) return;
    this._step = step;
    try { localStorage.setItem(LS_STEP, step); } catch { /* не запомним */ }
    if (!this._eraPicked) this._era = this._eraOf(this.ctx.store.state.year);
    this._render('now');
    this.onChange?.();
  }

  _eraOf(year) {
    const eras = this.ctx.pack.eras || [];
    const y = Math.round(year);
    const i = eras.findIndex((e) => y >= e.from && y < e.to);
    return i >= 0 ? i : y < (eras[0]?.from ?? 0) ? 0 : Math.max(0, eras.length - 1);
  }

  _scroller() { return this.root.querySelector('.st-scroll'); }

  _scrollNow() {
    const sc = this._scroller();
    const row = sc.querySelector('.st-now');
    sc.scrollTop = row ? row.offsetTop - (sc.clientHeight - row.offsetHeight) / 2 : 0;
  }

  _mount() {
    this._focusBack = document.activeElement;
    const root = document.createElement('div');
    root.className = 'st-root';
    root.tabIndex = -1;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Синхронная таблица');
    root.innerHTML = `
      <header class="st-head">
        <h2 class="st-title">Синхронная таблица</h2>
        <span class="st-branch"></span>
        <span class="st-spacer"></span>
        <button type="button" class="btn" data-a="print">Печать</button>
        <button type="button" class="btn" data-a="close">✕ Закрыть</button>
      </header>
      <div class="st-tools"></div>
      <div class="st-scroll" tabindex="-1"></div>`;
    root.addEventListener('click', (e) => this._click(e));
    root.addEventListener('change', (e) => {
      if (!e.target.matches('.st-era')) return;
      this._era = Number(e.target.value);
      this._eraPicked = true;
      this._render('now');
    });
    document.body.append(root);
    this.root = root;
    window.addEventListener('keydown', this._onKey, true);
    window.addEventListener('keyup', this._onKey, true);
  }

  // Пока слой открыт, клавиши не доходят до приложения (прокрутка и кнопки работают сами).
  _key(e) {
    if (document.querySelector('dialog[open], .bt-root')) return; // поверх таблицы что-то открыто
    e.stopPropagation();
    if (e.key === 'Escape') {
      e.preventDefault();
      if (e.type === 'keydown') this.close();
    }
  }

  _click(e) {
    const t = e.target.closest('button, [data-go]');
    if (!t) return;
    const d = t.dataset;
    const { ctx } = this;
    if (d.a === 'close') this.close();
    else if (d.a === 'print') window.print();
    else if (d.a === 'more') {
      const box = t.closest('.st-fold');
      const open = box.classList.toggle('st-open');
      t.textContent = open ? 'свернуть' : d.label;
      t.setAttribute('aria-expanded', open);
    } else if (d.step) this._setStep(Number(d.step));
    else if (d.weight) { this._weight = Number(d.weight); this._render('keep'); }
    else if (d.cat) {
      // как чипы на карте: щелчок оставляет только эту тему, с Shift или Ctrl — добавляет и убирает
      const all = ctx.pack.categories.map((c) => c.id);
      if (e.shiftKey || e.ctrlKey || e.metaKey) {
        if (this._cats.has(d.cat)) this._cats.delete(d.cat); else this._cats.add(d.cat);
      } else {
        this._cats = new Set(this._cats.size === 1 && this._cats.has(d.cat) ? all : [d.cat]);
      }
      this._render('keep');
    } else if (d.region) {
      if (this._hidden.has(d.region)) this._hidden.delete(d.region); else this._hidden.add(d.region);
      try { localStorage.setItem(LS_HIDDEN, JSON.stringify([...this._hidden])); } catch { /* не запомним */ }
      this._render('keep');
    } else if (d.ev) {
      this.close();
      ctx.select(d.ev, { jump: true });
    } else if (d.polity) {
      this.close();
      ctx.goto(Number(d.year));
      ctx.select(d.polity);
    } else if (d.go) {
      this.close();
      ctx.goto(Number(d.go));
    }
  }

  // ---------- разметка ----------

  // scroll: 'now' — к строке текущего года, 'keep' — остаться на месте
  _render(scroll) {
    const sc = this._scroller();
    const top = sc.scrollTop;
    const left = sc.scrollLeft;
    const focused = document.activeElement?.closest?.('.st-tools button, .st-tools select');
    const key = focused && this.root.contains(focused)
      ? (focused.matches('select') ? '.st-era' : ['step', 'weight', 'cat', 'region']
        .filter((k) => focused.dataset[k]).map((k) => `[data-${k}="${focused.dataset[k]}"]`)[0]) : null;

    this.root.querySelector('.st-tools').innerHTML = this._toolsHtml();
    const br = this.ctx.branch();
    const mode = this.ctx.store.state.viewMode;
    this.root.querySelector('.st-branch').textContent = br && mode !== 'real'
      ? `⑂ ${br.title}${mode === 'diff' ? ' — различия с реальностью' : ''}` : '';
    sc.innerHTML = this._tableHtml();

    if (key) this.root.querySelector(key)?.focus({ preventScroll: true });
    sc.scrollLeft = left;
    if (scroll === 'now') this._scrollNow(); else sc.scrollTop = top;
  }

  _toolsHtml() {
    const { pack } = this.ctx;
    const seg = (list, attr, cur) => `<span class="seg">${list.map(([v, label]) =>
      `<button type="button" data-${attr}="${v}" class="${v === cur ? 'on' : ''}" aria-pressed="${v === cur}">${label}</button>`).join('')}</span>`;
    const era = this._step < 100 ? `<select class="st-era" aria-label="Эпоха">${(pack.eras || []).map((e, i) =>
      `<option value="${i}"${i === this._era ? ' selected' : ''}>${esc(e.title)} (${esc(fmtYearShort(e.from))} – ${esc(fmtYearShort(e.to))})</option>`).join('')}</select>` : '';
    return `
      <div class="st-line"><span class="st-cap">Строка</span>${seg(STEPS, 'step', this._step)}${era}
        <span class="st-cap">События</span>${seg(WEIGHTS, 'weight', this._weight)}</div>
      <div class="st-line" title="Щелчок — только эта тема, с Shift — добавить или убрать">${pack.categories.map((c) =>
        `<button type="button" class="st-chip${this._cats.has(c.id) ? '' : ' st-off'}" data-cat="${esc(c.id)}" aria-pressed="${this._cats.has(c.id)}" style="--c:${esc(c.color)}"><span>${esc(c.glyph)}\uFE0E</span>${esc(c.title)}</button>`).join('')}</div>
      <div class="st-line" title="Щелчок скрывает или возвращает столбец">${pack.regions.map((r) =>
        `<button type="button" class="st-chip st-reg${this._hidden.has(r.id) ? ' st-off' : ''}" data-region="${esc(r.id)}" aria-pressed="${!this._hidden.has(r.id)}" style="--c:${esc(r.color)}"><i></i>${esc(r.short || r.title)}</button>`).join('')}</div>`;
  }

  _tableHtml() {
    const { ctx } = this;
    const { pack } = ctx;
    const step = this._step;
    const eras = pack.eras || [];
    const { min, max } = pack.timeline;
    const regions = pack.regions.filter((r) => !this._hidden.has(r.id));
    if (!regions.length) return '<p class="st-empty">Все регионы скрыты — включите хотя бы один.</p>';

    // границы показанной части шкалы
    let a = min;
    let b = max;
    const era = step < 100 ? eras[this._era] : null;
    if (era) {
      a = Math.max(min, era.from);
      b = this._era === eras.length - 1 ? max : Math.min(max, era.to - 1);
    }
    const rows = buckets(step, a, b);
    const col = new Map(regions.map((r, i) => [r.id, i]));
    const cells = rows.map(() => regions.map(() => []));
    const data = ctx.full();

    // путь стоит в строке своего начала, как долгий процесс
    const routes = data.routes.map((r) => ({ ...r, year: r.start, weight: r.weight || 2, cat: ROUTE_KINDS[r.kind].cat, route: r.kind }));
    for (const e of [...data.events, ...routes]) {
      const c = col.get(e.region);
      if (c === undefined || !this._cats.has(e.cat) || e.weight < this._weight) continue;
      // при показе всей шкалы выходящее за край относим к крайней строке
      const y = era ? e.year : Math.max(a, Math.min(b, e.year));
      const i = rows.findIndex((r) => y >= r.from && y <= r.to);
      if (i >= 0) cells[i][c].push(e);
    }

    const polities = regions.map((r) => data.polities.filter((p) => p.region === r.id)
      .sort((x, y) => (y.end - y.start) - (x.end - x.start)));
    let announced = regions.map(() => new Set()); // что уже названо и пока продолжается

    const now = Math.round(ctx.store.state.year);
    let html = `<table class="st-table" style="--cols:${regions.length}"><colgroup><col class="st-ctime">${regions.map(() => '<col>').join('')}</colgroup>
      <thead><tr><th class="st-corner" scope="col">Время</th>${regions.map((r) =>
        `<th scope="col" style="--c:${esc(r.color)}">${esc(r.title)}</th>`).join('')}</tr></thead><tbody>`;

    let gap = null; // подряд идущие пустые строки
    let shownEra = null;
    const flushGap = () => {
      if (!gap) return;
      const years = gap.to - gap.from + 1 - (gap.from < 0 && gap.to > 0 ? 1 : 0);
      const n = Math.round(years / 100);
      const size = years >= 100 && Math.abs(years - n * 100) <= 1
        ? `${n} ${plural(n, 'век', 'века', 'веков')}` : `${years} ${plural(years, 'год', 'года', 'лет')}`;
      // державы, целиком уместившиеся в пустом промежутке, не должны пропасть совсем
      const names = [];
      polities.forEach((list, c) => list.forEach((p) => {
        const y = firstActive(p, gap.from, gap.to);
        if (y !== null && !announced[c].has(`${p.id}|${nameAt(p, y)}`)) names.push(`${regions[c].short}: ${nameAt(p, y)}`);
      }));
      html += `<tr class="st-gap"><th scope="row" data-go="${gap.from}" title="Перейти на карте"><button type="button" data-go="${gap.from}">${esc(fmtSpan(gap.from, gap.to))}</button></th>
        <td colspan="${regions.length}"${names.length ? ` title="${esc(`Появились в это время — ${names.join('; ')}`)}"` : ''}><span>… ${size} без записей</span></td></tr>`;
      gap = null;
    };

    rows.forEach((row, i) => {
      const isNow = now >= row.from && now <= row.to;
      if (!isNow && cells[i].every((list) => !list.length)) {
        gap = gap ? { from: gap.from, to: row.to } : { from: row.from, to: row.to };
        return;
      }
      flushGap();

      // название эпохи — там, где она начинается
      let eraTitle = '';
      const inside = step === 500 ? eras.filter((e) => e.from >= row.from && e.from <= row.to) : [];
      const mid = eras[this._eraOf(Math.round((row.from + row.to) / 2))];
      const names = inside.length ? inside.map((e) => e.title) : mid ? [mid.title] : [];
      const last = names[names.length - 1];
      if (last && last !== shownEra) {
        eraTitle = names.filter((t) => t !== shownEra).join(' · ');
        shownEra = last;
      }

      html += `<tr class="${isNow ? 'st-now' : ''}${eraTitle ? ' st-era-start' : ''}">
        <th scope="row" data-go="${row.from}" title="Перейти на карте: ${esc(fmtYear(row.from))}">
          <button type="button" class="st-when" data-go="${row.from}">${esc(rowLabel(row, step))}</button>
          ${isNow ? `<span class="st-nowmark">на карте ${esc(fmtYear(now))}</span>` : ''}
          ${eraTitle ? `<span class="st-eraname">${esc(eraTitle)}</span>` : ''}</th>`;

      const next = [];
      cells[i].forEach((events, c) => {
        const fresh = [];
        const going = [];
        const keys = new Set();
        for (const p of polities[c]) {
          const y = firstActive(p, row.from, row.to);
          if (y === null) continue;
          const name = nameAt(p, y);
          const key = `${p.id}|${name}`;
          keys.add(key);
          (announced[c].has(key) ? going : fresh).push({ p, y, name });
        }
        next.push(keys);
        html += `<td class="${going.length ? 'st-cont' : ''}">${this._politiesHtml(fresh, going)}${this._eventsHtml(events)}</td>`;
      });
      announced = next;
      html += '</tr>';
    });
    flushGap();
    return `${html}</tbody></table>`;
  }

  // Новые державы — по названиям, продолжающиеся — одной строкой-счётчиком, список по щелчку.
  _politiesHtml(fresh, going) {
    const item = ({ p, y, name }, cls) => `<button type="button" class="st-pol${cls}${this._statusClass(p)}" data-polity="${esc(p.id)}" data-year="${y}" title="${esc(`${name}: ${fmtSpan(p.start, p.end)}`)}">${this._mark(p)}${esc(name)}</button>`;
    let html = '';
    if (fresh.length) {
      const rest = fresh.length - MAX_POLITIES;
      html += `<div class="st-fold st-pols">${fresh.map((x, i) => item(x, i >= MAX_POLITIES ? ' st-extra' : '')).join('')}${
        rest > 0 ? this._moreHtml(`+ещё ${rest}`) : ''}</div>`;
    }
    if (going.length) {
      const n = going.length;
      const label = `⋮ ${fresh.length ? 'и ещё ' : ''}${n} ${plural(n, 'продолжается', 'продолжаются', 'продолжаются')}`;
      html += `<div class="st-fold st-going">${going.map((x) => item(x, ' st-extra')).join('')}${
        this._moreHtml(label, `Продолжаются: ${going.map((x) => x.name).join(', ')}`)}</div>`;
    }
    return html;
  }

  _eventsHtml(events) {
    if (!events.length) return '';
    events.sort((x, y) => y.weight - x.weight || x.year - y.year);
    const rest = events.length - MAX_EVENTS;
    return `<div class="st-fold st-events">${events.map((e, i) => {
      const cat = this.ctx.catById[e.cat];
      const long = e.route ? e.end > e.year : e.end != null && e.end - e.year > this._step;
      const kind = e.route && ROUTE_KINDS[e.route];
      return `<button type="button" class="st-ev st-w${e.weight === 3 ? 3 : e.weight === 2 ? 2 : 1}${i >= MAX_EVENTS ? ' st-extra' : ''}${this._statusClass(e)}" data-ev="${esc(e.id)}">`
        + `<span class="st-g" style="--c:${esc(cat?.color || '#777')}" title="${esc(kind ? kind.title : cat?.title || '')}">${esc(kind ? kind.glyph : cat?.glyph || '•')}\uFE0E</span> `
        + `${this._mark(e)}<span class="st-y">${e.approx ? '≈' : ''}${esc(fmtYearShort(e.year))}</span> <span class="st-t">${esc(e.title)}</span>`
        + `${long ? ` <span class="st-long">${esc(fmtSpan(e.year, e.end, e.approx))}</span>` : ''}`
        + `${e._status === 'changed' ? ' <span class="st-tag">изменено</span>' : ''}</button>`;
    }).join('')}${rest > 0 ? this._moreHtml(`ещё ${rest}`) : ''}</div>`;
  }

  _moreHtml(label, title = '') {
    return `<button type="button" class="st-more" data-a="more" data-label="${esc(label)}" aria-expanded="false"${title ? ` title="${esc(title)}"` : ''}>${esc(label)}</button>`;
  }

  // пометки ветки: в реальной истории у всех записей статус same
  _statusClass(it) {
    return it._status && it._status !== 'same' ? ` st-${it._status}` : '';
  }

  _mark(it) {
    if (it._status === 'added') return '<span class="st-mark" title="добавлено веткой">◆</span> ';
    if (it._status === 'changed') return '<span class="st-mark" title="изменено веткой">✎\uFE0E</span> ';
    return '';
  }
}
