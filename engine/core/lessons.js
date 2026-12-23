// Уроки: готовые (из файлов, только чтение) и свои (в браузере). Формат — data/SCHEMA.md, раздел «Урок».
import { CONFIG } from '../config.js';
import { loadJSON } from './data.js';

const LS_KEY = 'histlab.lessons';
export const TABLE_STEPS = [500, 100, 50, 25, 10];
const MODES = ['real', 'alt', 'diff'];
const FOCUS_KINDS = ['polity', 'region', 'place'];

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isId = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9-]*$/i.test(v);

export const newLessonId = () => 'my-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);

export function validView(v) {
  return v === 'world' || (Array.isArray(v) && v.length === 4 && v.every(isNum)
    && v[0] < v[2] && v[1] < v[3] && v[0] >= -180 && v[2] <= 360 && v[1] >= -90 && v[3] <= 90);
}

// Оставляет только известные поля верного типа. null — это не шаг.
function cleanStep(s) {
  if (!isObj(s) || typeof s.title !== 'string') return null;
  const o = { title: s.title };
  const str = (k) => { if (typeof s[k] === 'string' && s[k] !== '') o[k] = s[k]; };
  const ref = (k) => { if (s[k] === null || isId(s[k])) o[k] = s[k]; };
  str('text');
  if (isNum(s.year) && Math.round(s.year) !== 0) o.year = Math.round(s.year);
  if (CONFIG.windows.includes(s.window)) o.window = s.window;
  if (validView(s.view)) o.view = s.view === 'world' ? 'world' : [...s.view];
  if (s.focus === null) o.focus = null;
  else if (isObj(s.focus) && FOCUS_KINDS.includes(s.focus.kind) && isId(s.focus.id)) o.focus = { kind: s.focus.kind, id: s.focus.id };
  ref('select');
  ref('branch');
  if (MODES.includes(s.mode)) o.mode = s.mode;
  if (isObj(s.play) && isNum(s.play.to) && Math.round(s.play.to) !== 0) {
    o.play = { to: Math.round(s.play.to), speed: CONFIG.speeds.includes(s.play.speed) ? s.play.speed : CONFIG.defaultSpeed };
  }
  if (isId(s.battle)) o.battle = s.battle;
  if (TABLE_STEPS.includes(s.table)) o.table = s.table;
  if (Array.isArray(s.cats)) o.cats = s.cats.filter(isId);
  str('question');
  str('answer');
  return o;
}

// Проверить урок. draft — черновик конструктора: в нём ещё может не быть шагов.
export function cleanLesson(raw, { draft = false } = {}) {
  const bad = (error) => ({ lesson: null, error });
  if (!isObj(raw)) return bad('это не урок');
  if (!isId(raw.id)) return bad('нет поля id (латиница, цифры, дефис)');
  if (typeof raw.title !== 'string' || (!draft && !raw.title.trim())) return bad('нет названия урока (title)');
  if (!Array.isArray(raw.steps) || (!draft && !raw.steps.length)) return bad('нет шагов (steps)');
  const lesson = { id: raw.id, title: raw.title };
  for (const k of ['subtitle', 'grade', 'author', 'intro']) if (typeof raw[k] === 'string' && raw[k] !== '') lesson[k] = raw[k];
  if (isNum(raw.minutes) && raw.minutes > 0) lesson.minutes = Math.round(raw.minutes);
  lesson.steps = [];
  for (let i = 0; i < raw.steps.length; i++) {
    const s = cleanStep(raw.steps[i]);
    if (!s) return bad(`шаг ${i + 1}: нет заголовка (title)`);
    lesson.steps.push(s);
  }
  return { lesson, error: null };
}

// Состояние сайта на шаге i: поля, которых в шаге нет, берутся из предыдущих шагов.
// Так шаг выглядит одинаково, откуда бы на него ни пришли: вперёд, назад или по ссылке.
export function resolveStep(lesson, i) {
  const a = { year: null, window: null, view: null, focus: null, select: null, branch: null, mode: 'alt', cats: null };
  for (let n = 0; n <= i && n < lesson.steps.length; n++) {
    const s = lesson.steps[n];
    for (const k of ['year', 'window', 'select', 'branch', 'mode']) if (s[k] !== undefined) a[k] = s[k];
    if (s.focus !== undefined) a.focus = s.focus;
    if (s.view !== undefined) { a.view = s.view; if (s.focus === undefined) a.focus = null; }
    a.cats = s.cats || null; // без поля — все темы
  }
  const own = lesson.steps[i] || {};
  // явный вид шага главнее крупного плана
  a.useView = own.view !== undefined || !a.focus;
  return a;
}

export class LessonStore {
  constructor() {
    this.bundled = [];
    this.listeners = [];
    this.unsaved = false;
    this.local = this.read();
    window.addEventListener('storage', (e) => {
      if (e.key !== LS_KEY) return;
      this.local = this.read();
      this.changed();
    });
  }

  read() {
    try {
      const list = JSON.parse(localStorage.getItem(LS_KEY));
      return (Array.isArray(list) ? list : []).map((l) => cleanLesson(l, { draft: true }).lesson).filter(Boolean);
    } catch {
      return [];
    }
  }

  async loadBundled(indexUrl) {
    if (!indexUrl) return;
    try {
      const base = indexUrl.replace(/[^/]+$/, '');
      const files = await loadJSON(indexUrl);
      const loaded = await Promise.all(files.map((f) => loadJSON(base + f).catch(() => null)));
      this.bundled = loaded.filter(Boolean).map((l) => {
        const r = cleanLesson(l);
        if (!r.lesson) console.warn('Урок не прочитан:', r.error);
        return r.lesson;
      }).filter(Boolean).map((l) => ({ ...l, _bundled: true }));
    } catch {
      this.bundled = [];
    }
    this.changed();
  }

  onChange(fn) { this.listeners.push(fn); }

  changed() { this.listeners.forEach((fn) => fn()); }

  all() { return [...this.bundled, ...this.local]; }

  get(id) { return this.all().find((l) => l.id === id) || null; }

  isEditable(id) { return this.local.some((l) => l.id === id); }

  write() {
    try {
      localStorage.setItem(LS_KEY, JSON.stringify(this.local));
      this.unsaved = false;
    } catch (e) {
      this.unsaved = true;
      console.warn('Не удалось сохранить уроки в браузере', e);
    }
    this.changed();
  }

  // Записать свой урок. Остальные берём из хранилища: их могла изменить другая вкладка.
  save(lesson) {
    const stored = this.unsaved ? this.local : this.read();
    const i = stored.findIndex((l) => l.id === lesson.id);
    // объект урока остаётся тем же: на него ссылаются открытые конструктор и проигрыватель
    if (i >= 0) stored[i] = lesson; else stored.push(lesson);
    this.local = stored;
    this.write();
    return lesson;
  }

  create() {
    return this.save({ id: newLessonId(), title: 'Новый урок', steps: [] });
  }

  copy(id) {
    const src = this.get(id);
    if (!src) return null;
    const l = structuredClone(src);
    delete l._bundled;
    l.id = newLessonId();
    l.title = src.title + ' (копия)';
    this.save(l);
    return l.id;
  }

  delete(id) {
    if (!this.unsaved) this.local = this.read();
    this.local = this.local.filter((l) => l.id !== id);
    this.write();
  }

  export(id) {
    const l = structuredClone(this.get(id));
    delete l._bundled;
    return JSON.stringify(l, null, 2) + '\n';
  }

  // Урок из файла. Бросает Error с понятным сообщением.
  import(text) {
    let raw;
    try {
      raw = JSON.parse(String(text).replace(/^﻿/, ''));
    } catch {
      throw new Error('файл не читается как JSON');
    }
    const { lesson, error } = cleanLesson(raw);
    if (!lesson) throw new Error(error);
    if (!lesson.id.startsWith('my-')) lesson.id = 'my-' + lesson.id;
    while (this.get(lesson.id)) lesson.id += '-' + Math.random().toString(36).slice(2, 5);
    return this.save(lesson);
  }
}
