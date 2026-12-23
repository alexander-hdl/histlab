// Точка входа: связывает данные, состояние, карту, шкалу времени, панель и редактор.
import { CONFIG } from './config.js';
import { createStore } from './core/store.js';
import { loadPack, activeAt, ROUTE_KINDS } from './core/data.js';
import { makeScale, addYears } from './core/time.js';
import { BranchStore, buildWorld, viewOf } from './core/branch.js';
import { Borders } from './core/borders.js';
import { WorldMap } from './map/map.js';
import { Timeline } from './timeline/timeline.js';
import { Panel } from './ui/panel.js';
import { Editor } from './ui/editor.js';
import { AiAssistant } from './ui/ai.js';
import { BattleView } from './ui/battle.js';
import { SyncTable } from './ui/table.js';
import { Search } from './ui/search.js';
import { LessonStore } from './core/lessons.js';
import { LessonView } from './ui/lesson.js';
import { LessonEditor } from './ui/lesson-editor.js';
import { esc, htmlDialog } from './ui/dom.js';

const $ = (sel) => document.querySelector(sel);

// Крупный план из ссылки: f=p:<id державы> | f=a:<название области атласа> | f=s:<долгота>,<широта>,<радиус°>
// | f=c:<id города> | f=g:<id области>
function parseFocus(v) {
  if (!v) return null;
  const kind = v[0];
  const rest = v.slice(2);
  if (kind === 'p' && rest) return { kind: 'polity', id: rest };
  if (kind === 'a' && rest) return { kind: 'area', name: rest };
  if (kind === 'c' && rest) return { kind: 'place', id: rest };
  if (kind === 'g' && rest) return { kind: 'region', id: rest };
  if (kind === 's') {
    const [lon, lat, r] = rest.split(',').map(Number);
    if ([lon, lat, r].every(Number.isFinite) && r > 0 && r <= 30) return { kind: 'spot', lon, lat, r };
  }
  return null;
}

async function main() {
  const base = await loadPack(CONFIG.pack);
  const { pack } = base;
  const scale = makeScale(pack.timeline.stops);
  const branches = new BranchStore();
  await branches.loadBundled(CONFIG.branches);
  const lessons = new LessonStore();
  await lessons.loadBundled(CONFIG.lessons);

  const hash = new URLSearchParams(location.hash.slice(1));
  const hashYear = Number(hash.get('y'));
  const store = createStore({
    year: scale.clamp(hash.has('y') && Number.isFinite(hashYear) && hashYear !== 0 ? hashYear : pack.timeline.start),
    window: CONFIG.defaultWindow,
    speed: CONFIG.defaultSpeed,
    playing: false,
    regions: new Set(pack.regions.map((r) => r.id)),
    cats: new Set(pack.categories.map((c) => c.id)),
    minWeight: 1,
    colorBy: 'region',
    branchId: branches.get(hash.get('b')) ? hash.get('b') : null,
    viewMode: ['real', 'alt', 'diff'].includes(hash.get('m')) ? hash.get('m') : 'alt',
    selected: null,
    tab: 'world',
    areas: localStorage.getItem('histlab.areas') || 'borders', // borders | blobs | off
    geo: localStorage.getItem('histlab.geo') || 'all', // ориентиры: all — реки и города | water — только реки | off
    routes: localStorage.getItem('histlab.routes') === 'off' ? 'off' : 'on', // пути на карте
    focus: parseFocus(hash.get('f')), // крупный план: {kind:'polity',id} | {kind:'area',name} | {kind:'spot',lon,lat,r} | {kind:'place',id} | {kind:'region',id}
  });
  const { state } = store;

  let world;   // база + ветка, со статусами
  let full;    // то же в выбранном режиме просмотра
  let view;    // …и после фильтров
  const worldListeners = [];
  const byId = (list) => Object.fromEntries(list.map((x) => [x.id, x]));

  const ctx = {
    pack, scale, store, branches,
    // города, области и сражения — с учётом ветки и режима просмотра, поэтому всегда свежие
    get places() { return full.places; },
    get regions() { return full.regions; },
    get battles() { return full.battles; },
    get routes() { return full.routes; },
    packBase: CONFIG.pack.replace(/[^/]+$/, ''),
    battleFor: (eventId) => full.battles.find((b) => b.event === eventId) || null,
    regionsOf: (polityId, y) => full.regions.filter((r) => r.parent === polityId && activeAt(r, y)),
    onWorld: (fn) => worldListeners.push(fn), // мир пересчитан: сменилась ветка, её правки или режим
    locate: (lon, lat) => map.locate(lon, lat),
    borders: null,
    regionById: byId(pack.regions),
    catById: byId(pack.categories),
    branch: () => (state.branchId ? branches.get(state.branchId) : null),
    world: () => world,
    visible: () => view,
    full: () => full, // всё в выбранном режиме просмотра, без фильтров
    find: (id) => findIn(full, id),
    findReal: (id) => findIn(world, id),
    colorOf(item) {
      const src = state.colorBy === 'cat' && item.cat ? ctx.catById[item.cat] : ctx.regionById[item.region];
      return src ? src.color : '#777';
    },
    goto(year) {
      let y = scale.clamp(year);
      if (Math.round(y) === 0) y = y >= state.year ? 0.5 : -0.51;
      store.set({ year: y });
    },
    lens: () => map.lens,
    lensHas: (e) => map.lensHas(e),
    // Крупный план страны, области атласа или окрестностей точки.
    focus(f) {
      store.set({ focus: f, selected: null, tab: 'world' });
    },
    select(id, opts = {}) {
      const it = id && ctx.find(id);
      // щелчок по державе где угодно открывает её крупный план
      if (it && it._kind === 'polity') {
        const y0 = Math.round(state.year);
        if (opts.jump || y0 < it.start || y0 > it.end) ctx.goto(y0 < it.start ? it.start : y0 > it.end ? it.end : y0);
        ctx.focus({ kind: 'polity', id: it.id });
        return;
      }
      // город и область тоже открываются крупным планом
      if (it && (it._kind === 'place' || it._kind === 'region')) {
        const y0 = Math.round(state.year);
        if (opts.jump || y0 < it.start || y0 > it.end) ctx.goto(y0 > it.end && !it.open ? it.end : y0 < it.start ? it.start : y0);
        ctx.focus({ kind: it._kind, id: it.id });
        return;
      }
      store.set({ selected: id || null });
      if (!it) return;
      const y = Math.round(state.year);
      if (it._kind === 'route') {
        // год не трогаем, если путь в этом году виден на карте
        const last = it.kind === 'trade' ? it.end : it.end + Math.max(10, state.window);
        if (opts.jump || y < it.start || y > last) ctx.goto(it.start);
        map.revealRoute(it);
      }
      if (it._kind === 'event') {
        const end = it.end ?? it.year;
        if (opts.jump || y < it.year - state.window || y > end + state.window) ctx.goto(it.year);
        map.reveal(it.lon, it.lat);
      }
    },
    toggleRegion(id, additive) {
      const all = pack.regions.map((r) => r.id);
      let next;
      if (additive) {
        next = new Set(state.regions);
        if (next.has(id)) next.delete(id); else next.add(id);
      } else {
        next = state.regions.size === 1 && state.regions.has(id) ? new Set(all) : new Set([id]);
      }
      store.set({ regions: next });
    },
    // отменённое в ветке видно только в «Различиях»: переключаемся туда, не дожидаясь кадра
    showRemoved(id) {
      if (!ctx.branch() || state.viewMode !== 'alt') return;
      const it = ctx.findReal(id) || world.battles.find((b) => b.id === id);
      if (!it || it._status !== 'removed') return;
      store.set({ viewMode: 'diff' });
      refilter();
    },
    fitRegion(id) {
      const r = ctx.regionById[id];
      if (r && r.view) map.fitView(r.view);
    },
    tip(o) {
      const el = $('#tooltip');
      if (!o) { el.hidden = true; return; }
      el.innerHTML = o.html;
      el.hidden = false;
      el.style.left = Math.max(8, Math.min(o.ev.clientX + 14, innerWidth - el.offsetWidth - 8)) + 'px';
      el.style.top = Math.max(8, o.ev.clientY - el.offsetHeight - 12) + 'px';
    },
    act(name, id) {
      const a = {
        remove: () => editor.remove(id),
        restore: () => editor.restore(id),
        edit: () => editor.edit(id),
        redraw: () => editor.redraw(id),
        fork: () => editor.fork(id),
        reveal: () => { const it = ctx.find(id); if (it) map.fitView([it.lon - 12, it.lat - 8, it.lon + 12, it.lat + 8]); },
        unfocus: () => { store.set({ focus: null, selected: null }); map.reset(); },
        refit: () => map.fitLens(),
        'go-polity': () => ctx.focus({ kind: 'polity', id }),
        'go-region': () => ctx.focus({ kind: 'region', id }),
        'go-place': () => ctx.focus({ kind: 'place', id }),
        battle: () => ctx.openBattle && ctx.openBattle(id),
        replay: () => { const r = ctx.find(id); if (r) { ctx.goto(r.start); store.set({ playing: true }); } },
        'add-event': () => editor.event(null),
        'add-polity': () => editor.polity(null),
        'add-place': () => editor.place(null),
        'add-region': () => editor.region(null, id),
        'branch-meta': () => editor.branchMeta(),
        'copy-branch': () => editor.copyBranch(),
        export: () => editor.exportBranch(),
        ai: () => ai.open(),
      }[name];
      if (a) a();
    },
  };

  function findIn(w, id) {
    for (const list of [w.events, w.polities, w.places, w.regions, w.routes]) {
      const it = list.find((x) => x.id === id);
      if (it) return it;
    }
    return null;
  }

  function rebuild() {
    world = buildWorld(base, ctx.branch());
    refilter();
  }
  function refilter() {
    full = viewOf(world, ctx.branch() ? state.viewMode : 'real');
    view = {
      events: full.events.filter((e) => state.regions.has(e.region) && state.cats.has(e.cat) && e.weight >= state.minWeight),
      polities: full.polities.filter((p) => state.regions.has(p.region)),
      routes: full.routes.filter((r) => (!r.region || state.regions.has(r.region)) && state.cats.has(ROUTE_KINDS[r.kind].cat) && (r.weight || 2) >= state.minWeight),
    };
  }
  rebuild();

  // исторические границы — необязательная часть пакета
  if (pack.borders) {
    const b = new Borders(ctx.packBase, pack.borders, () => invalidate('window'));
    if (await b.init()) ctx.borders = b;
  }

  const map = new WorldMap($('#map'), ctx);
  // ход сражений — отдельный экран поверх страницы
  Object.defineProperty(ctx, 'land', { get: () => map.land });
  const battleView = new BattleView(ctx);
  ctx.openBattle = (id) => battleView.open(id);
  battleView.onChange = () => syncControls();
  // синхронная таблица «регионы × время» и поиск по базе
  const table = new SyncTable(ctx);
  table.onChange = () => syncControls();
  const search = new Search($('#search'), ctx);
  const timeline = new Timeline($('#timeline'), ctx);
  const panel = new Panel($('#panel'), ctx);
  const editor = new Editor(ctx, map);
  const ai = new AiAssistant(ctx, editor);
  // уроки: проигрыватель и конструктор
  const lessonView = new LessonView(ctx, { map, table, battleView, lessons, flush: () => flush() });
  const lessonEditor = new LessonEditor(ctx, { map, lessons, lessonView });
  lessonView.editor = lessonEditor;
  lessonView.onChange = () => syncControls();

  // ——— перерисовка: все изменения состояния сводятся в один кадр ———
  const dirty = new Set();
  let raf = 0;
  let shownYear = null;
  function invalidate(what) {
    dirty.add(what);
    if (!raf) raf = requestAnimationFrame(flush);
  }
  function flush() {
    if (raf) cancelAnimationFrame(raf); // вызвали напрямую — запланированный кадр не нужен
    raf = 0;
    if (dirty.has('world')) rebuild();
    else if (dirty.has('filter')) refilter();
    if (dirty.has('world') || dirty.has('filter')) worldListeners.forEach((fn) => fn());
    const structural = dirty.has('world') || dirty.has('filter') || dirty.has('select');
    const y = Math.round(state.year);
    const redraw = structural || dirty.has('window') || y !== shownYear;
    // карта первой: она определяет территорию крупного плана, от которой зависят шкала и панель
    const lensBefore = map.lens ? map.lens.key : null;
    if (redraw) map.render();
    const lensChanged = (map.lens ? map.lens.key : null) !== lensBefore;
    if (structural || lensChanged) timeline.renderStatic(); else timeline.renderCursor();
    if (redraw) {
      panel.render();
      shownYear = y;
    }
    syncControls();
    dirty.clear();
  }
  // то же и для карты: отложенные подписи и подробности контуров — сразу
  const flushAll = () => { flush(); map.flush(); };
  store.on(['branchId'], () => invalidate('world'));
  store.on(['viewMode', 'regions', 'cats', 'minWeight', 'colorBy'], () => invalidate('filter'));
  store.on(['selected', 'tab', 'focus'], () => invalidate('select'));
  store.on(['window', 'areas', 'geo', 'routes'], () => invalidate('window'));
  store.on(['year', 'playing', 'speed'], () => invalidate('frame'));
  branches.onChange(() => {
    // открытую ветку удалили — здесь или в другой вкладке
    if (state.branchId && !branches.get(state.branchId)) store.set({ branchId: null, selected: null, tab: 'world' });
    fillBranches();
    invalidate('world');
  });

  // ——— воспроизведение ———
  let last = 0;
  function tick(ts) {
    if (!state.playing) return;
    const dt = Math.min(0.1, (ts - last) / 1000);
    last = ts;
    const y = state.year + dt * state.speed;
    if (y >= scale.max) { store.set({ year: scale.max, playing: false }); return; }
    ctx.goto(y);
    requestAnimationFrame(tick);
  }
  store.on(['playing'], () => {
    if (state.playing) {
      if (state.year >= scale.max) store.set({ year: scale.min });
      last = performance.now();
      requestAnimationFrame(tick);
    }
  });

  // ——— элементы управления ———
  const selBranch = $('#branch-select');
  function fillBranches() {
    selBranch.innerHTML = `<option value="">${esc(pack.title)}</option>`
      + branches.all().map((b) => `<option value="${esc(b.id)}">⑂ ${esc(b.title)}${b._bundled ? ' (пример)' : ''}</option>`).join('');
    selBranch.value = state.branchId || '';
  }
  fillBranches();
  selBranch.onchange = () => store.set({
    branchId: selBranch.value || null, viewMode: 'diff', selected: null, tab: selBranch.value ? 'changes' : 'world',
  });
  $('#view-mode').onclick = (e) => { if (e.target.dataset.mode) store.set({ viewMode: e.target.dataset.mode }); };
  $('#btn-new-branch').onclick = () => editor.newBranch();
  $('#btn-branches').onclick = () => editor.manage();
  $('#btn-battles').hidden = !base.battles.length;
  $('#btn-battles').onclick = () => battleView.list();
  $('#btn-table').onclick = () => table.open();
  $('#btn-lessons').onclick = () => lessonView.list();
  $('#btn-ai').onclick = () => ai.open();
  $('#btn-world').onclick = () => map.reset();
  $('#btn-help').onclick = help;

  const chips = $('#cat-chips');
  chips.innerHTML = pack.categories.map((c) => `<button class="chip" data-cat="${c.id}" style="--c:${c.color}" title="${esc(c.title)}"><span>${c.glyph}︎</span>${esc(c.title)}</button>`).join('');
  chips.onclick = (e) => {
    const b = e.target.closest('[data-cat]');
    if (!b) return;
    const id = b.dataset.cat;
    const all = pack.categories.map((c) => c.id);
    let next;
    if (e.shiftKey || e.ctrlKey) {
      next = new Set(state.cats);
      if (next.has(id)) next.delete(id); else next.add(id);
    } else {
      next = state.cats.size === 1 && state.cats.has(id) ? new Set(all) : new Set([id]);
    }
    store.set({ cats: next });
  };

  const fill = (sel, list, fmt, cur) => {
    sel.innerHTML = list.map((v) => `<option value="${v}"${v === cur ? ' selected' : ''}>${fmt(v)}</option>`).join('');
  };
  fill($('#sel-window'), CONFIG.windows, (v) => `±${v} лет`, state.window);
  fill($('#sel-speed'), CONFIG.speeds, (v) => `${v} лет/с`, state.speed);
  $('#sel-window').onchange = (e) => store.set({ window: Number(e.target.value) });
  $('#sel-speed').onchange = (e) => store.set({ speed: Number(e.target.value) });
  $('#sel-weight').onchange = (e) => store.set({ minWeight: Number(e.target.value) });
  $('#sel-color').onchange = (e) => store.set({ colorBy: e.target.value });
  const selAreas = $('#sel-areas');
  if (!ctx.borders) {
    selAreas.querySelector('[value=borders]').remove();
    if (state.areas === 'borders') state.areas = 'blobs';
  }
  selAreas.value = state.areas;
  selAreas.onchange = () => { localStorage.setItem('histlab.areas', selAreas.value); store.set({ areas: selAreas.value }); };
  const selGeo = $('#sel-geo');
  if (CONFIG.geo) {
    selGeo.value = state.geo;
    selGeo.onchange = () => { localStorage.setItem('histlab.geo', selGeo.value); store.set({ geo: selGeo.value }); };
  } else {
    selGeo.closest('label').hidden = true;
  }
  const selRoutes = $('#sel-routes');
  selRoutes.value = state.routes;
  selRoutes.closest('label').hidden = !base.routes.length;
  selRoutes.onchange = () => { localStorage.setItem('histlab.routes', selRoutes.value); store.set({ routes: selRoutes.value }); };
  $('#btn-play').onclick = () => store.set({ playing: !state.playing });
  const step = (d) => { store.set({ playing: false }); ctx.goto(addYears(state.year, d)); };
  document.querySelector('.stepper').onclick = (e) => { if (e.target.dataset.step) step(Number(e.target.dataset.step)); };
  const inpYear = $('#inp-year');
  inpYear.min = scale.min;
  inpYear.max = scale.max;
  inpYear.onchange = () => { const v = Number(inpYear.value); if (Number.isFinite(v) && v !== 0) { store.set({ playing: false }); ctx.goto(v); } };

  document.addEventListener('keydown', (e) => {
    if (e.target.closest && e.target.closest('input, textarea, select, dialog')) return;
    if (e.key === 'Escape' && map.mode) { map.finish(null); return; }
    if (e.key === ' ') { e.preventDefault(); store.set({ playing: !state.playing }); }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      step((e.key === 'ArrowLeft' ? -1 : 1) * (e.ctrlKey ? 100 : e.shiftKey ? 10 : 1));
    }
    if (e.key === 'Escape') {
      if (state.selected) store.set({ selected: null });
      else if (state.focus) ctx.act('unfocus');
    }
  });

  const theme = hash.get('theme') || localStorage.getItem('histlab.theme');
  if (theme) document.documentElement.dataset.theme = theme;
  $('#btn-theme').onclick = () => {
    const cur = document.documentElement.dataset.theme || (matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
    const next = cur === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    localStorage.setItem('histlab.theme', next);
  };

  let hashTimer = 0;
  function syncControls() {
    const br = ctx.branch();
    $('#view-mode').hidden = !br;
    $('#btn-ai').hidden = !br || !CONFIG.ai;
    for (const b of $('#view-mode').children) b.classList.toggle('on', b.dataset.mode === state.viewMode);
    if (selBranch.value !== (state.branchId || '')) selBranch.value = state.branchId || '';
    for (const b of chips.children) b.classList.toggle('off', !state.cats.has(b.dataset.cat));
    $('#btn-play').textContent = state.playing ? '❚❚' : '▶';
    if (document.activeElement !== inpYear) inpYear.value = Math.round(state.year);
    // эти списки меняют не только они сами, но и шаги урока
    $('#sel-window').value = state.window;
    $('#sel-speed').value = state.speed;
    $('#sel-weight').value = state.minWeight;
    document.documentElement.style.setProperty('--branch', br ? br.color : 'transparent');
    $('#status').textContent = `Событий: ${view.events.length} · держав и культур: ${view.polities.length}`
      + (base.problems.length ? ` · проблемы в данных: ${base.problems.length}` : '')
      + (branches.unsaved ? ' · ветки не сохраняются в браузере — сделайте «Экспорт»' : '');
    $('#status').title = base.problems.join('\n');
    clearTimeout(hashTimer);
    hashTimer = setTimeout(() => {
      const p = new URLSearchParams({ y: Math.round(state.year) });
      if (state.branchId) { p.set('b', state.branchId); p.set('m', state.viewMode); }
      if (state.selected) p.set('sel', state.selected);
      if (battleView.current) p.set('bt', battleView.current);
      if (table.step) p.set('t', table.step);
      const f = state.focus;
      if (f) p.set('f', f.kind === 'area' ? `a:${f.name}` : f.kind === 'spot' ? `s:${f.lon},${f.lat},${f.r}`
        : `${{ polity: 'p', place: 'c', region: 'g' }[f.kind]}:${f.id}`);
      for (const [k, v] of Object.entries(lessonView.hashParams())) p.set(k, v);
      if (map.perf) p.set('perf', 1); // счётчик переживает обновление страницы
      history.replaceState(null, '', '#' + p);
    }, 400);
  }

  function help() {
    htmlDialog(`<div class="form help"><h2>Как пользоваться</h2>
      <p><b>Шкала времени.</b> Тяните бегунок или щёлкайте по шкале. У каждого региона своя дорожка: точки — события. Стрелки ← → двигают на год, с Shift — на десять, с Ctrl — на век. Пробел запускает ход времени.</p>
      <p><b>Окно.</b> События показываются, если они попадают в окно вокруг выбранного года (по умолчанию ±25 лет); чем дальше от года, тем бледнее метка.</p>
      <p><b>Карта.</b> Колесо мыши — масштаб, перетаскивание — сдвиг. Цветные области — державы и культуры этого года: щелчок по метке или области открывает описание. Переключатель «Державы» выбирает, чем закрашивать сушу: границами из исторического атласа (год действующего среза подписан в углу карты; серым показаны государства и народы, которых нет в базе) или условными ареалами. Реки, озёра и города нарисованы для ориентира и появляются по мере приближения; города — современные, с нынешними названиями (переключатель «Ориентиры»).</p>
      <p><b>Пути.</b> Линии на карте — военные походы (сплошные), плавания (штриховые), переселения (широкие полосы) и торговые пути (точки). Походы, плавания и переселения растут вместе со шкалой времени, стрелка показывает, куда путь дошёл; закончившийся путь бледнеет и исчезает. Торговый путь виден целиком, пока им пользовались. Значимые пути видны сразу, остальные — при приближении. Щелчок по линии открывает карточку, кнопка «Показать с начала» проигрывает путь заново; скрыть линии можно переключателем «Пути» над картой.</p>
      <p><b>Крупный план.</b> Щелчок по стране приближает карту к ней и затеняет остальное; справа появляется «История этой земли» — все события внутри этих границ за все эпохи, а на карте бледными метками с годом показаны события других времён. Двойной щелчок по любой точке открывает крупный план её окрестностей. В крупном плане державы щелчок по области приближает её; квадратики — исторические города, щелчок по ним открывает крупный план города. Выйти — кнопка «← Весь мир» или Esc.</p>
      <p><b>Сражения.</b> Кнопка «Сражения» вверху открывает список схем: ход боя по фазам, с отрядами и стрелками манёвров. Та же схема открывается кнопкой «Ход сражения» в карточке события и из раздела «Сражения здесь» в крупном плане. Стрелки ← → листают фазы, пробел запускает показ, Esc закрывает. Схемы условные.</p>
      <p><b>Панель справа</b> показывает, что происходит в каждом регионе одновременно. В карточке события есть раздел «В это же время в других регионах».</p>
      <p><b>Фильтры.</b> Щелчок по теме над картой или по названию региона на шкале оставляет только её; с Shift — добавляет или убирает.</p>
      <p><b>Уроки.</b> Кнопка «Уроки» вверху открывает готовые и свои уроки. Урок листают кнопками на плашке, стрелками, PageUp/PageDown (пультом) или пробелом; Home и End — к первому и последнему шагу, Esc — выйти; «⛶ Крупно» — шрифт для проектора. Карту и шкалу можно двигать, «Вернуться к шагу» возвращает вид. Свой урок: «Новый урок», выставьте на экране год, место и карточку и нажмите «+ Шаг из текущего вида». Уроки хранятся в этом браузере; чтобы передать или сохранить урок, нажмите «Скачать».</p>
      <p><b>Альтернативная история.</b> Нажмите «+ Развилка», задайте год и что пошло иначе. Дальше в карточках событий появятся кнопки «Отменить в ветке» и «Изменить в ветке», а на вкладке «Изменения ветки» — добавление своих событий и держав${CONFIG.ai ? ' и ИИ-помощник' : ''}. Режим «Различия» показывает ветку поверх реальности: отменённое — пунктиром, новое — ромбами.</p>
      <p class="note"><b>О проекте.</b> Учебный материал, а не справочник: записи составлены языковой моделью и сверены с источниками только частично — у проверенных в карточке есть ссылки, у остальных написано «Источник не указан». Границы — из набора historical-basemaps (André Ourednik и участники), реки и города-ориентиры — Natural Earth. Сайт — свободная программа по лицензии GNU GPL v3: его можно копировать и изменять на тех же условиях. <a href="https://github.com/alexander-hdl/histlab" target="_blank" rel="noopener">Исходный код и данные</a>.</p>
      <div class="actions"><span class="spacer"></span><button class="btn btn-accent" data-a="ok">Понятно</button></div></div>`,
    (d, close) => { d.onclick = (e) => { if (e.target.dataset.a) close(null); }; }, 'wide');
  }

  await map.loadLand(CONFIG.land);
  if (CONFIG.geo) map.loadGeo(CONFIG.geo); // не ждём: ориентиры появятся, когда загрузятся
  invalidate('world');
  if (hash.get('sel')) ctx.select(hash.get('sel'));
  if (hash.get('t')) table.open({ step: Number(hash.get('t')) }); // ссылка может сразу открыть таблицу
  if (hash.get('bt')) battleView.open(hash.get('bt')); // ссылка может сразу открыть схему сражения
  if (hash.get('r')) ctx.fitRegion(hash.get('r')); // ссылка может сразу открыть регион
  if (hash.get('l')) lessonView.start(hash.get('l'), { step: Number(hash.get('ls')) }); // ссылка на урок
  window.histlab = { ctx, map, timeline, store, editor, ai, battleView, table, search, lessons, lessonView, lessonEditor, flush: flushAll }; // для отладки из консоли
}

main().catch((e) => {
  console.error(e);
  document.getElementById('panel').innerHTML = `<div class="p-body"><h2>Не удалось запустить</h2><p class="text">${esc(e.message)}</p>
    <p class="text">Сайт нужно открывать через локальный сервер (start.bat), а не двойным щелчком по index.html.</p></div>`;
});
