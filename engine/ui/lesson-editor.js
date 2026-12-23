// Конструктор урока: учитель приводит сайт в нужный вид обычными средствами и берёт «снимок» как шаг.
// Панель стоит колонкой слева от карты — карта, шкала и панель справа работают как обычно.
import { CONFIG } from '../config.js';
import { TABLE_STEPS, resolveStep } from '../core/lessons.js';
import { esc, download } from './dom.js';

const FOCUS_KINDS = ['polity', 'region', 'place'];
const VIEW_FIELDS = ['year', 'window', 'view', 'focus', 'select', 'branch', 'mode', 'cats'];

export class LessonEditor {
  constructor(ctx, { map, lessons, lessonView }) {
    Object.assign(this, { ctx, map, lessons, lessonView });
    this.el = null;
    this.lesson = null;
    this.current = 0;
    lessons.onChange(() => {
      if (!this.el) return;
      if (!lessons.isEditable(this.lesson.id)) this.close();
      else if (lessons.unsaved) this.$('.le-warn').hidden = false;
    });
  }

  $(sel) { return this.el.querySelector(sel); }

  open(id) {
    if (!this.lessons.isEditable(id)) return;
    this.lesson = this.lessons.get(id);
    this.current = Math.max(0, Math.min(this.current, this.lesson.steps.length - 1));
    if (!this.el) {
      this.el = document.createElement('aside');
      this.el.className = 'le-panel';
      this.el.setAttribute('aria-label', 'Конструктор урока');
      this.el.addEventListener('click', (e) => this.click(e));
      this.el.addEventListener('input', (e) => this.input(e));
      this.layout(() => document.querySelector('main').prepend(this.el));
    }
    this.render();
  }

  close() {
    if (!this.el) return;
    const l = this.lesson;
    this.layout(() => { this.el.remove(); this.el = null; });
    // нетронутый новый урок не оставляем в списке
    if (l && !l.steps.length && l.title === 'Новый урок' && !l.intro && !l.subtitle && this.lessons.isEditable(l.id)) this.lessons.delete(l.id);
  }

  // Колонка меняет ширину карты: сохраняем то, что было видно.
  layout(change) {
    const box = this.ctx.store.state.focus ? null : this.map.viewBox();
    const zoomed = this.map.k > 1.02;
    change();
    document.querySelector('main').classList.toggle('editing', !!this.el);
    this.map.resize();
    if (box && zoomed) this.map.showBox(box, { animate: false });
  }

  save() {
    this.lessons.save(this.lesson);
  }

  // Снимок того, что сейчас на экране.
  capture() {
    const { store, pack } = this.ctx;
    const { state } = store;
    const s = { year: Math.round(state.year), window: state.window };
    const f = state.focus;
    if (f && FOCUS_KINDS.includes(f.kind)) {
      s.focus = { kind: f.kind, id: f.id };
    } else {
      // окрестности точки и области атласа в уроке не записываются — берём вид карты
      const box = this.map.viewBox();
      s.view = !box || box[2] - box[0] >= 330 ? 'world' : box;
      s.focus = null;
    }
    s.select = state.selected || null;
    s.branch = state.branchId || null;
    if (state.branchId) s.mode = state.viewMode;
    if (state.cats.size < pack.categories.length) s.cats = [...state.cats];
    return s;
  }

  add() {
    const snap = this.capture();
    const step = { title: `Шаг ${this.lesson.steps.length + 1}`, ...snap };
    const battle = snap.select && this.ctx.battleFor(snap.select);
    if (battle) step.battle = battle.id;
    this.lesson.steps.push(step);
    this.current = this.lesson.steps.length - 1;
    this.save();
    this.render();
    const t = this.$('[name="s-title"]');
    t.focus();
    t.select();
  }

  // Переписать вид шага, не трогая текст.
  update(i) {
    const old = this.lesson.steps[i];
    const snap = this.capture();
    for (const k of VIEW_FIELDS) delete old[k];
    Object.assign(old, snap);
    if (old.play && old.play.to <= old.year) delete old.play;
    this.save();
    this.render();
  }

  show(i) {
    this.current = i;
    this.render();
    this.lessonView.applyStep(this.lesson, i);
    this.lessonView.snapshot = null;
    const missing = this.lessonView.notes;
    const p = this.$('.le-note');
    p.textContent = missing.join(' · ');
    p.hidden = !missing.length;
  }

  click(e) {
    const b = e.target.closest('[data-a]');
    const row = e.target.closest('[data-i]');
    const i = row ? Number(row.dataset.i) : this.current;
    if (!b) {
      if (row && e.target.closest('.le-row') && i !== this.current) { this.current = i; this.render(); }
      return;
    }
    const a = b.dataset.a;
    const steps = this.lesson.steps;
    const swap = (j) => {
      [steps[i], steps[j]] = [steps[j], steps[i]];
      this.current = j;
      this.save();
      this.render();
    };
    if (a === 'add') this.add();
    else if (a === 'show') this.show(i);
    else if (a === 'update') this.update(i);
    else if (a === 'up' && i > 0) swap(i - 1);
    else if (a === 'down' && i < steps.length - 1) swap(i + 1);
    else if (a === 'dup') {
      steps.splice(i + 1, 0, structuredClone(steps[i]));
      this.current = i + 1;
      this.save();
      this.render();
    } else if (a === 'del') {
      // повторный щелчок — подтверждение
      if (!b.classList.contains('sure')) { b.classList.add('sure'); b.textContent = 'Точно?'; return; }
      steps.splice(i, 1);
      this.current = Math.max(0, Math.min(this.current, steps.length - 1));
      this.save();
      this.render();
    } else if (a === 'check') {
      const id = this.lesson.id;
      this.close();
      this.lessonView.start(id, { step: 1, fromEditor: true });
    } else if (a === 'file') download(`${this.lesson.id}.json`, this.lessons.export(this.lesson.id));
    else if (a === 'done') { this.close(); this.lessonView.list(); }
  }

  input(e) {
    const { name, value, checked } = e.target;
    if (!name) return;
    const l = this.lesson;
    const set = (o, k, v) => { if (v === '' || v == null) delete o[k]; else o[k] = v; };
    if (name.startsWith('l-')) {
      const k = name.slice(2);
      if (k === 'title') l.title = value;
      else if (k === 'minutes') set(l, k, Number(value) > 0 ? Math.round(Number(value)) : null);
      else set(l, k, value);
      this.save();
      return;
    }
    const s = l.steps[this.current];
    if (!s) return;
    const k = name.slice(2);
    if (k === 'title') {
      s.title = value;
      this.$(`.le-step[data-i="${this.current}"] .le-name`).textContent = value || 'Без заголовка';
    } else if (k === 'text' || k === 'question' || k === 'answer') set(s, k, value);
    else if (k === 'play') {
      if (checked) {
        const from = resolveStep(l, this.current).year ?? Math.round(this.ctx.store.state.year);
        s.play = { to: Math.min(this.ctx.scale.max, from + 100) || 1, speed: CONFIG.defaultSpeed };
      } else delete s.play;
    } else if (k === 'to') {
      const v = Math.round(Number(value));
      if (s.play && v) s.play.to = this.ctx.scale.clamp(v);
    } else if (k === 'speed') { if (s.play) s.play.speed = Number(value); } else if (k === 'battle') {
      if (checked) s.battle = e.target.value; else delete s.battle;
    } else if (k === 'table') {
      if (checked) s.table = 100; else delete s.table;
    } else if (k === 'tstep') s.table = Number(value);
    this.save();
    if (k === 'play' || k === 'table' || k === 'battle') this.render();
  }

  stepForm(s, i) {
    const own = s.battle && this.ctx.battles.find((b) => b.id === s.battle);
    const offered = own || (s.select ? this.ctx.battleFor(s.select) : null);
    const battleId = s.battle || offered?.id;
    const opt = (list, cur, fmt) => list.map((v) => `<option value="${v}"${v === cur ? ' selected' : ''}>${fmt(v)}</option>`).join('');
    return `<div class="le-form">
      <label class="field"><span>Заголовок</span><input type="text" name="s-title" value="${esc(s.title)}"></label>
      <label class="field"><span>Текст (пустая строка — новый абзац)</span><textarea name="s-text" rows="4">${esc(s.text || '')}</textarea></label>
      <label class="field"><span>Вопрос классу</span><textarea name="s-question" rows="2">${esc(s.question || '')}</textarea></label>
      <label class="field"><span>Ответ (скрыт, пока не откроют)</span><textarea name="s-answer" rows="2">${esc(s.answer || '')}</textarea></label>
      <label class="check"><input type="checkbox" name="s-play"${s.play ? ' checked' : ''}>Ход времени до года…</label>
      ${s.play ? `<div class="le-inline"><input type="number" name="s-to" value="${s.play.to}" aria-label="До какого года">
        <select name="s-speed" aria-label="Скорость">${opt(CONFIG.speeds, s.play.speed, (v) => `${v} лет/с`)}</select></div>` : ''}
      ${battleId ? `<label class="check"><input type="checkbox" name="s-battle" value="${esc(battleId)}"${s.battle ? ' checked' : ''}>Кнопка схемы сражения${offered ? ` «${esc(offered.title)}»` : ''}</label>` : ''}
      <label class="check"><input type="checkbox" name="s-table"${s.table ? ' checked' : ''}>Кнопка таблицы</label>
      ${s.table ? `<div class="le-inline"><select name="s-tstep" aria-label="Шаг строк таблицы">${opt(TABLE_STEPS, s.table, (v) => `строка — ${v} лет`)}</select></div>` : ''}
      <div class="le-btns">
        <button class="btn btn-small btn-accent" data-a="show">Показать</button>
        <button class="btn btn-small" data-a="update" title="Записать в шаг то, что сейчас на экране; текст не меняется">Обновить вид из текущего</button>
        <button class="btn btn-small" data-a="up" title="Выше"${i ? '' : ' disabled'}>↑</button>
        <button class="btn btn-small" data-a="down" title="Ниже"${i < this.lesson.steps.length - 1 ? '' : ' disabled'}>↓</button>
        <button class="btn btn-small" data-a="dup">Дублировать</button>
        <button class="btn btn-small" data-a="del">Удалить</button>
      </div></div>`;
  }

  render() {
    const l = this.lesson;
    const top = this.el.querySelector('.le-scroll')?.scrollTop || 0;
    this.el.innerHTML = `
      <div class="le-head"><b>Конструктор урока</b><span class="spacer"></span><button class="btn btn-small" data-a="done">Готово</button></div>
      <div class="le-scroll">
        <p class="le-warn form-error"${this.lessons.unsaved ? '' : ' hidden'}>Браузер не сохраняет урок — нажмите «Скачать файл».</p>
        <label class="field"><span>Название урока</span><input type="text" name="l-title" value="${esc(l.title)}"></label>
        <details class="le-about"><summary>Подзаголовок, класс, вступление…</summary>
          <label class="field"><span>Подзаголовок</span><input type="text" name="l-subtitle" value="${esc(l.subtitle || '')}"></label>
          <div class="le-inline">
            <label class="field"><span>Класс</span><input type="text" name="l-grade" value="${esc(l.grade || '')}"></label>
            <label class="field"><span>Минут</span><input type="number" name="l-minutes" min="1" value="${l.minutes || ''}"></label>
          </div>
          <label class="field"><span>Автор</span><input type="text" name="l-author" value="${esc(l.author || '')}"></label>
          <label class="field"><span>Вступление (на заставке)</span><textarea name="l-intro" rows="3">${esc(l.intro || '')}</textarea></label>
        </details>
        ${l.steps.length ? `<ol class="le-steps">${l.steps.map((s, i) => `<li class="le-step${i === this.current ? ' on' : ''}" data-i="${i}">
            <div class="le-row"><span class="le-num">${i + 1}</span><span class="le-name">${esc(s.title || 'Без заголовка')}</span><span class="le-year">${s.year ?? ''}</span></div>
            ${i === this.current ? this.stepForm(s, i) : ''}</li>`).join('')}</ol>`
    : `<div class="le-hint"><p>1. Выставьте на карте и шкале то, что хотите показать: год, место, карточку.</p>
            <p>2. Нажмите «+ Шаг из текущего вида» и напишите заголовок и текст.</p>
            <p>3. Повторите для следующих шагов и нажмите «Проверить урок».</p></div>`}
        <p class="le-note note" hidden></p>
      </div>
      <div class="le-foot">
        <button class="btn btn-accent" data-a="add">+ Шаг из текущего вида</button>
        <button class="btn" data-a="check"${l.steps.length ? '' : ' disabled'}>Проверить урок</button>
        <button class="btn" data-a="file"${l.steps.length ? '' : ' disabled'}>Скачать файл</button>
      </div>`;
    const sc = this.$('.le-scroll');
    sc.scrollTop = top;
    this.$('.le-step.on')?.scrollIntoView({ block: 'nearest' });
  }
}
