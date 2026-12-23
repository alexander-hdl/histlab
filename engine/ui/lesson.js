// Проигрыватель уроков: список уроков, заставка, плашка шага и клавиши на время показа.
import { CONFIG } from '../config.js';
import { resolveStep } from '../core/lessons.js';
import { esc, htmlDialog, confirmDialog, download, pickFile } from './dom.js';

const LS_BIG = 'histlab.lesson.big';

const paragraphs = (t) => String(t || '').split(/\n\s*\n/).filter((p) => p.trim()).map((p) => `<p>${esc(p.trim())}</p>`).join('');
const plural = (n, one, few, many) => (n % 10 === 1 && n % 100 !== 11 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? few : many);
const meta = (l) => [l.grade, l.minutes ? `${l.minutes} мин` : '', `${l.steps.length} ${plural(l.steps.length, 'шаг', 'шага', 'шагов')}`, l.author]
  .filter(Boolean).map(esc).join(' · ');

export class LessonView {
  constructor(ctx, { map, table, battleView, lessons, flush }) {
    Object.assign(this, { ctx, map, table, battleView, lessons, flush });
    this.lesson = null;
    this.index = -1;       // -1 — заставка, steps.length — конец
    this.editor = null;    // конструктор: задаётся из app.js
    this.onChange = null;
    this.el = null;
    this.fromEditor = false;
    this.applying = false;
    this.moved = false;    // карту сдвинули после показа шага
    this.snapshot = null;
    this.playTo = null;
    this.big = localStorage.getItem(LS_BIG) === '1';
    this.collapsed = false;
    this.answerShown = false;
    this.notes = [];
    this._key = (e) => this.onKey(e);
    map.pad = () => this.pad();
    map.onUserMove = () => { if (this.lesson && !this.applying) { this.moved = true; this.updateReturn(); } };
    map.onResize = () => {
      if (!this.onStep()) return;
      this.fitHeight();
      if (!this.moved && this.snapshot) this.camera(this.target, false);
    };
    ctx.store.on(['year', 'window', 'selected', 'focus', 'branchId', 'viewMode', 'cats', 'regions', 'minWeight'], () => this.stateChanged());
    lessons.onChange(() => {
      // открытый урок удалили — здесь или в другой вкладке
      if (this.lesson && !lessons.get(this.lesson.id)) this.exit();
    });
  }

  get active() { return !!this.lesson; }

  onStep() { return !!this.lesson && this.index >= 0 && this.index < this.lesson.steps.length; }

  // Что записать в адрес страницы.
  hashParams() {
    if (!this.lesson) return {};
    return this.onStep() ? { l: this.lesson.id, ls: this.index + 1 } : { l: this.lesson.id };
  }

  // ——— список уроков ———

  list(message = '') {
    const own = this.lessons.local;
    const card = (l) => `<li class="ls-card">
      <div class="ls-card-text"><b>${esc(l.title || 'Без названия')}</b>${l.subtitle ? `<span>${esc(l.subtitle)}</span>` : ''}<small>${meta(l)}</small></div>
      <div class="ls-card-btns">
        <button class="btn btn-accent" data-a="start" data-id="${esc(l.id)}"${l.steps.length ? '' : ' disabled'}>Начать</button>
        ${l._bundled ? `<button class="btn" data-a="copy" data-id="${esc(l.id)}">Сделать копию</button>`
    : `<button class="btn" data-a="edit" data-id="${esc(l.id)}">Изменить</button>
        <button class="btn" data-a="save" data-id="${esc(l.id)}">Скачать</button>
        <button class="btn" data-a="del" data-id="${esc(l.id)}">Удалить</button>`}
      </div></li>`;
    htmlDialog(`<div class="form ls-list"><h2>Уроки</h2>
      <div class="actions ls-top"><button class="btn btn-accent" data-a="new">Новый урок</button><button class="btn" data-a="load">Загрузить из файла</button>
        <span class="spacer"></span><button class="btn" data-a="close">Закрыть</button></div>
      ${message ? `<p class="form-error">${esc(message)}</p>` : ''}
      ${this.lessons.unsaved ? '<p class="form-error">Уроки не сохраняются в браузере — нажмите «Скачать».</p>' : ''}
      ${this.lessons.bundled.length ? `<h3>Готовые уроки</h3><ul>${this.lessons.bundled.map(card).join('')}</ul>` : ''}
      <h3>Свои уроки</h3>
      ${own.length ? `<ul>${own.map(card).join('')}</ul>` : '<p class="intro">Пока нет. Нажмите «Новый урок» или сделайте копию готового.</p>'}
      </div>`,
    (d, close) => {
      d.onclick = async (e) => {
        const b = e.target.closest('[data-a]');
        if (!b) return;
        const { a, id } = b.dataset;
        if (a === 'save') { download(`${id}.json`, this.lessons.export(id)); return; }
        close(null);
        if (a === 'start') this.start(id);
        else if (a === 'new') this.openEditor(this.lessons.create().id);
        else if (a === 'edit') this.openEditor(id);
        else if (a === 'copy') { this.lessons.copy(id); this.list(); }
        else if (a === 'del') {
          const l = this.lessons.get(id);
          if (l && await confirmDialog('Удалить урок?', `«${l.title}» будет удалён из этого браузера без возможности вернуть.`, 'Удалить')) this.lessons.delete(id);
          this.list();
        } else if (a === 'load') {
          const text = await pickFile('.json');
          if (text != null) this.importText(text);
        }
      };
    }, 'wide');
  }

  importText(text) {
    try {
      this.lessons.import(text);
      this.list();
    } catch (e) {
      this.list(`Не удалось загрузить урок: ${e.message}.`);
    }
  }

  openEditor(id) {
    if (this.lesson) this.exit({ back: false });
    this.editor.open(id);
  }

  // ——— показ урока ———

  // step: номер шага с 1; без него — заставка.
  start(id, { step = 0, fromEditor = false } = {}) {
    const lesson = this.lessons.get(id);
    if (!lesson || !lesson.steps.length) return false;
    if (this.lesson) this.exit({ back: false });
    this.editor.close();
    this.battleView.close();
    this.table.close();
    this.lesson = lesson;
    this.fromEditor = fromEditor;
    this.collapsed = false;
    this.mount();
    this.ctx.store.set({ playing: false });
    this.go(Number.isInteger(step) && step > 0 ? Math.min(step, lesson.steps.length) - 1 : -1);
    return true;
  }

  // back: false — урок сменяют другим действием, в конструктор не возвращаемся
  exit({ back = true } = {}) {
    if (!this.lesson) return;
    const { lesson, fromEditor } = this;
    this.playTo = null;
    this.lesson = null;
    this.index = -1;
    this.snapshot = null;
    window.removeEventListener('keydown', this._key, true);
    window.removeEventListener('keyup', this._key, true);
    this.el.remove();
    this.el = null;
    this.map.el.parentElement.classList.remove('lesson-on');
    this.onChange?.();
    if (back && fromEditor && this.lessons.isEditable(lesson.id)) this.editor.open(lesson.id);
  }

  mount() {
    this.el = document.createElement('div');
    this.el.className = 'ls-plate';
    this.el.setAttribute('role', 'region');
    this.el.setAttribute('aria-label', 'Урок');
    this.el.addEventListener('click', (e) => this.click(e));
    const wrap = this.map.el.parentElement;
    wrap.classList.add('lesson-on');
    wrap.append(this.el);
    window.addEventListener('keydown', this._key, true);
    window.addEventListener('keyup', this._key, true);
  }

  go(i) {
    if (!this.lesson) return;
    const n = this.lesson.steps.length;
    this.index = Math.max(-1, Math.min(n, i));
    this.answerShown = false;
    this.notes = [];
    if (this.playTo != null) { this.playTo = null; this.ctx.store.set({ playing: false }); }
    this.snapshot = null;
    this.moved = false;
    this.render();
    if (this.onStep()) this.applyStep(this.lesson, this.index);
    this.onChange?.();
  }

  // Поставить сайт в состояние шага. Используется и проигрывателем, и конструктором.
  applyStep(lesson, i) {
    const { ctx, map } = this;
    const { store, pack } = ctx;
    const s = resolveStep(lesson, i);
    const notes = [];
    this.applying = true;
    this.playTo = null;
    // ветка раньше крупного плана и карточки: от неё зависит, какие записи есть
    let branchId = s.branch;
    if (branchId && !ctx.branches.get(branchId)) { notes.push(`ветка «${branchId}» не найдена`); branchId = null; }
    store.set({ playing: false, branchId, viewMode: branchId ? s.mode : store.state.viewMode });
    store.set({
      year: s.year != null ? ctx.scale.clamp(s.year) : store.state.year,
      window: s.window || store.state.window,
      cats: new Set(s.cats || pack.categories.map((c) => c.id)),
      regions: new Set(pack.regions.map((r) => r.id)),
      minWeight: 1,
      tab: 'world',
    });
    this.flush();
    let focus = s.focus;
    if (focus && !ctx.find(focus.id)) { notes.push(`запись «${focus.id}» не найдена`); focus = null; }
    let selected = null;
    let item = null;
    if (s.select) {
      item = ctx.find(s.select);
      if (!item) notes.push(`запись «${s.select}» не найдена`);
      else if (item._kind === 'event' || item._kind === 'route') selected = item.id;
      else focus = { kind: item._kind, id: item.id }; // карточка державы — это крупный план
    }
    store.set({ focus: focus ? { ...focus } : null, selected });
    this.flush();
    const own = lesson.steps[i];
    if (own.battle && !ctx.battles.some((b) => b.id === own.battle)) notes.push(`схема сражения «${own.battle}» не найдена`);
    this.notes = notes;
    this.renderNotes();
    this.target = { focus, useView: s.useView || !focus, view: s.view };
    this.camera(this.target);
    this.applying = false;
    this.moved = false;
    this.snapshot = this.state();
    // крупный план может смениться следом (например, области в этом году нет)
    queueMicrotask(() => { if (this.snapshot) { this.snapshot = this.state(); this.updateReturn(); } });
    this.updateReturn();
  }

  camera(t, animate = true) {
    const was = this.applying;
    this.applying = true;
    const view = t.useView ? t.view || (t.focus ? null : 'world') : null;
    if (view) this.map.showBox(view, { animate });
    else if (t.focus) this.map.fitLens();
    this.applying = was;
  }

  // Сколько места на карте закрыто плашкой: берём тот край, после которого свободного остаётся больше.
  pad() {
    const none = { left: 0, bottom: 0 };
    if (!this.el || !this.onStep() || !this.map.w) return none;
    const m = this.map.el.getBoundingClientRect();
    const r = this.el.getBoundingClientRect();
    const left = Math.max(0, r.right - m.left + 8);
    const bottom = Math.max(0, m.bottom - r.top + 4);
    const top = this.map.toolsHeight();
    const byLeft = (this.map.w - left) * (this.map.h - top);
    const byBottom = this.map.w * (this.map.h - top - bottom);
    return byLeft >= byBottom ? { left, bottom: 0 } : { left: 0, bottom };
  }

  state() {
    const s = this.ctx.store.state;
    const f = s.focus;
    return JSON.stringify([Math.round(s.year), s.window, s.branchId, s.branchId ? s.viewMode : '', s.selected,
      f ? [f.kind, f.id || f.name || [f.lon, f.lat]] : null, [...s.cats].sort(), s.regions.size, s.minWeight]);
  }

  stateChanged() {
    if (this.playTo != null && this.ctx.store.state.year >= this.playTo) {
      const to = this.playTo;
      this.playTo = null;
      this.ctx.store.set({ year: to, playing: false });
    }
    if (!this.applying) this.updateReturn();
  }

  away() {
    return this.onStep() && !!this.snapshot && (this.moved || this.state() !== this.snapshot);
  }

  updateReturn() {
    const b = this.el && this.el.querySelector('[data-a="return"]');
    if (b) b.hidden = !this.away();
  }

  // ——— плашка ———

  render() {
    const l = this.lesson;
    const el = this.el;
    const n = l.steps.length;
    const cover = !this.onStep();
    el.className = `ls-plate${this.big ? ' ls-big' : ''}${cover ? ' ls-cover' : ''}${this.collapsed && !cover ? ' ls-min' : ''}`;
    const editorBtn = this.fromEditor ? '<button class="btn" data-a="editor">✎ Вернуться в конструктор</button>' : '';
    if (cover) {
      el.style.maxHeight = '';
      el.innerHTML = this.index < 0 ? `
        <div class="ls-body">
          <h2>${esc(l.title)}</h2>
          ${l.subtitle ? `<p class="ls-subtitle">${esc(l.subtitle)}</p>` : ''}
          <p class="ls-meta">${meta(l)}</p>
          <div class="ls-text">${paragraphs(l.intro)}</div>
        </div>
        <div class="ls-nav">${editorBtn}<span class="spacer"></span><button class="btn" data-a="exit">✕ Выйти</button><button class="btn btn-accent" data-a="next">Начать</button></div>` : `
        <div class="ls-body"><h2>Урок окончен</h2><p class="ls-subtitle">${esc(l.title)}</p></div>
        <div class="ls-nav">${editorBtn}<span class="spacer"></span><button class="btn" data-a="restart">С начала</button><button class="btn btn-accent" data-a="exit">Выйти</button></div>`;
      return;
    }
    const i = this.index;
    const s = l.steps[i];
    el.innerHTML = `
      <div class="ls-head">
        <span class="ls-count">${i + 1} / ${n}</span>
        <span class="ls-dots">${l.steps.map((st, k) => `<button class="ls-dot${k === i ? ' on' : k < i ? ' past' : ''}" data-step="${k}" title="${esc(`${k + 1}. ${st.title}`)}" aria-label="Шаг ${k + 1}"></button>`).join('')}</span>
        <button class="btn btn-small" data-a="big" title="Крупный шрифт для проектора" aria-pressed="${this.big}">⛶ ${this.big ? 'Обычно' : 'Крупно'}</button>
        <button class="btn btn-small" data-a="min">${this.collapsed ? 'Развернуть' : 'Свернуть'}</button>
        <button class="btn btn-small" data-a="exit">✕ Выйти</button>
      </div>
      <div class="ls-body">
        <h2>${esc(s.title)}</h2>
        <div class="ls-text">${paragraphs(s.text)}</div>
        <p class="ls-note" hidden></p>
        ${s.play || s.battle || s.table ? `<div class="ls-acts">
          ${s.play ? '<button class="btn" data-a="play">▶ Показать ход времени</button>' : ''}
          ${s.battle ? '<button class="btn" data-a="battle">⚔︎ Ход сражения</button>' : ''}
          ${s.table ? '<button class="btn" data-a="table">▦ Открыть таблицу</button>' : ''}
        </div>` : ''}
        ${s.question ? `<div class="ls-question"><b>Вопрос классу</b>${paragraphs(s.question)}
          ${s.answer ? (this.answerShown ? `<div class="ls-answer">${paragraphs(s.answer)}</div>` : '<button class="btn btn-small" data-a="answer">Показать ответ</button>') : ''}</div>` : ''}
      </div>
      <div class="ls-nav">
        <button class="btn" data-a="prev">← Назад</button>
        <button class="btn btn-accent" data-a="next">Дальше →</button>
        <button class="btn" data-a="return" hidden>Вернуться к шагу</button>
        <span class="spacer"></span>${editorBtn}
      </div>`;
    this.fitHeight();
    this.renderNotes();
    this.updateReturn();
  }

  // Плашка держится ниже фильтров; если длинному тексту мало места — заходит на них, чтобы не резать его.
  fitHeight() {
    const el = this.el;
    if (innerWidth <= 900) { el.style.maxHeight = ''; return; }
    const h = this.map.el.clientHeight;
    const under = Math.max(180, h - this.map.toolsHeight() - 40);
    el.style.maxHeight = `${under}px`;
    const body = el.querySelector('.ls-body');
    const cut = body.scrollHeight - body.clientHeight;
    if (cut > 0) el.style.maxHeight = `${Math.min(h - 44, under + cut)}px`;
  }

  renderNotes() {
    const p = this.el && this.el.querySelector('.ls-note');
    if (!p) return;
    p.textContent = this.notes.join(' · ');
    p.hidden = !this.notes.length;
  }

  // перерисовать плашку, не трогая сайт; если карту не сдвигали — подогнать её под новое место
  redraw() {
    const top = this.el.querySelector('.ls-body')?.scrollTop || 0;
    this.render();
    const body = this.el.querySelector('.ls-body');
    if (body) body.scrollTop = top;
  }

  click(e) {
    const dot = e.target.closest('[data-step]');
    if (dot) { this.go(Number(dot.dataset.step)); return; }
    const a = e.target.closest('[data-a]')?.dataset.a;
    if (!a) return;
    const s = this.lesson.steps[this.index];
    const { store, scale } = this.ctx;
    if (a === 'next') this.go(this.index + 1);
    else if (a === 'prev') this.go(this.index - 1);
    else if (a === 'return') this.go(this.index);
    else if (a === 'restart') this.go(0);
    else if (a === 'exit' || a === 'editor') this.exit();
    else if (a === 'answer') {
      this.answerShown = true;
      this.redraw();
      this.el.querySelector('.ls-answer')?.scrollIntoView({ block: 'nearest' });
    } else if (a === 'big' || a === 'min') {
      if (a === 'big') {
        this.big = !this.big;
        try { localStorage.setItem(LS_BIG, this.big ? '1' : '0'); } catch { /* не запомним */ }
      } else this.collapsed = !this.collapsed;
      this.redraw();
      if (!this.moved) this.camera(this.target);
    } else if (a === 'play') {
      const from = resolveStep(this.lesson, this.index).year ?? Math.round(store.state.year);
      const to = scale.clamp(s.play.to);
      if (to <= from) return;
      store.set({ playing: false });
      store.set({ year: scale.clamp(from), speed: CONFIG.speeds.includes(s.play.speed) ? s.play.speed : store.state.speed });
      this.playTo = to;
      store.set({ playing: true });
    } else if (a === 'battle') {
      if (this.ctx.battles.some((b) => b.id === s.battle)) this.ctx.openBattle(s.battle);
    } else if (a === 'table') this.table.open({ step: s.table });
  }

  // Клавиши во время урока (в том числе пульт-кликер: PageUp и PageDown).
  onKey(e) {
    // открытые поверх диалог, схема или таблица управляются сами
    if (document.querySelector('dialog[open], .bt-root, .st-root')) return;
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable]')) return;
    if (e.altKey || e.metaKey) return;
    const keys = ['ArrowRight', 'ArrowLeft', 'PageDown', 'PageUp', ' ', 'Home', 'End', 'Escape'];
    if (!keys.includes(e.key)) return;
    if (e.key === 'Escape' && this.map.mode) return; // сначала закончить рисование
    e.preventDefault();
    e.stopPropagation();
    if (e.type !== 'keydown' || e.repeat) return;
    const n = this.lesson.steps.length;
    if (e.key === 'Escape') this.exit();
    else if (e.ctrlKey) return;
    else if (e.key === 'Home') this.go(0);
    else if (e.key === 'End') this.go(n - 1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') { if (this.index > 0) this.go(this.index - 1); }
    else if (this.index < n) this.go(this.index + 1);
  }
}
