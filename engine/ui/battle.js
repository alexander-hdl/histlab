// Экран хода сражения: полноэкранный слой со схемой боя по фазам, как в учебнике.
// Данные — data/real/battles/*.json (формат в data/SCHEMA.md, раздел «Сражение»). Координаты местные, в км.
import { d3 } from '../lib.js';
import { esc } from './dom.js';

const PLAY_MS = 2500;
const ANIM_MS = 900;
const WIDTH = { 1: 30, 2: 44, 3: 60 }; // ширина знака отряда в пикселях
const HEIGHT = 18;

const KINDS = {
  infantry: 'пехота', cavalry: 'конница', ranged: 'стрелки', artillery: 'артиллерия', ships: 'корабли',
  chariots: 'колесницы', elephants: 'слоны', armor: 'танки', hq: 'ставка',
};
const MOVES = { attack: 'атака', move: 'переход', retreat: 'отход', rout: 'бегство' };
const TERRAIN = {
  water: 'вода', forest: 'лес', marsh: 'болото', hill: 'высота', river: 'река', road: 'дорога',
  wall: 'стена, укрепление', town: 'селение, город', camp: 'лагерь', bridge: 'мост, брод',
};
// порядок отрисовки рельефа: площади, потом линии, потом точки
const LAYER = { water: 0, marsh: 1, forest: 2, hill: 3, river: 4, road: 5, wall: 6, bridge: 7, town: 8, camp: 9 };

const yearText = (y) => (y < 0 ? `${-y} г. до н.э.` : `${y} г.`);
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches || /[?&#]still=1/.test(location.href);
const fix = (n) => Math.round(n * 10) / 10;

let cssReady = null;
function loadCss() {
  cssReady ||= new Promise((resolve) => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('../../styles/battle.css', import.meta.url).href;
    link.onload = link.onerror = () => resolve();
    document.head.append(link);
  });
  return cssReady;
}

// Значок рода войск внутри прямоугольника w×h с центром в нуле.
function glyph(kind, w, h) {
  const x = w / 2 - 1.5;
  const y = h / 2 - 1.5;
  switch (kind) {
    case 'infantry': return `<path class="bt-g" d="M${-x} ${-y}L${x} ${y}M${x} ${-y}L${-x} ${y}"/>`;
    case 'cavalry': return `<path class="bt-g" d="M${-x} ${y}L${x} ${-y}"/>`;
    case 'ranged': return '<circle class="bt-gf" r="3.4"/>';
    case 'artillery': return '<circle class="bt-g" r="5"/>';
    case 'ships': return '<path class="bt-gf" d="M-11 0H11L6 5.5H-6ZM-.8 -6.5H.8V0H-.8ZM1.5 -5.5L7 -1.5H1.5Z"/>';
    case 'chariots': return '<g class="bt-g"><circle cx="-6" cy="2" r="4"/><circle cx="6" cy="2" r="4"/><path d="M-6 2H6M0 2V-6"/></g>';
    case 'elephants': return '<path class="bt-gf" d="M-8 6V-1Q-8 -6 -2 -6H2Q5 -6 6.5 -4.5Q10 -4 10 0V4Q10 6.5 7.5 6V4.5H8.5V0.5L6 0V6H3V2H-3V6Z"/>';
    case 'armor': return `<rect class="bt-g" x="${-Math.min(x - 3, 13)}" y="-4.5" width="${2 * Math.min(x - 3, 13)}" height="9" rx="4.5"/>`;
    case 'hq': return '<path class="bt-gf" d="M-5 -7H-3.4V7H-5ZM-3.4 -7L8 -3.5L-3.4 0Z"/>';
    default: return '';
  }
}

function clashMark(x, y) {
  const pts = [];
  for (let i = 0; i < 16; i++) {
    const r = i % 2 ? 5 : (i % 4 ? 9 : 12);
    const a = (i * Math.PI) / 8;
    pts.push(`${fix(x + r * Math.sin(a))},${fix(y - r * Math.cos(a))}`);
  }
  return `<polygon class="bt-clash" points="${pts.join(' ')}"/>`;
}

const crossMark = (r) => `<path class="bt-cross-under" d="M${-r} ${-r}L${r} ${r}M${r} ${-r}L${-r} ${r}"/><path class="bt-cross" d="M${-r} ${-r}L${r} ${r}M${r} ${-r}L${-r} ${r}"/>`;

// Точка и направление на ломаной на доле f её длины.
function along(pts, f) {
  const seg = pts.slice(1).map((p, i) => Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]));
  let rest = f * d3.sum(seg);
  for (let i = 0; i < seg.length; i++) {
    if (rest <= seg[i] || i === seg.length - 1) {
      const t = seg[i] ? Math.min(1, rest / seg[i]) : 0;
      const [a, b] = [pts[i], pts[i + 1]];
      return { x: a[0] + (b[0] - a[0]) * t, y: a[1] + (b[1] - a[1]) * t, angle: Math.atan2(b[1] - a[1], b[0] - a[0]) };
    }
    rest -= seg[i];
  }
  return { x: pts[0][0], y: pts[0][1], angle: 0 };
}

const overlap = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) * Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const boxAt = (cx, cy, w, h) => [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
// габарит знака, повёрнутого на deg градусов
function turned(w, h, deg) {
  const c = Math.abs(Math.cos((deg * Math.PI) / 180));
  const s = Math.abs(Math.sin((deg * Math.PI) / 180));
  return [w * c + h * s, w * s + h * c];
}

let ruler = null;
function textWidth(text, font) {
  ruler ||= document.createElement('canvas').getContext('2d');
  ruler.font = font;
  return ruler.measureText(text).width;
}

// длинное название — в две строки
function wrap(name) {
  if (name.length <= 17 || !name.includes(' ')) return [name];
  const words = name.split(' ');
  let best = null;
  for (let i = 1; i < words.length; i++) {
    const two = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
    const len = Math.max(two[0].length, two[1].length);
    if (!best || len < best.len) best = { len, two };
  }
  return best.two;
}

export class BattleView {
  constructor(ctx) {
    this.ctx = ctx;
    this.onChange = null;
    this.root = null;
    this.battle = null;
    this.phase = 0;
    this.fromList = false;
    this._id = null;
    this._token = 0;
    this._cache = new Map();
    this._onKey = (e) => this._key(e);
    ctx.onWorld?.(() => this._worldChanged()); // ветку поправили или переключили режим при открытом экране
  }

  get current() { return this._id; }

  // ---------- открытие и закрытие ----------

  async list(error = '') {
    const token = ++this._token;
    await loadCss();
    if (token !== this._token) return;
    this._mount();
    this._stop();
    this.battle = null;
    this.fromList = false;
    this.root.classList.add('bt-is-list');
    this.$('.bt-title').textContent = 'Сражения';
    this.$('.bt-sub').textContent = 'Схемы хода боя по фазам';
    this.$('[data-a="back"]').hidden = true;
    this.$('.bt-branch').hidden = true;
    this.$('[data-a="toggle"]').hidden = true;
    this._renderList(error);
    this.$('.bt-list').scrollTop = 0;
    this.root.focus();
    this._setId(null);
  }

  // Список берётся из мира с учётом ветки и режима, поэтому читается заново при каждом показе.
  _renderList(error = '') {
    const items = [...(this.ctx.battles || [])].sort((a, b) => a.year - b.year);
    this.$('.bt-list').innerHTML = `${error ? `<p class="bt-error">${esc(error)}</p>` : ''}${items.length ? `<ul>${items.map((b) => {
      const reg = this.ctx.regionById?.[b.region];
      const gone = b._status === 'removed';
      return `<li><button type="button" class="bt-item${gone ? ' bt-gone' : ''}" data-id="${esc(b.id)}" style="--sc:${esc(reg?.color || 'var(--muted)')}">
        <span class="bt-year">${esc(yearText(b.year))}</span>
        <span class="bt-item-main"><b>${esc(b.title)}</b><small>${esc([b.place, b.war].filter(Boolean).join(' · '))}</small>${gone ? '<small class="bt-gone-note">в ветке не состоялось</small>' : ''}</span>
        <span class="bt-item-sides">${esc((b.sides || []).join(' — '))}</span>
      </button></li>`;
    }).join('')}</ul>` : '<p class="bt-empty">Схем сражений пока нет.</p>'}`;
  }

  // Что ветка говорит об открытой схеме, и кнопка отменить или вернуть сражение.
  _branchBar() {
    const note = this.$('.bt-branch');
    const btn = this.$('[data-a="toggle"]');
    const { state } = this.ctx.store || {};
    const on = !!this.ctx.branch?.() && state.viewMode !== 'real';
    const b = on ? this.ctx.world().battles.find((x) => x.id === this._id) : null;
    const lines = [];
    if (b) {
      if (b._eventChanged) lines.push('В этой ветке событие изменено; схема показывает реальный ход.');
      if (b._inherited) lines.push('В этой ветке сражение отменено вместе с событием; схема показывает реальный ход.');
      else if (b._status === 'removed') lines.push('В этой ветке сражение отменено; схема показывает реальный ход.');
    }
    note.textContent = lines.join(' ');
    note.hidden = !lines.length;
    btn.hidden = !b || b._inherited;
    if (b) btn.textContent = b._status === 'removed' ? 'Вернуть в ветку' : 'Отменить в ветке';
  }

  _worldChanged() {
    if (!this.root) return;
    if (this.battle) this._branchBar();
    else if (this.root.classList.contains('bt-is-list')) this._renderList();
  }

  async open(id) {
    if (this.root && this._id === id) return;
    const entry = (this.ctx.battles || []).find((b) => b.id === id);
    if (!entry) { await this.list(); return; }
    const token = ++this._token;
    let data = this._cache.get(id);
    try {
      const [, loaded] = await Promise.all([loadCss(), data || fetch(`${this.ctx.packBase}battles/${entry.file}`).then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json();
      })]);
      data = loaded;
    } catch (e) {
      console.warn('Не удалось загрузить сражение', id, e);
      if (token === this._token) await this.list(`Не удалось загрузить схему «${entry.title}».`);
      return;
    }
    if (token !== this._token) return;
    this._cache.set(id, data);
    this._mount();
    this._stop();
    this._show(data);
    this._setId(id);
    this._branchBar();
  }

  close() {
    this._token++;
    if (!this.root) return;
    this._stop();
    this._cancelAnim();
    this._ro.disconnect();
    window.removeEventListener('keydown', this._onKey, true);
    window.removeEventListener('keyup', this._onKey, true);
    this.root.remove();
    this.root = null;
    this.battle = null;
    this.fromList = false;
    this._focusBack?.focus?.();
    this._setId(null);
  }

  _setId(id) {
    if (this._id === id) return;
    this._id = id;
    this.onChange?.(id);
  }

  $(sel) { return this.root.querySelector(sel); }

  _mount() {
    if (this.root) return;
    this._focusBack = document.activeElement;
    const root = document.createElement('div');
    root.className = 'bt-root';
    root.tabIndex = -1;
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Ход сражения');
    root.innerHTML = `
      <header class="bt-head">
        <div class="bt-titles"><h2 class="bt-title"></h2><p class="bt-sub"></p></div>
        <div class="bt-head-btns">
          <button type="button" class="btn" data-a="toggle" hidden></button>
          <button type="button" class="btn" data-a="back">← К списку сражений</button>
          <button type="button" class="btn" data-a="close">✕ Закрыть</button>
        </div>
      </header>
      <p class="bt-branch" hidden></p>
      <div class="bt-body">
        <div class="bt-stage">
          <div class="bt-canvas"><svg class="bt-svg" role="img"></svg></div>
          <div class="bt-controls">
            <button type="button" class="btn" data-a="prev" title="Предыдущая фаза (←)" aria-label="Предыдущая фаза">◀</button>
            <button type="button" class="btn bt-play" data-a="play"></button>
            <button type="button" class="btn" data-a="next" title="Следующая фаза (→)" aria-label="Следующая фаза">▶</button>
            <span class="bt-dots"></span>
            <span class="bt-count"></span>
          </div>
        </div>
        <aside class="bt-side"></aside>
      </div>
      <div class="bt-list"></div>`;
    root.addEventListener('click', (e) => {
      const t = e.target.closest('[data-a],[data-id],[data-phase]');
      if (!t) return;
      if (t.dataset.id) { this.open(t.dataset.id).then(() => { this.fromList = true; }); return; }
      if (t.dataset.phase != null) { this._stop(); this.go(Number(t.dataset.phase)); return; }
      const a = t.dataset.a;
      if (a === 'close') this.close();
      else if (a === 'back') this.list();
      else if (a === 'play') this._toggle();
      else if (a === 'toggle') {
        const b = this.ctx.world().battles.find((x) => x.id === this._id);
        if (b) this.ctx.act(b._status === 'removed' ? 'restore' : 'remove', b.id);
      }
      else { this._stop(); this.go(this.phase + (a === 'next' ? 1 : -1)); }
    });
    document.body.append(root);
    this.root = root;
    window.addEventListener('keydown', this._onKey, true);
    window.addEventListener('keyup', this._onKey, true);
    this._size = '';
    this._ro = new ResizeObserver(() => {
      if (!this.battle) return;
      const el = this.$('.bt-canvas');
      if (`${el.clientWidth}x${el.clientHeight}` !== this._size) this._draw();
    });
    this._ro.observe(root.querySelector('.bt-canvas'));
  }

  // Пока слой открыт, клавиши не доходят до приложения.
  _key(e) {
    if (document.querySelector('dialog[open]')) return; // поверх схемы открыт диалог — клавиши его
    e.stopPropagation();
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const down = e.type === 'keydown';
    if (e.key === 'Escape') {
      e.preventDefault();
      if (!down) return;
      if (this.battle && this.fromList) this.list(); else this.close();
    } else if (this.battle && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
      e.preventDefault();
      if (down) { this._stop(); this.go(this.phase + (e.key === 'ArrowRight' ? 1 : -1)); }
    } else if (this.battle && e.key === ' ') {
      e.preventDefault();
      if (down && !e.repeat) this._toggle();
    }
  }

  // ---------- воспроизведение ----------

  _toggle() {
    if (this._timer) { this._stop(); return; }
    if (this.phase >= this.battle.phases.length - 1) this.go(0);
    this._timer = setInterval(() => {
      this.go(this.phase + 1);
      if (this.phase >= this.battle.phases.length - 1) this._stop();
    }, PLAY_MS);
    this._playButton();
  }

  _stop() {
    clearInterval(this._timer);
    this._timer = null;
    if (this.root) this._playButton();
  }

  _playButton() {
    const b = this.$('.bt-play');
    b.textContent = this._timer ? '❚❚' : '⏵';
    b.classList.toggle('bt-on', !!this._timer);
    b.title = this._timer ? 'Пауза (пробел)' : 'Воспроизвести (пробел)';
    b.setAttribute('aria-label', b.title);
  }

  // ---------- экран сражения ----------

  _show(b) {
    this.battle = b;
    this.phase = 0;
    this.sides = Object.fromEntries(b.sides.map((s) => [s.id, s]));
    this._states = this._makeStates(b);
    this.root.classList.remove('bt-is-list');
    this.$('.bt-title').textContent = b.title;
    this.$('.bt-sub').textContent = [b.date || yearText(b.year), b.place, b.war].filter(Boolean).join(' · ');
    this.$('[data-a="back"]').hidden = false;
    this.$('.bt-dots').innerHTML = b.phases.map((p, i) => `<button type="button" class="bt-dot" data-phase="${i}" title="${esc(`${i + 1}. ${p.title}`)}" aria-label="Фаза ${i + 1}"></button>`).join('');
    this.$('.bt-svg').setAttribute('aria-label', `Схема: ${b.title}`);
    this._side();
    this._playButton();
    this._draw();
    this._marks();
    this.$('.bt-body').scrollTop = 0;
    this.root.focus();
  }

  // Положение каждого отряда в конце каждой фазы: null — ещё не появился или уже выбыл.
  _makeStates(b) {
    const last = {};
    const gone = new Set();
    return b.phases.map((p) => {
      Object.assign(last, p.at || {});
      const now = {};
      for (const u of b.units) {
        const at = last[u.id];
        const out = (p.out || []).includes(u.id);
        now[u.id] = at && !gone.has(u.id) ? { x: at[0], y: at[1], dir: at[2] || 0, out } : null;
      }
      for (const id of p.out || []) gone.add(id);
      return now;
    });
  }

  _side() {
    const b = this.battle;
    const sides = b.sides.map((s) => `<li style="--sc:${esc(s.color)}"><i class="bt-swatch"></i><div><b>${esc(s.name)}</b>
      ${s.leader ? `<span>${esc(s.leader)}</span>` : ''}${s.strength ? `<span class="bt-muted">${esc(s.strength)}</span>` : ''}</div></li>`).join('');
    const phases = b.phases.map((p, i) => `<li><button type="button" class="bt-phase" data-phase="${i}">
      <span class="bt-num">${i + 1}</span><span class="bt-phase-main">${p.when ? `<small>${esc(p.when)}</small>` : ''}<b>${esc(p.title)}</b></span></button>
      <p class="bt-phase-text">${esc(p.text)}</p></li>`).join('');
    this.$('.bt-side').innerHTML = `
      <ul class="bt-sides">${sides}</ul>
      <ol class="bt-phases">${phases}</ol>
      <div class="bt-result">
        <h3>Итог</h3><p>${esc(b.outcome)}</p>
        ${b.losses ? `<h3>Потери</h3><p>${esc(b.losses)}</p>` : ''}
        <p class="bt-note">${esc(b.note)}</p>
        <p class="bt-warn">Схема условная: расположение и расстояния приблизительны</p>
      </div>
      <div class="bt-legend"><h3>Условные знаки</h3>${this._legend()}</div>`;
    this.$('.bt-side').scrollTop = 0;
  }

  _legend() {
    const b = this.battle;
    const icon = (body) => `<svg width="34" height="22" viewBox="-17 -11 34 22" aria-hidden="true">${body}</svg>`;
    const row = (body, label) => `<li>${icon(body)}<span>${esc(label)}</span></li>`;
    const rows = [];
    for (const k of Object.keys(KINDS)) {
      if (!b.units.some((u) => u.kind === k)) continue;
      rows.push(row(`<rect class="bt-lg-box" x="-15" y="-9" width="30" height="18"/><g class="bt-lg-glyph">${glyph(k, 30, 18)}</g>`, KINDS[k]));
    }
    for (const k of Object.keys(MOVES)) {
      if (!b.phases.some((p) => (p.moves || []).some((m) => m.kind === k))) continue;
      rows.push(row(`<path class="bt-arrow bt-a-${k} bt-lg-line" d="M-15 0H7"/><path class="bt-head-a bt-lg-fill" d="M16 0L6 -6V6Z"/>`, MOVES[k]));
    }
    if (b.phases.some((p) => p.clash?.length)) rows.push(row(`<g transform="scale(.8)">${clashMark(0, 0)}</g>`, 'схватка'));
    if (b.phases.some((p) => p.out?.length)) rows.push(row(crossMark(7), 'отряд выбыл'));
    const t = {
      water: '<rect class="bt-t-water" x="-14" y="-8" width="28" height="16"/>',
      forest: '<rect class="bt-t-forest" x="-14" y="-8" width="28" height="16"/><g class="bt-t-tree"><circle cx="-6" cy="0" r="4"/><circle cx="5" cy="-2" r="4"/></g>',
      marsh: '<path class="bt-t-reed" d="M-11 4H-1M-9 4V-1M-6 4V-3M-3 4V-1M2 0H12M4 0V-5M7 0V-7M10 0V-5"/>',
      hill: '<ellipse class="bt-t-hill" rx="14" ry="9"/><ellipse class="bt-t-hill" rx="7" ry="4.5"/>',
      river: '<path class="bt-t-river" d="M-15 3Q-7 -7 0 0T15 -3"/>',
      road: '<path class="bt-t-road" d="M-15 0H15"/>',
      wall: '<path class="bt-t-wall" d="M-15 0H15"/><path class="bt-t-merlon" d="M-15 -3.5H15"/>',
      town: '<path class="bt-t-town" d="M-7 -1H-1V6H-7ZM1 -6H7V6H1Z"/>',
      camp: '<rect class="bt-t-camp" x="-11" y="-8" width="22" height="16"/>',
      bridge: '<path class="bt-t-bridge" d="M-11 -7L-7 -4H7L11 -7M-11 7L-7 4H7L11 7"/>',
    };
    for (const k of Object.keys(TERRAIN)) {
      if ((b.terrain || []).some((x) => x.type === k)) rows.push(row(t[k], TERRAIN[k]));
    }
    return `<ul>${rows.join('')}</ul>`;
  }

  // Отметить текущую фазу в колонке и на точках.
  _marks() {
    const n = this.battle.phases.length;
    this.root.querySelectorAll('.bt-phases li').forEach((li, i) => {
      li.classList.toggle('bt-cur', i === this.phase);
      li.firstElementChild.setAttribute('aria-current', i === this.phase ? 'step' : 'false');
    });
    this.root.querySelectorAll('.bt-dot').forEach((d, i) => d.classList.toggle('bt-cur', i === this.phase));
    this.$('[data-a="prev"]').disabled = this.phase === 0;
    this.$('[data-a="next"]').disabled = this.phase === n - 1;
    this.$('.bt-count').textContent = `Фаза ${this.phase + 1} из ${n}`;
    // прокручиваем только саму колонку, не страницу
    const side = this.$('.bt-side');
    const li = side.querySelector('li.bt-cur');
    if (li && side.scrollHeight > side.clientHeight) {
      const s = side.getBoundingClientRect();
      const r = li.getBoundingClientRect();
      if (r.bottom > s.bottom) side.scrollTop += Math.min(r.bottom - s.bottom + 8, r.top - s.top);
      else if (r.top < s.top) side.scrollTop -= s.top - r.top + 8;
    }
  }

  go(i) {
    if (!this.battle) return;
    const next = Math.max(0, Math.min(this.battle.phases.length - 1, i));
    if (next === this.phase) return;
    const prev = this.phase;
    this.phase = next;
    this._marks();
    this._transition(prev);
  }

  // ---------- схема ----------

  _draw() {
    this._cancelAnim();
    const el = this.$('.bt-canvas');
    const W = el.clientWidth;
    const H = el.clientHeight;
    this._size = `${W}x${H}`;
    if (W < 40 || H < 40) return;
    const [x0, y0, x1, y1] = this.battle.field;
    const k = Math.min((W - 2) / (x1 - x0), (H - 2) / (y1 - y0));
    const w = (x1 - x0) * k;
    const h = (y1 - y0) * k;
    const ox = (W - w) / 2;
    const oy = (H - h) / 2;
    this.geo = { k, box: [ox, oy, ox + w, oy + h], p: ([x, y]) => [ox + (x - x0) * k, oy + (y1 - y) * k] };

    const svg = this.$('.bt-svg');
    svg.setAttribute('viewBox', `0 0 ${W} ${H}`);
    const rect = `x="${fix(ox)}" y="${fix(oy)}" width="${fix(w)}" height="${fix(h)}"`;
    const coast = this._coast();
    svg.innerHTML = `
      <defs>
        <clipPath id="bt-clip"><rect ${rect}/></clipPath>
        <pattern id="bt-forest" width="22" height="20" patternUnits="userSpaceOnUse"><g class="bt-t-tree"><circle cx="6" cy="6" r="4"/><circle cx="17" cy="15" r="4"/></g></pattern>
        <pattern id="bt-marsh" width="26" height="20" patternUnits="userSpaceOnUse"><path class="bt-t-reed" d="M3 9H13M5 9V5M8 9V3M11 9V5M16 19H24M18 19V15M21 19V13"/></pattern>
      </defs>
      <rect class="${coast ? 'bt-t-water' : 'bt-ground'}" ${rect}/>
      <g clip-path="url(#bt-clip)">${coast}${this._terrain()}</g>
      <rect class="bt-frame" ${rect}/>
      <g class="bt-l-arrows"></g><g class="bt-l-units"></g><g class="bt-l-over"></g>
      ${this._furniture()}
      <g class="bt-l-labels"></g><g class="bt-l-tip"></g>`;

    const layer = svg.querySelector('.bt-l-units');
    this.signs = {};
    for (const u of this.battle.units) {
      const uw = WIDTH[u.size] || WIDTH[2];
      const color = this.sides[u.side]?.color || '#777';
      const g = document.createElementNS('http://www.w3.org/2000/svg', 'g');
      g.setAttribute('class', `bt-unit${d3.hsl(color).l > 0.62 ? ' bt-light' : ''}`);
      g.setAttribute('data-unit', u.id);
      g.style.setProperty('--sc', color);
      g.innerHTML = `<g class="bt-turn"><rect class="bt-box" x="${-uw / 2}" y="${-HEIGHT / 2}" width="${uw}" height="${HEIGHT}" rx="1.5"/>
        ${glyph(u.kind, uw, HEIGHT)}<path class="bt-front" d="M${-uw / 2} ${-HEIGHT / 2 - 3}H${uw / 2}"/></g><g class="bt-outmark">${crossMark(11)}</g>`;
      g.addEventListener('pointerenter', () => this._tip(u));
      g.addEventListener('pointerleave', () => this._tip(null));
      layer.append(g);
      this.signs[u.id] = { g, turn: g.firstElementChild, w: uw, unit: u, pos: null };
    }
    this._settle();
    this._arrows();
    this._labels();
  }

  // Настоящая береговая линия для больших полей: местная равнопромежуточная проекция вокруг lon/lat.
  _coast() {
    const b = this.battle;
    const land = this.ctx.land;
    const [x0, y0, x1, y1] = b.field;
    if (!land || x1 - x0 < 150) return '';
    const kx = 111.32 * Math.cos((b.lat * Math.PI) / 180);
    const ky = 110.57;
    const wrapLon = (d) => ((((d + 180) % 360) + 360) % 360) - 180;
    const geoms = land.type === 'FeatureCollection' ? land.features.map((f) => f.geometry) : [land.geometry || land];
    const out = [];
    for (const g of geoms) {
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      for (const poly of polys) {
        let d = '';
        for (const ring of poly) {
          let lon = wrapLon(ring[0][0] - b.lon);
          const pts = ring.map((c, i) => {
            if (i) lon += wrapLon(c[0] - ring[i - 1][0]);
            return [lon * kx, (c[1] - b.lat) * ky];
          });
          const [ax, bx] = d3.extent(pts, (p) => p[0]);
          const [ay, by] = d3.extent(pts, (p) => p[1]);
          if (bx < x0 || ax > x1 || by < y0 || ay > y1) continue;
          d += `M${pts.map((p) => this.geo.p(p).map(fix).join(' ')).join('L')}Z`;
        }
        if (d) out.push(`<path class="bt-coast" d="${d}"/>`);
      }
    }
    return out.join('');
  }

  _terrain() {
    const { p, k } = this.geo;
    const curve = d3.line().curve(d3.curveCatmullRom.alpha(0.5));
    const list = [...(this.battle.terrain || [])].sort((a, b) => LAYER[a.type] - LAYER[b.type]);
    return list.map((t) => {
      if (t.line) {
        const pts = t.line.map(p);
        if (t.type === 'wall') {
          const d = `M${pts.map((q) => q.map(fix).join(' ')).join('L')}`;
          return `<path class="bt-t-wall" d="${d}"/><path class="bt-t-merlon" d="${d}" transform="translate(0,-3.5)"/>`;
        }
        return `<path class="bt-t-${t.type}" d="${curve(pts)}"/>`;
      }
      if (t.poly) {
        const d = d3.line().curve(d3.curveCatmullRomClosed.alpha(0.7))(t.poly.map(p));
        // море не скругляем: его края должны доходить до рамки
        const sharp = `M${t.poly.map((q) => p(q).map(fix).join(' ')).join('L')}Z`;
        if (t.type === 'water') return `<path class="bt-t-water bt-shore" d="${sharp}"/>`;
        return `<path class="bt-t-${t.type}" d="${d}"/><path fill="url(#bt-${t.type})" d="${d}"/>`;
      }
      const [x, y] = p(t.at);
      if (t.type === 'hill') {
        const r = t.r * k;
        return `<g transform="translate(${fix(x)},${fix(y)})">${[1, 0.66, 0.34].map((f) => `<ellipse class="bt-t-hill" rx="${fix(r * f)}" ry="${fix(r * f * 0.82)}"/>`).join('')}</g>`;
      }
      if (t.type === 'town') return `<path class="bt-t-town" transform="translate(${fix(x)},${fix(y)})" d="M-9 -2H-2V7H-9ZM0 -8H8V7H0Z"/>`;
      if (t.type === 'camp') {
        const c = this.sides[t.side]?.color;
        return `<g transform="translate(${fix(x)},${fix(y)})" ${c ? `style="--sc:${esc(c)}"` : ''}><rect class="bt-t-camp" x="-16" y="-12" width="32" height="24"/><path class="bt-t-tent" d="M-8 6L0 -6L8 6Z"/></g>`;
      }
      return `<path class="bt-t-bridge" transform="translate(${fix(x)},${fix(y)})" d="M-11 -8L-7 -5H7L11 -8M-11 8L-7 5H7L11 8"/>`;
    }).join('');
  }

  // Масштабная линейка и стрелка «север».
  _furniture() {
    const { k, box } = this.geo;
    const [fx0, , fx1] = this.battle.field;
    const target = (fx1 - fx0) / 5;
    const base = 10 ** Math.floor(Math.log10(target));
    const km = base * ([5, 2, 1].find((m) => m * base <= target) || 1);
    const len = km * k;
    const sx = box[0] + 12;
    const sy = box[3] - 14;
    const nx = box[2] - 20;
    const ny = box[1] + 14;
    this._reserved = [[sx - 6, sy - 24, sx + len + 16, box[3]], [nx - 14, ny - 8, nx + 14, ny + 44]];
    return `<g class="bt-scale"><rect class="bt-plate" x="${sx - 6}" y="${sy - 20}" width="${fix(len + 14)}" height="28" rx="4"/>
        <path d="M${sx} ${sy - 4}V${sy + 2}H${fix(sx + len)}V${sy - 4}"/><text x="${fix(sx + len / 2)}" y="${sy - 6}">${String(km).replace('.', ',')} км</text></g>
      <g class="bt-north" transform="translate(${fix(nx)},${fix(ny)})"><rect class="bt-plate" x="-12" y="-7" width="24" height="49" rx="4"/>
        <path d="M0 -2L7 20L0 15L-7 20Z"/><text y="37">С</text></g>`;
  }

  _place(s, x, y, dir) {
    s.pos = { x, y, dir };
    const [px, py] = this.geo.p([x, y]);
    s.g.setAttribute('transform', `translate(${fix(px)},${fix(py)})`);
    s.turn.setAttribute('transform', `rotate(${fix(dir)})`);
  }

  // Расставить отряды по текущей фазе без движения.
  _settle() {
    const now = this._states[this.phase];
    for (const [id, s] of Object.entries(this.signs)) {
      const st = now[id];
      s.g.style.display = st ? '' : 'none';
      s.g.style.opacity = '';
      s.g.classList.toggle('bt-out', !!st?.out);
      if (st) this._place(s, st.x, st.y, st.dir);
      else s.pos = null;
    }
  }

  // Путь отряда между фазами: по стрелке фазы, если она ведёт куда нужно, иначе по прямой.
  _route(id, prev, from, to) {
    const forward = this.phase === prev + 1;
    const back = this.phase === prev - 1;
    if (forward || back) {
      const moves = (this.battle.phases[forward ? this.phase : prev].moves || []).filter((m) => m.unit === id);
      const end = forward ? to : from;
      const m = moves.reverse().find((mv) => Math.hypot(mv.path.at(-1)[0] - end.x, mv.path.at(-1)[1] - end.y) <= 0.35 * Math.max(1, (this.battle.field[2] - this.battle.field[0]) / 20));
      if (m) {
        const path = forward ? [...m.path] : [...m.path].reverse();
        return [[from.x, from.y], ...path.slice(1, -1), [to.x, to.y]];
      }
    }
    return [[from.x, from.y], [to.x, to.y]];
  }

  _cancelAnim() {
    cancelAnimationFrame(this._raf);
    clearTimeout(this._fallback);
  }

  _transition(prev) {
    if (!this.signs) return;
    this._cancelAnim();
    this._tip(null);
    const finish = () => {
      this._cancelAnim();
      this._settle();
      this._labels();
    };
    this._arrows();
    if (still()) { finish(); return; }
    this.$('.bt-l-labels').innerHTML = '';
    const now = this._states[this.phase];
    const jobs = [];
    for (const [id, s] of Object.entries(this.signs)) {
      const to = now[id];
      if (!to) { s.g.style.display = 'none'; s.pos = null; continue; }
      let from = s.pos;
      let fade = false;
      if (!from) {
        // подкрепление: идёт по своей стрелке или просто проявляется
        const m = (this.battle.phases[this.phase].moves || []).find((mv) => mv.unit === id);
        from = m ? { x: m.path[0][0], y: m.path[0][1], dir: to.dir } : to;
        fade = true;
      }
      s.g.style.display = '';
      s.g.classList.toggle('bt-out', false);
      this._place(s, from.x, from.y, from.dir);
      jobs.push({ s, from, to, fade, path: this._route(id, prev, from, to), turn: ((((to.dir - from.dir) % 360) + 540) % 360) - 180 });
    }
    const t0 = performance.now();
    const step = (t) => {
      const u = Math.max(0, Math.min(1, (t - t0) / ANIM_MS));
      const e = d3.easeCubicInOut(u);
      for (const j of jobs) {
        const q = along(j.path, e);
        this._place(j.s, q.x, q.y, j.from.dir + j.turn * e);
        if (j.fade) j.s.g.style.opacity = e;
      }
      if (u < 1) this._raf = requestAnimationFrame(step);
      else finish();
    };
    this._raf = requestAnimationFrame(step);
    this._fallback = setTimeout(finish, ANIM_MS + 200); // на случай, если кадры не идут (скрытая вкладка)
  }

  // Стрелки манёвров и места схваток текущей фазы.
  _arrows() {
    const svg = this.$('.bt-svg');
    const layer = svg.querySelector('.bt-l-arrows');
    const over = svg.querySelector('.bt-l-over');
    const phase = this.battle.phases[this.phase];
    const now = this._states[this.phase];
    const curve = d3.line().curve(d3.curveCatmullRom.alpha(0.5));
    const { p } = this.geo;
    layer.innerHTML = '';
    over.innerHTML = '';
    this._soft = [];
    const probe = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    layer.append(probe);
    let html = '';
    let top = '';
    for (const m of phase.moves || []) {
      const unit = this.signs[m.unit];
      if (!unit || !m.path?.length) continue;
      probe.setAttribute('d', curve(m.path.map(p)));
      const total = probe.getTotalLength();
      if (total < 4) continue;
      // стрелка не должна прятаться под знаками: обрезаем концы у тех знаков, в которые они упираются
      const inside = (q, st, w) => {
        const [cx, cy] = p([st.x, st.y]);
        const a = (-st.dir * Math.PI) / 180;
        const dx = q.x - cx;
        const dy = q.y - cy;
        return Math.abs(dx * Math.cos(a) - dy * Math.sin(a)) < w / 2 + 3 && Math.abs(dx * Math.sin(a) + dy * Math.cos(a)) < HEIGHT / 2 + 5;
      };
      const st = now[m.unit];
      let a = 0;
      let b = total;
      if (st) {
        while (b > 0 && inside(probe.getPointAtLength(b), st, unit.w)) b -= 2;
        while (a < b && inside(probe.getPointAtLength(a), st, unit.w)) a += 2;
      }
      let above = false;
      if (b - a < 16) { a = 0; b = total; above = true; }
      const headLen = Math.min(m.kind === 'attack' ? 14 : 11, (b - a) * 0.6);
      const stem = Math.max(a, b - headLen * 0.8);
      const n = Math.max(2, Math.ceil((stem - a) / 4));
      const pts = d3.range(n + 1).map((i) => probe.getPointAtLength(a + ((stem - a) * i) / n));
      const tip = probe.getPointAtLength(b);
      const tail = probe.getPointAtLength(Math.max(0, b - headLen));
      const ang = Math.atan2(tip.y - tail.y, tip.x - tail.x);
      const wing = headLen * 0.55;
      const bx = tip.x - headLen * Math.cos(ang);
      const by = tip.y - headLen * Math.sin(ang);
      const d = `M${pts.map((q) => `${fix(q.x)} ${fix(q.y)}`).join('L')}`;
      const head = `M${fix(tip.x)} ${fix(tip.y)}L${fix(bx - wing * Math.sin(ang))} ${fix(by + wing * Math.cos(ang))}L${fix(bx + wing * Math.sin(ang))} ${fix(by - wing * Math.cos(ang))}Z`;
      const color = this.sides[unit.unit.side]?.color || '#777';
      const one = `<g class="bt-move" style="--sc:${esc(color)}"><path class="bt-arrow bt-a-${m.kind}" d="${d}"/><path class="bt-head-a" d="${head}"/></g>`;
      if (above) top += one; else html += one;
      for (let s = a; s <= b; s += 10) {
        const q = probe.getPointAtLength(s);
        this._soft.push(boxAt(q.x, q.y, 7, 7));
      }
    }
    layer.innerHTML = html;
    over.innerHTML = top + (phase.clash || []).map((c) => clashMark(...p(c))).join('');
  }

  // Подписи: сначала рельеф, потом отряды; отряду без свободного места подпись не ставится (есть подсказка).
  _labels() {
    const layer = this.$('.bt-l-labels');
    if (!layer || !this.geo) return;
    const { p, box } = this.geo;
    const now = this._states[this.phase];
    const sans = getComputedStyle(this.root).getPropertyValue('--sans') || 'sans-serif';
    const hard = [...this._reserved];
    for (const [id, s] of Object.entries(this.signs)) {
      const st = now[id];
      if (!st) continue;
      const [x, y] = p([st.x, st.y]);
      hard.push(boxAt(x, y, ...turned(s.w, HEIGHT + 4, st.dir)));
    }
    for (const c of this.battle.phases[this.phase].clash || []) hard.push(boxAt(...p(c), 20, 20));
    for (const t of this.battle.terrain || []) {
      if (t.at && t.type !== 'hill') hard.push(boxAt(...p(t.at), 24, 18));
    }

    const cost = (b) => {
      const area = (b[2] - b[0]) * (b[3] - b[1]);
      const outside = area - overlap(b, box);
      return { hard: d3.sum(hard, (o) => overlap(b, o)) + outside * 3, soft: d3.sum(this._soft, (o) => overlap(b, o)) };
    };
    // из кандидатов берём свободный и меньше всего задевающий стрелки
    const pick = (cands, must) => {
      let best = null;
      for (const c of cands) {
        const v = cost(c.box);
        const score = v.hard * 100 + v.soft;
        if (!best || score < best.score) best = { ...c, score, hard: v.hard };
        if (!score) break;
      }
      return best && (must || best.hard < 8) ? best : null;
    };
    const out = [];

    for (const t of this.battle.terrain || []) {
      if (!t.name) continue;
      const w = textWidth(t.name, `italic 12px ${sans}`) + 4;
      const cands = [];
      if (t.line) {
        const pts = t.line.map(p);
        for (const f of [0.5, 0.3, 0.7, 0.15, 0.85]) {
          for (const off of [-11, 13]) {
            const q = along(pts, f);
            let a = q.angle;
            if (a > Math.PI / 2) a -= Math.PI;
            if (a < -Math.PI / 2) a += Math.PI;
            const x = q.x - off * Math.sin(a);
            const y = q.y + off * Math.cos(a);
            const deg = (a * 180) / Math.PI;
            cands.push({ x, y, deg, box: boxAt(x, y, ...turned(w, 14, deg)) });
          }
        }
      } else {
        let c;
        let r = 14;
        if (t.poly) c = [d3.mean(t.poly, (q) => q[0]), d3.mean(t.poly, (q) => q[1])];
        else c = t.at;
        const [cx, cy] = p(c);
        if (t.type === 'hill') r = t.r * this.geo.k * 0.82 + 8;
        if (t.type === 'camp') r = 21;
        const spots = t.poly ? [[0, 0], [0, -18], [0, 18], [-40, 0], [40, 0]] : [[0, r], [0, -r], [w / 2 + 18, 0], [-w / 2 - 18, 0], [0, r + 14], [0, -r - 14]];
        for (const [dx, dy] of spots) {
          // подпись не выходит за рамку поля
          const x = Math.max(box[0] + w / 2 + 2, Math.min(box[2] - w / 2 - 2, cx + dx));
          const y = Math.max(box[1] + 9, Math.min(box[3] - 9, cy + dy));
          cands.push({ x, y, deg: 0, box: boxAt(x, y, w, 14) });
        }
      }
      const b = pick(cands, true);
      hard.push(b.box);
      out.push(`<text class="bt-lt bt-lt-${t.type}" transform="translate(${fix(b.x)},${fix(b.y)}) rotate(${fix(b.deg)})" dy=".34em">${esc(t.name)}</text>`);
    }

    // сперва крупные отряды
    const units = Object.entries(this.signs).filter(([id]) => now[id] && !now[id].out).sort((a, b) => b[1].w - a[1].w);
    for (const [id, s] of units) {
      const st = now[id];
      const lines = wrap(s.unit.name);
      const w = Math.max(...lines.map((l) => textWidth(l, `600 12px ${sans}`))) + 4;
      const h = lines.length * 13 + 1;
      const [x, y] = p([st.x, st.y]);
      const [uw, uh] = turned(s.w, HEIGHT + 4, st.dir);
      const dy = uh / 2 + h / 2 + 2;
      const dx = uw / 2 + w / 2 + 3;
      // подпись по возможности с тыльной стороны отряда
      const rear = Math.cos((st.dir * Math.PI) / 180) >= 0 ? 1 : -1;
      const spots = [[0, dy * rear], [dx, 0], [-dx, 0], [0, -dy * rear], [dx * 0.75, dy * rear], [-dx * 0.75, dy * rear], [dx * 0.75, -dy * rear], [-dx * 0.75, -dy * rear],
        // запасные места чуть дальше — для тесных построений
        [0, (dy + h) * rear], [dx, dy * 0.6], [-dx, dy * 0.6], [dx, -dy * 0.6], [-dx, -dy * 0.6], [0, -(dy + h) * rear]];
      const b = pick(spots.map(([ax, ay]) => ({ x: x + ax, y: y + ay, box: boxAt(x + ax, y + ay, w, h) })), false);
      if (!b) continue;
      hard.push(b.box);
      out.push(`<text class="bt-lu" data-for="${esc(id)}">${lines.map((l, i) => `<tspan x="${fix(b.x)}" y="${fix(b.y - h / 2 + 10.5 + i * 13)}">${esc(l)}</tspan>`).join('')}</text>`);
    }
    layer.innerHTML = out.join('');
  }

  _tip(unit) {
    const layer = this.$('.bt-l-tip');
    if (!layer) return;
    layer.innerHTML = '';
    const s = unit && this.signs[unit.id];
    if (!s?.pos) return;
    const [x, y] = this.geo.p([s.pos.x, s.pos.y]);
    const text = `${unit.name} — ${KINDS[unit.kind] || unit.kind}`;
    const w = textWidth(text, `600 12.5px ${getComputedStyle(this.root).getPropertyValue('--sans') || 'sans-serif'}`) + 18;
    const W = this.$('.bt-canvas').clientWidth;
    const tx = Math.max(w / 2 + 2, Math.min(W - w / 2 - 2, x));
    const ty = y > 50 ? y - 30 : y + 30;
    layer.innerHTML = `<rect class="bt-tip-box" x="${fix(tx - w / 2)}" y="${fix(ty - 12)}" width="${fix(w)}" height="24" rx="5"/><text class="bt-tip" x="${fix(tx)}" y="${fix(ty + 4.5)}">${esc(text)}</text>`;
  }
}
