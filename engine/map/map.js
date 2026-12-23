// Карта мира: суша, ареалы держав, события. Ничего не знает о содержании — рисует то, что дали.
import { d3, feature } from '../lib.js';
import { dist, activeAt, shapeAt, nameAt, stageAt } from '../core/data.js';
import { fmtSpan, fmtYear, fmtYearShort } from '../core/time.js';
import { GeoLayer } from './geo.js';
import { RouteLayer } from './routes.js';
import { buildCells } from './regions.js';
import { collect, pathData, LOW_K } from './detail.js';
import { PerfBadge } from './perf.js';

const MARK_R = { 1: 3.6, 2: 5.2, 3: 7 };
// с какого масштаба виден исторический город: по рангу
const PLACE_K = { 1: 1.8, 2: 3.2, 3: 5.5 };
const STATUS = { added: 'добавлено в ветке', changed: 'изменено в ветке', removed: 'отменено в ветке' };
// облегчённая береговая линия для общего вида (tools/build_lowres.py)
const LAND_LOW = 'vendor/land-lowres.json';
const SETTLE_MS = 120; // столько тишины после жеста — и ставим подробности

// Сглаживание грубого многоугольника (алгоритм Чайкина) и приведение к GeoJSON.
function ringToGeo(poly) {
  let pts = poly.map((p) => [p[0], p[1]]);
  for (let i = 1; i < pts.length; i++) {
    while (pts[i][0] - pts[i - 1][0] > 180) pts[i][0] -= 360;
    while (pts[i][0] - pts[i - 1][0] < -180) pts[i][0] += 360;
  }
  for (let k = 0; k < 2; k++) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      out.push([a[0] * 0.75 + b[0] * 0.25, a[1] * 0.75 + b[1] * 0.25]);
      out.push([a[0] * 0.25 + b[0] * 0.75, a[1] * 0.25 + b[1] * 0.75]);
    }
    pts = out;
  }
  pts.push(pts[0]);
  let geo = { type: 'Polygon', coordinates: [pts] };
  // d3 считает площадь на сфере: «вывернутый» контур занимает больше полусферы — разворачиваем обход.
  if (d3.geoArea(geo) > 2 * Math.PI) geo = { type: 'Polygon', coordinates: [pts.slice().reverse()] };
  return geo;
}

export class WorldMap {
  constructor(el, ctx) {
    this.el = el;
    this.ctx = ctx;
    this.k = 1;
    this.t = d3.zoomIdentity;
    this.geoCache = new WeakMap();
    this.areaCache = new WeakMap();
    this.mode = null; // null | {type:'point'|'poly', ...}
    // задаются снаружи (уроки): сколько карты закрыто плашкой, сдвиг карты пользователем, смена размера
    this.pad = null;
    this.onUserMove = null;
    this.onResize = null;
    // без анимаций: по системной настройке «уменьшить движение» или с параметром still=1 в ссылке
    this.still = matchMedia('(prefers-reduced-motion: reduce)').matches || location.hash.includes('still=1');

    this.svg = d3.select(el).append('svg').attr('class', 'map-svg');
    const defs = this.svg.append('defs');
    defs.append('clipPath').attr('id', 'land-clip').append('use').attr('href', '#land-path');
    // контур державы, разделённой на области, и ячейки выбранной области
    this.pTerr = defs.append('clipPath').attr('id', 'terr-clip').append('path');
    this.pCells = defs.append('clipPath').attr('id', 'cells-clip').append('path');
    this.root = this.svg.append('g');
    this.pSphere = this.root.append('path').attr('class', 'sphere');
    this.pGrat = this.root.append('path').attr('class', 'graticule');
    this.pLand = this.root.append('path').attr('class', 'land').attr('id', 'land-path');
    this.gHalo = this.root.append('g').attr('class', 'polity-halos');
    this.gPol = this.root.append('g').attr('class', 'polities').attr('clip-path', 'url(#land-clip)');
    this.gRegions = this.root.append('g').attr('class', 'regions').attr('clip-path', 'url(#land-clip)')
      .append('g').attr('clip-path', 'url(#terr-clip)');
    this.gRegFill = this.gRegions.append('g');
    this.gRegEdge = this.gRegions.append('g');
    this.gWater = this.root.append('g').attr('class', 'water');      // реки и озёра — поверх держав, под затенением
    this.pVeil = this.root.append('path').attr('class', 'veil');      // затенение всего, что вне крупного плана
    // крупный план области: затенение остальной части державы
    this.pVeilIn = this.root.append('g').attr('clip-path', 'url(#terr-clip)').append('path').attr('class', 'veil');
    this.pLens = this.root.append('path').attr('class', 'lens-edge'); // контур территории крупного плана
    // контур области: рёбра ячеек внутри державы и контур державы внутри ячеек
    this.pRegEdge = this.root.append('g').attr('clip-path', 'url(#terr-clip)').append('path').attr('class', 'lens-edge');
    this.pRegRim = this.root.append('g').attr('clip-path', 'url(#cells-clip)').append('path').attr('class', 'lens-edge');
    const gRoutes = this.root.append('g').attr('class', 'routes');     // походы, плавания, переселения, торговые пути
    this.gPolLabels = this.root.append('g').attr('class', 'polity-labels');
    this.gGeoMarks = this.root.append('g').attr('class', 'geo-marks'); // города и подписи рек
    this.gPlaces = this.root.append('g').attr('class', 'places');     // исторические города
    const gRouteMarks = this.root.append('g').attr('class', 'route-marks');
    this.gEvents = this.root.append('g').attr('class', 'events');
    this.gLabels = this.root.append('g').attr('class', 'event-labels');
    this.gDraw = this.root.append('g').attr('class', 'draw');

    this.projection = d3.geoNaturalEarth1().rotate([-11, 0]);
    this.path = d3.geoPath(this.projection);
    this.geo = new GeoLayer(this, this.gWater, this.gGeoMarks);
    this.routes = new RouteLayer(this, gRoutes, gRouteMarks);
    // Карта сдвигается сразу; подписи — не чаще раза в кадр; подробность контуров — после жеста.
    this.drawn = null;   // какие контуры сейчас в DOM: { low, rect }
    this.frameId = 0;
    this.settleId = 0;
    this.overlayDirty = false;
    this.perf = location.hash.includes('perf=1') ? new PerfBadge(el, this.svg) : null;
    this.zoom = d3.zoom().scaleExtent([1, 60])
      .on('start', () => {
        clearTimeout(this.settleId);
        this.perf?.start();
      })
      .on('zoom', (ev) => {
        this.t = ev.transform;
        this.k = ev.transform.k;
        this.root.attr('transform', ev.transform);
        this.overlayDirty = true;
        // без анимаций программный переход заканчивается сразу, как и раньше
        if (this.still && !ev.sourceEvent) this.renderOverlay();
        else if (!this.frameId) this.frameId = requestAnimationFrame(() => this.frame());
        if (ev.sourceEvent) this.onUserMove?.();
      })
      .on('end', () => {
        clearTimeout(this.settleId);
        this.perf?.stop();
        if (this.still) this.settle();
        else this.settleId = setTimeout(() => this.settle(), SETTLE_MS);
      });
    this.svg.call(this.zoom).on('dblclick.zoom', null);
    this.svg.on('click', (ev) => this.onClick(ev));
    // двойной щелчок — крупный план окрестностей точки; чем сильнее приближена карта, тем меньше радиус
    this.svg.on('dblclick', (ev) => {
      clearTimeout(this.clickTimer);
      if (this.mode) return;
      const ll = this.lonLat(ev);
      if (ll) this.ctx.focus({ kind: 'spot', lon: ll[0], lat: ll[1], r: Math.round(Math.max(1, Math.min(8, 9 / this.k)) * 10) / 10 });
    });

    this.tooltip = document.getElementById('tooltip');
    this.hint = document.getElementById('map-hint');
    this.tools = el.parentElement.querySelector('.map-tools');
    const ro = new ResizeObserver(() => this.resize());
    ro.observe(el);
    if (this.tools) ro.observe(this.tools);
    // в узком окне фильтры лежат в одну строку — колесо мыши листает её вбок
    for (const row of this.tools ? this.tools.children : []) {
      row.addEventListener('wheel', (ev) => {
        if (row.scrollWidth <= row.clientWidth) return;
        ev.preventDefault();
        row.scrollLeft += ev.deltaY || ev.deltaX;
      }, { passive: false });
    }
  }

  // Высота полосы сверху, занятой фильтрами: они переносятся на новые строки, когда окно уже.
  toolsHeight() {
    const t = this.tools;
    return t ? Math.min(t.offsetTop + t.offsetHeight + 6, this.h * 0.35) : 6;
  }

  async loadLand(url) {
    const low = fetch(LAND_LOW).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    try {
      const topo = await (await fetch(url)).json();
      this.land = feature(topo, topo.objects.land);
    } catch (e) {
      console.warn('Не удалось загрузить береговую линию', e);
      this.land = null;
    }
    this.landLow = await low; // нет файла — на всех масштабах полный контур
    this.resize();
  }

  // Реки, озёра и города подгружаются после всего остального: карта не ждёт их.
  async loadGeo(cfg) {
    await this.geo.load(cfg);
    this.render();
  }

  resize() {
    const w = this.el.clientWidth;
    const h = this.el.clientHeight;
    if (!w || !h) return;
    this.w = w;
    this.h = h;
    this.svg.attr('width', w).attr('height', h);
    // сверху оставляем место под фильтры, чтобы они не закрывали сушу
    this.projection.fitExtent([[6, this.toolsHeight()], [w - 6, h - 6]], { type: 'Sphere' });
    this.geoCache = new WeakMap();
    this.areaCache = new WeakMap();
    this.areaSig = null;
    this.regionSig = null;
    if (this.lens) this.lens.stale = true; // контур линзы посчитан в старой проекции
    this.fitKey = null;
    this.sphereD = this.path({ type: 'Sphere' });
    this.pSphere.attr('d', this.sphereD);
    this.pGrat.attr('d', this.path(d3.geoGraticule().step([30, 30])()));
    this.landParts = null;
    this.landLowD = null;
    this.drawn = null;
    this.geo.invalidate();
    this.routes.invalidate();
    this.zoom.extent([[0, 0], [w, h]]).translateExtent([[0, 0], [w, h]]);
    this.detail();
    this.render();
    this.onResize?.();
  }

  geom(shape) {
    let g = this.geoCache.get(shape);
    if (!g) {
      const geo = ringToGeo(shape.poly);
      const b = this.path.bounds(geo);
      g = { geo, d: this.path(geo), c: this.path.centroid(geo), w: b[1][0] - b[0][0], h: b[1][1] - b[0][1] };
      this.geoCache.set(shape, g);
    }
    return g;
  }

  color(item) {
    return this.ctx.colorOf(item);
  }

  // ——— подробность контуров ———

  // Экран в координатах карты; pad — запас в долях экрана.
  viewRect(pad = 0) {
    const { t, w, h } = this;
    return [t.invertX(-w * pad), t.invertY(-h * pad), t.invertX(w * (1 + pad)), t.invertY(h * (1 + pad))];
  }

  // Поставить в DOM контуры, подходящие к масштабу и положению. Полные — с запасом в пол-экрана.
  detail() {
    if (!this.w) return;
    const low = this.k < LOW_K;
    this.drawn = { low, rect: low ? null : this.viewRect(0.5) };
    this.drawLand();
    this.geo.detail(this.drawn);
  }

  drawLand() {
    const { low, rect } = this.drawn;
    let d = null;
    if (this.land && low && this.landLow) d = this.landLowD || (this.landLowD = this.path(this.landLow));
    else if (this.land) d = pathData(this.landParts || (this.landParts = collect(this.projection, this.land)), rect, true);
    if (this.pLand.attr('d') !== d) this.pLand.attr('d', d);
  }

  // Во время жеста контуры не трогаем, пока экран не вышел за то, что нарисовано.
  frame() {
    this.frameId = 0;
    if (this.drawn?.rect) {
      const v = this.viewRect();
      const r = this.drawn.rect;
      if (v[0] < r[0] || v[1] < r[1] || v[2] > r[2] || v[3] > r[3]) this.detail();
    }
    if (this.overlayDirty) this.renderOverlay();
  }

  // Жест закончился: подробности под новый вид и, если ещё не было, расстановка подписей.
  settle() {
    clearTimeout(this.settleId);
    this.settleId = 0;
    if (this.frameId) cancelAnimationFrame(this.frameId);
    this.frameId = 0;
    this.detail();
    if (this.overlayDirty) this.renderOverlay();
  }

  // Немедленно привести карту в итоговое состояние (проверки, снимки).
  flush() {
    if (this.settleId || this.frameId || this.overlayDirty) this.settle();
  }

  // Полная перерисовка: ареалы + всё, что зависит от масштаба.
  render() {
    if (this.perf) this.perf.time('renderMs', () => this.draw());
    else this.draw();
  }

  draw() {
    if (!this.w) return;
    const { state } = this.ctx.store;
    const y = Math.round(state.year);
    const view = this.ctx.visible();
    this.areas = this.collectAreas(view, y);
    // long — многовековые процессы: они «идут» почти всегда, поэтому не должны заслонять точечные события
    // ghost — в крупном плане показываем и события этой территории из других эпох, бледными метками
    this.resolveLens(y);
    const L = this.lens;
    this.evs = view.events.map((e) => {
      const d = dist(e, y);
      return { e, d, inside: L ? this.lensHas(e) : true, ghost: d > state.window, long: (e.end ?? e.year) - e.year > 150, xy: this.projection([e.lon, e.lat]) };
    })
      .filter((o) => o.xy && (!o.ghost || (L && o.inside)))
      .sort((a, b) => b.ghost - a.ghost || b.d - a.d || a.e.weight - b.e.weight);
    this.pVeil.attr('d', L ? `${this.sphereD} ${L.d}` : null);
    this.pLens.attr('d', L && L.kind !== 'region' ? L.d : null).classed('frozen', !!L && !L.live);
    this.renderRegions(y);
    // приближаем заново, только если сменилась сама территория, а не деление внутри неё
    if (L && this.fitKey !== L.fit) { this.fitKey = L.fit; this.fitLens(); }
    if (!L) this.fitKey = null;

    const sel = state.selected;
    const cls = (o) => `pol ${o.cls}${o.p && sel === o.p.id ? ' selected' : ''}`;
    // пока набор областей тот же, DOM не трогаем — при ходе времени это сотни контуров
    const sig = this.areas.map((o) => o.key + o.cls + (o.color || '')).join('|') + '#' + sel;
    if (sig === this.areaSig) { this.renderOverlay(); return; }
    this.areaSig = sig;
    this.gHalo.selectAll('path').data(this.areas.filter((o) => o.halo), (o) => o.key).join('path')
      .attr('class', (o) => `halo ${cls(o)}`)
      .attr('d', (o) => o.d)
      .style('--c', (o) => o.color)
      .order();
    this.gPol.selectAll('path').data(this.areas, (o) => o.key).join('path')
      .attr('class', (o) => `fill ${cls(o)}`)
      .attr('d', (o) => o.d)
      .style('--c', (o) => o.color)
      .on('click', (ev, o) => {
        if (this.mode) return;
        ev.stopPropagation();
        // небольшая задержка, чтобы двойной щелчок (крупный план точки) не срабатывал ещё и как одиночный
        clearTimeout(this.clickTimer);
        this.clickTimer = setTimeout(() => this.ctx.focus(o.p ? { kind: 'polity', id: o.p.id } : { kind: 'area', name: o.raw }), 230);
      })
      .on('mousemove', (ev, o) => this.tip(ev, areaTip(o)))
      .on('mouseleave', () => this.tip(null))
      .order();
    this.renderOverlay();
  }

  // Проекция области из среза границ (кэшируется, пока не изменится размер карты).
  // Площадь области атласа на экране (кэшируется вместе с геометрией).
  pieceArea(geo) {
    let a = this.areaCache.get(geo);
    if (a === undefined) { a = this.path.area(geo); this.areaCache.set(geo, a); }
    return a;
  }

  fgeom(f) {
    let g = this.geoCache.get(f);
    if (!g) {
      const c = f.properties.c ? this.projection(f.properties.c) : null;
      g = { d: this.path(f.geometry), c, size: (Math.sqrt(f.properties.a || 0) * this.w) / 300 };
      this.geoCache.set(f, g);
    }
    return g;
  }

  // Что закрашивать на карте в году y. Три источника:
  //   1) области из среза исторических границ, привязанные к державам пакета — цветные, по ним можно щёлкать;
  //   2) остальные области среза — нейтральные, только название;
  //   3) державы пакета, которых нет в срезе (или чьи границы заданы веткой), — условными ареалами.
  collectAreas(view, y) {
    const { state } = this.ctx.store;
    const borders = this.ctx.borders;
    const mode = borders ? state.areas : state.areas === 'off' ? 'off' : 'blobs';
    const credit = document.getElementById('map-credit');
    const areas = [];
    const covered = new Set();
    const snap = mode === 'borders' ? borders.get(y) : null;
    if (credit) {
      const parts = [snap ? `Границы: ${borders.cfg.credit || 'атлас'} · срез ${fmtYear(snap.year)}`
        : mode === 'borders' && borders.pending(y) ? 'Границы загружаются…' : ''];
      // города на карте — нынешние, с нынешними названиями: об этом надо говорить прямо
      if (this.geo.ready && state.geo === 'all') parts.push('города — современные, для ориентира');
      credit.textContent = parts.filter(Boolean).join(' · ');
    }
    if (snap) {
      const inView = new Map(view.polities.map((p) => [p.id, p]));
      const inWorld = new Map(this.ctx.world().polities.map((p) => [p.id, p]));
      const alt = !!this.ctx.branch() && state.viewMode !== 'real';
      const biggest = new Map();
      snap.features.forEach((f, i) => {
        const pr = f.properties;
        const ids = borders.ids(pr.n);
        let p = null;
        for (const id of ids) {
          const v = inView.get(id);
          if (v && activeAt(v, y)) { p = v; break; }
        }
        // границы перерисованы в ветке — вместо области из атласа будет ареал ветки
        if (p && p._status === 'changed' && p._orig && p.shapes !== p._orig.shapes) return;
        if (!p && alt) {
          // державы, которой в ветке уже нет (отменена или пала раньше), на карте быть не должно
          const gone = ids.some((id) => {
            const w = inWorld.get(id);
            return w && (w._status === 'removed' || w._status === 'changed') && activeAt(w._orig || w, y);
          });
          if (gone) return;
        }
        const g = this.fgeom(f);
        if (!g.d) return;
        const item = p
          ? { key: `f${snap.year}:${i}`, geo: f.geometry, d: g.d, c: g.c, size: g.size, p, name: nameAt(p, y), note: fmtSpan(p.start, p.end), color: this.color(p), cls: `st-${p._status} kind-${p.kind}`, halo: false }
          : { key: `f${snap.year}:${i}`, geo: f.geometry, raw: pr.n, d: g.d, c: g.c, size: g.size, p: null, name: borders.label(pr.n), note: pr.s ? `в составе: ${borders.label(pr.s)}` : '', color: null, cls: 'neutral', halo: false };
        areas.push(item);
        if (p) {
          covered.add(p.id);
          const b = biggest.get(p.id);
          if (!b || b.size < item.size) biggest.set(p.id, item);
        }
      });
      // Культура, от которой в срезе атласа остались одни обрывки (атлас показывает отдельные народы),
      // рисуется ещё и своим условным ареалом: иначе её крупный план и области рассыпаются.
      const sum = new Map();
      for (const it of areas) if (it.p && it.p.kind === 'culture') sum.set(it.p.id, (sum.get(it.p.id) || 0) + this.pieceArea(it.geo));
      for (const [id, a] of sum) {
        const g = this.geom(shapeAt(inView.get(id), y));
        if (g.area === undefined) g.area = this.path.area(g.geo);
        if (a < 0.35 * g.area) { covered.delete(id); biggest.delete(id); }
      }
      for (const it of areas) it.label = !it.p || biggest.get(it.p.id) === it;
    }
    if (mode !== 'off') {
      for (const p of view.polities) {
        if (!activeAt(p, y) || covered.has(p.id)) continue;
        const g = this.geom(shapeAt(p, y));
        if (!g.d) continue;
        areas.push({ key: `p:${p.id}@${shapeAt(p, y).from}`, geo: g.geo, d: g.d, c: g.c, size: Math.max(g.w, g.h * 0.8), p, name: nameAt(p, y), note: fmtSpan(p.start, p.end), color: this.color(p), cls: `st-${p._status} kind-${p.kind}${snap ? ' over' : ''}`, halo: true, label: true });
      }
    }
    // нейтральные — в самый низ, затем от крупных к мелким, чтобы малые державы не терялись под большими
    return areas.sort((a, b) => (a.p ? 1 : 0) - (b.p ? 1 : 0) || b.size - a.size);
  }

  // Маркеры и подписи: их размер на экране не должен зависеть от масштаба карты.
  renderOverlay() {
    if (!this.evs) return;
    this.overlayDirty = false;
    if (this.perf) this.perf.time('overlayMs', () => this.layoutOverlay());
    else this.layoutOverlay();
  }

  layoutOverlay() {
    const { state } = this.ctx.store;
    const k = this.k;
    const sel = state.selected;
    const win = state.window || 1;
    const boxes = [];
    const free = (b) => !boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);

    // события
    const L = this.lens;
    const places = this.shownPlaces(); // исторические города этого года и масштаба
    const symbol = (o) => {
      const r = (MARK_R[o.e.weight] || 4) * (o.ghost ? 0.72 : 1);
      const type = o.e._status === 'added' ? d3.symbolDiamond : d3.symbolCircle;
      return d3.symbol(type, Math.PI * r * r * (o.e._status === 'added' ? 1.5 : 1))();
    };
    const evOpacity = (o) => (sel === o.e.id ? 1 : o.ghost ? 0.55 : (L && !o.inside ? 0.3 : 1) * (o.long && o.d === 0 ? 0.6 : 1 - 0.72 * (o.d / win)));
    const ev = this.gEvents.selectAll('g.ev').data(this.evs, (o) => o.e.id).join((enter) => {
      const g = enter.append('g').attr('class', 'ev');
      g.append('circle').attr('class', 'ring');
      g.append('path').attr('class', 'dot');
      return g;
    })
      .attr('class', (o) => `ev st-${o.e._status}${o.d === 0 ? ' now' : ''}${o.ghost ? ' ghost' : ''}${sel === o.e.id ? ' selected' : ''}`)
      .attr('transform', (o) => `translate(${o.xy[0]},${o.xy[1]}) scale(${1 / k})`)
      .style('--c', (o) => this.color(o.e))
      .style('opacity', evOpacity)
      .on('click', (e, o) => { if (!this.mode) { e.stopPropagation(); clearTimeout(this.clickTimer); this.ctx.select(o.e.id, { jump: o.ghost }); } })
      .on('mousemove', (e, o) => this.tip(e, `<b>${esc(o.e.title)}</b><br>${fmtSpan(o.e.year, o.e.end, o.e.approx)} · ${esc(o.e.place || '')}`))
      .on('mouseleave', () => this.tip(null));
    ev.select('path.dot').attr('d', symbol);
    ev.select('circle.ring').attr('r', (o) => (MARK_R[o.e.weight] || 4) + 4);
    ev.order();

    this.routes.draw();
    this.routes.begin();

    // подписи областей — раньше подписей держав: в крупном плане они важнее
    const regLabels = [];
    for (const o of (L && this.cells ? this.cells : [])) {
      const sx = this.t.applyX(o.xy[0]);
      const sy = this.t.applyY(o.xy[1]);
      const tw = o.name.length * 6.6 + 4;
      if (sx < 0 || sy < 0 || sx > this.w || sy > this.h) continue;
      // квадратики городов часто стоят у самой точки области — сдвигаем подпись выше или ниже
      const clear = (b) => free(b) && !places.some((c) => c.sx + 4 > b[0] && c.sx - 4 < b[2] && c.sy + 4 > b[1] && c.sy - 4 < b[3]);
      const dy = [0, -14, 14, -28, 28].find((d) => clear([sx - tw / 2, sy + d - 8, sx + tw / 2, sy + d + 8]));
      if (dy === undefined) continue;
      boxes.push([sx - tw / 2, sy + dy - 8, sx + tw / 2, sy + dy + 8]);
      regLabels.push({ ...o, dy });
    }
    this.gPolLabels.selectAll('text.reg-label').data(regLabels, (o) => o.id).join('text')
      .attr('class', (o) => `reg-label st-${o.r._status}${L.region && L.region.id === o.id ? ' on' : ''}`)
      .attr('transform', (o) => `translate(${o.xy[0]},${o.xy[1]}) scale(${1 / k})`)
      .attr('y', (o) => o.dy + 4)
      .text((o) => o.name);

    // подписи держав
    // сначала державы пакета, потом нейтральные области атласа; внутри — от крупных к мелким
    const polLabels = (this.areas || [])
      .filter((o) => o.label && o.c && Number.isFinite(o.c[0]) && o.size * k > (o.p ? 54 : 96))
      .sort((a, b) => (b.p ? 1 : 0) - (a.p ? 1 : 0) || b.size - a.size)
      .map((o) => {
        const sx = this.t.applyX(o.c[0]);
        const sy = this.t.applyY(o.c[1]);
        const tw = o.name.length * (o.p ? 6.6 : 5.8);
        const box = [sx - tw / 2, sy - 8, sx + tw / 2, sy + 8];
        if (sx < 0 || sy < 0 || sx > this.w || sy > this.h || !free(box)) return null;
        boxes.push(box);
        return o;
      }).filter(Boolean);
    this.gPolLabels.selectAll('text.pol-label').data(polLabels, (o) => o.key).join('text')
      .attr('class', (o) => `pol-label ${o.p ? `st-${o.p._status}` : 'neutral'}`)
      .attr('transform', (o) => `translate(${o.c[0]},${o.c[1]}) scale(${1 / k})`)
      .style('--c', (o) => o.color)
      .text((o) => o.name);

    // подписи событий: сначала выбранное, затем важные и близкие по времени
    for (const o of this.evs) {
      const r = (MARK_R[o.e.weight] || 4) + 2;
      const sx = this.t.applyX(o.xy[0]);
      const sy = this.t.applyY(o.xy[1]);
      boxes.push([sx - r, sy - r, sx + r, sy + r]);
    }
    for (const c of places) boxes.push([c.sx - 4, c.sy - 4, c.sx + 4, c.sy + 4]);
    this.routes.labels(boxes, free, true); // выбранный путь подписываем раньше событий
    // в крупном плане подписываем всё, что внутри территории (и события других эпох — с годом), а внешнее не подписываем
    const cand = this.evs.filter((o) => sel === o.e.id || (L ? o.inside : o.e.weight >= 2 || o.d <= win * 0.4 || k > 3))
      .sort((a, b) => (sel === b.e.id) - (sel === a.e.id) || a.ghost - b.ghost || a.long - b.long || b.e.weight - a.e.weight || a.d - b.d)
      .slice(0, L ? 70 : 40);
    const labels = [];
    for (const o of cand) {
      const r = (MARK_R[o.e.weight] || 4) + 3;
      const sx = this.t.applyX(o.xy[0]);
      const sy = this.t.applyY(o.xy[1]);
      if (sx < -20 || sy < -20 || sx > this.w + 20 || sy > this.h + 20) continue;
      const title = o.ghost ? `${fmtYearShort(o.e.year)} · ${o.e.title}` : o.e.title;
      const max = L ? 46 : 34;
      const text = title.length > max ? title.slice(0, max - 2) + '…' : title;
      const tw = text.length * 6.3 + 4;
      const right = [sx + r, sy - 8, sx + r + tw, sy + 8];
      const left = [sx - r - tw, sy - 8, sx - r, sy + 8];
      const side = free(right) ? 1 : free(left) ? -1 : 0;
      if (!side && sel !== o.e.id) continue;
      boxes.push(side >= 0 ? right : left);
      labels.push({ o, text, dx: (side >= 0 ? 1 : -1) * r, anchor: side >= 0 ? 'start' : 'end' });
    }
    this.gLabels.selectAll('text').data(labels, (l) => l.o.e.id).join('text')
      .attr('class', (l) => `ev-label st-${l.o.e._status}${l.o.ghost ? ' ghost' : ''}${sel === l.o.e.id ? ' selected' : ''}`)
      .attr('transform', (l) => `translate(${l.o.xy[0]},${l.o.xy[1]}) scale(${1 / k})`)
      .attr('x', (l) => l.dx).attr('y', 4).attr('text-anchor', (l) => l.anchor)
      .style('opacity', (l) => (sel === l.o.e.id ? 1 : l.o.ghost ? 0.75 : l.o.long && l.o.d === 0 ? 0.65 : 1 - 0.6 * (l.o.d / win)))
      .text((l) => l.text);

    this.renderPlaces(places, boxes, free);
    this.routes.labels(boxes, free, false);
    this.routes.commit();

    // ориентиры — в последнюю очередь, на оставшемся свободном месте
    this.geo.render({ k, t: this.t, w: this.w, h: this.h, boxes, free, mode: state.geo, lens: !!L, skip: places.map((c) => [c.p.lon, c.p.lat]) });

    this.renderDraw();
  }

  // Города, которые надо показать: существуют в этом году, достаточно крупны для масштаба и попадают в окно.
  shownPlaces() {
    const { state } = this.ctx.store;
    const y = Math.round(state.year);
    const L = this.lens;
    const out = [];
    for (const p of this.ctx.places) {
      if (!activeAt(p, y) || (p.region && !state.regions.has(p.region))) continue;
      const inside = !L || this.lensHas(p);
      if (!(L && inside) && this.k < (PLACE_K[p.rank] || PLACE_K[3]) / (L ? 1.5 : 1)) continue;
      const xy = this.projection([p.lon, p.lat]);
      if (!xy) continue;
      const sx = this.t.applyX(xy[0]);
      const sy = this.t.applyY(xy[1]);
      if (sx < 4 || sy < 4 || sx > this.w - 4 || sy > this.h - 4) continue;
      out.push({ p, xy, sx, sy, inside, name: nameAt(p, y) });
    }
    return out.sort((a, b) => b.inside - a.inside || (a.p.rank || 3) - (b.p.rank || 3));
  }

  // Квадратик виден всегда, подпись — если для неё нашлось место.
  renderPlaces(list, boxes, free) {
    const k = this.k;
    const L = this.lens;
    for (const c of list) {
      const tw = c.name.length * 6 + 4;
      const spots = [
        { box: [c.sx + 6, c.sy - 7, c.sx + 6 + tw, c.sy + 7], x: 6, y: 4, anchor: 'start' },
        { box: [c.sx - 6 - tw, c.sy - 7, c.sx - 6, c.sy + 7], x: -6, y: 4, anchor: 'end' },
        { box: [c.sx - tw / 2, c.sy + 10, c.sx + tw / 2, c.sy + 24], x: 0, y: 21, anchor: 'middle' },
        { box: [c.sx - tw / 2, c.sy - 24, c.sx + tw / 2, c.sy - 10], x: 0, y: -13, anchor: 'middle' },
      ];
      // город, открытый крупным планом, подписан всегда
      c.label = spots.find((s) => free(s.box)) || (L && L.place && L.place.id === c.p.id ? spots[2] : null);
      if (c.label) boxes.push(c.label.box);
    }
    const g = this.gPlaces.selectAll('g.place').data(list, (c) => c.p.id).join((enter) => {
      const n = enter.append('g').attr('class', 'place');
      n.append('rect').attr('class', 'hit').attr('x', -7).attr('y', -7).attr('width', 14).attr('height', 14);
      n.append('rect').attr('class', 'mark').attr('x', -3).attr('y', -3).attr('width', 6).attr('height', 6);
      n.append('text');
      return n;
    });
    g.attr('class', (c) => `place r${c.p.rank || 3} st-${c.p._status}${c.inside ? '' : ' out'}${L && L.place && L.place.id === c.p.id ? ' on' : ''}`)
      .attr('transform', (c) => `translate(${c.xy[0]},${c.xy[1]}) scale(${1 / k})`)
      .on('click', (ev, c) => {
        if (this.mode) return;
        ev.stopPropagation();
        clearTimeout(this.clickTimer);
        this.clickTimer = setTimeout(() => this.ctx.focus({ kind: 'place', id: c.p.id }), 230);
      })
      .on('mousemove', (ev, c) => this.tip(ev, `<b>${esc(c.name)}</b><br>${esc(c.p.open ? `с ${fmtYear(c.p.start, c.p.approx)}` : fmtSpan(c.p.start, c.p.end, c.p.approx))}${STATUS[c.p._status] ? `<br>${STATUS[c.p._status]}` : ''}`))
      .on('mouseleave', () => this.tip(null));
    g.select('text').text((c) => (c.label ? c.name : ''))
      .attr('x', (c) => (c.label ? c.label.x : 0)).attr('y', (c) => (c.label ? c.label.y : 0))
      .attr('text-anchor', (c) => (c.label ? c.label.anchor : 'start'));
    g.order();
  }

  // ——— области державы ———

  // Деление показывается в крупном плане державы или её области, если в этом году действуют хотя бы две области.
  renderRegions(y) {
    const L = this.lens;
    const sel = L && L.kind === 'region' ? L.region.id : null;
    const show = L && L.cellData;
    const sig = show ? `${L.key}|${L.d}` : '';
    if (sig === this.regionSig) return;
    this.regionSig = sig;
    const C = show ? L.cellData : null;
    const list = !show || (sel === null && L.regions.length < 2) ? [] : L.regions.map((r) => ({
      id: r.id, r, d: C.d.get(r.id), name: nameAt(r, y), xy: C.first.has(r.id) ? C.first.get(r.id).xy : null,
    })).filter((o) => o.d && o.xy);
    this.cells = list;
    this.pTerr.attr('d', show ? L.terr : null);
    this.pCells.attr('d', sel ? C.d.get(sel) : null);
    this.gRegFill.selectAll('path').data(list, (o) => o.id).join('path')
      .attr('class', (o) => `reg-cell st-${o.r._status}${o.id === sel ? ' on' : ''}`)
      .attr('d', (o) => o.d)
      .on('click', (ev, o) => {
        if (this.mode) return;
        ev.stopPropagation();
        clearTimeout(this.clickTimer);
        const other = this.foreignAt(ev);
        const target = !other ? { kind: 'region', id: o.id } : other.p ? { kind: 'polity', id: other.p.id } : { kind: 'area', name: other.raw };
        this.clickTimer = setTimeout(() => this.ctx.focus(target), 230);
      })
      .on('mousemove', (ev, o) => {
        const other = this.foreignAt(ev);
        ev.currentTarget.classList.toggle('pass', !!other); // над чужой заливкой ячейку не подсвечиваем
        this.tip(ev, other ? areaTip(other) : `<b>${esc(o.name)}</b><br>${esc(o.r.kind || '')}${STATUS[o.r._status] ? ` · ${STATUS[o.r._status]}` : ''}`);
      })
      .on('mouseleave', () => this.tip(null));
    this.gRegEdge.selectAll('path').data(list.length ? [C.edges.map((e) => e.d).join('')] : []).join('path')
      .attr('class', 'reg-edge').attr('d', (d) => d);
    const [x0, y0, x1, y1] = sel ? C.frame : [];
    this.pVeilIn.attr('d', sel ? `M${x0},${y0}H${x1}V${y1}H${x0}Z${C.d.get(sel)}` : null);
    this.pRegEdge.attr('d', sel ? C.edges.filter((e) => e.a === sel || e.b === sel).map((e) => e.d).join('') || null : null);
    this.pRegRim.attr('d', sel ? L.terr : null);
  }

  // Чужая заливка под курсором: что открылось бы здесь без ячеек, если это не сама держава крупного плана.
  // Ячейки лежат поверх всех держав и иначе перехватывали бы щелчки по соседям на той же земле.
  foreignAt(ev) {
    const layer = this.gPol.node();
    const top = document.elementsFromPoint(ev.clientX, ev.clientY).find((n) => n.parentNode === layer);
    const o = top && d3.select(top).datum();
    return o && !(o.p && o.p.id === this.lens?.polity?.id) ? o : null;
  }

  // Из чего складывается крупный план державы. Если дорисован условный ареал (halo), обрывки атласа
  // в контур не входят; на самой карте они остаются.
  lensItems(id) {
    const all = this.areas.filter((o) => o.p && o.p.id === id);
    const whole = all.filter((o) => o.halo);
    return whole.length ? whole : all;
  }

  // Территория державы в году y: области атласа с карты, иначе — её условный ареал.
  territory(polity, y) {
    const items = this.lensItems(polity.id);
    if (items.length) return { key: items.map((o) => o.key).join('+'), geos: items.map((o) => o.geo), d: items.map((o) => o.d).join(' ') };
    const s = shapeAt(polity, y);
    const g = this.geom(s);
    return { key: `p:${polity.id}@${s.from}`, geos: [g.geo], d: g.d };
  }

  bounds(geos) {
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const g of geos) {
      const b = this.path.bounds(g);
      if (!Number.isFinite(b[0][0])) continue;
      x0 = Math.min(x0, b[0][0]); y0 = Math.min(y0, b[0][1]);
      x1 = Math.max(x1, b[1][0]); y1 = Math.max(y1, b[1][1]);
    }
    return Number.isFinite(x0) ? [[x0, y0], [x1, y1]] : null;
  }

  // Добавить к линзе деление на области; возвращает часть ключа, меняющуюся вместе с набором областей и этапами.
  addCells(lens, y) {
    const regions = this.ctx.regionsOf(lens.polity.id, y);
    const b = this.bounds(lens.geos);
    if (!b || regions.length < (lens.kind === 'region' ? 1 : 2)) return '';
    lens.regions = regions;
    lens.terr = lens.d;
    lens.cellData = buildCells(regions, y, this.projection, b);
    return regions.map((r) => `${r.id}@${stageAt(r, y).from}:${nameAt(r, y)}:${r._status}:${stageAt(r, y).seeds}`).join(',');
  }

  // В чьей державе и области лежит точка в текущем году (для «хлебных крошек» города).
  locate(lon, lat) {
    const y = Math.round(this.ctx.store.state.year);
    // берег в атласе грубый, и приморский город может оказаться «в море» — тогда ищем в четверти-половине градуса
    const owned = (this.areas || []).filter((o) => o.p).sort((a, b) => a.size - b.size);
    let hit = null;
    for (const r of [0, 0.25, 0.5]) {
      const near = r ? [[r, 0], [-r, 0], [0, r], [0, -r]] : [[0, 0]];
      hit = owned.find((o) => near.some(([dx, dy]) => d3.geoContains(o.geo, [lon + dx, lat + dy])));
      if (hit) break;
    }
    if (!hit) return {};
    const regions = this.ctx.regionsOf(hit.p.id, y);
    let region = null;
    if (regions.length) {
      const C = buildCells(regions, y, this.projection, this.bounds([hit.geo]));
      const id = C.owner(this.projection([lon, lat]));
      region = regions.find((r) => r.id === id) || null;
    }
    return { polity: hit.p, region };
  }

  tip(ev, html) {
    this.ctx.tip(!ev || this.mode ? null : { ev, html });
  }

  // ——— крупный план ———

  // «Линза» — территория, на которую наведён крупный план: её контур, название и ключ.
  // Источник — state.focus: держава пакета или её область, город, область атласа или окрестности точки.
  resolveLens(y, f = this.ctx.store.state.focus) {
    const prev = this.lens;
    if (!f) { this.lens = null; return; }
    const fkey = f.kind === 'area' ? `a:${f.name}` : f.kind === 'spot' ? `s:${f.lon},${f.lat},${f.r}` : `${f.kind}:${f.id}`;
    let lens = null;
    const region = f.kind === 'region' ? this.ctx.regions.find((r) => r.id === f.id) : null;
    if (f.kind === 'region') {
      const polity = region ? this.ctx.find(region.parent) : null;
      if (polity && activeAt(polity, y) && activeAt(region, y)) {
        const t = this.territory(polity, y);
        lens = { geos: t.geos, d: t.d, kind: 'region', polity, region, name: nameAt(region, y), live: true, year: y };
        const sig = this.addCells(lens, y);
        if (sig) {
          lens.fit = `${fkey}|${t.key}|${stageAt(region, y).from}`;
          lens.key = `${fkey}|${t.key}#${sig}`;
        } else lens = null;
      }
      if (!lens && region) {
        // области (или самой державы) в этом году нет — возвращаемся к державе
        const back = { kind: 'polity', id: region.parent };
        queueMicrotask(() => this.ctx.store.set({ focus: back }));
        this.resolveLens(y, back);
        return;
      }
    } else if (f.kind === 'place') {
      const p = this.ctx.places.find((x) => x.id === f.id);
      if (p) {
        const r = p.r || 1.2;
        const geo = d3.geoCircle().center([p.lon, p.lat]).radius(r).precision(2)();
        const live = activeAt(p, y);
        const name = nameAt(p, y);
        lens = { key: `${fkey}|${name}|${live}|${p.lon},${p.lat}`, fit: fkey, geos: [geo], d: this.path(geo), name, kind: 'place', place: p, spot: { lon: p.lon, lat: p.lat, r }, live, year: y };
      }
    } else if (f.kind === 'spot') {
      const geo = d3.geoCircle().center([f.lon, f.lat]).radius(f.r).precision(2)();
      lens = { key: fkey, fit: fkey, geos: [geo], d: this.path(geo), name: 'Окрестности точки', kind: 'spot', spot: f, live: true, year: y };
    } else {
      const items = f.kind === 'polity' ? this.lensItems(f.id) : this.areas.filter((o) => !o.p && o.raw === f.name);
      const polity = f.kind === 'polity' ? this.ctx.find(f.id) : null;
      if (items.length) {
        const t = items.map((o) => o.key).join('+');
        lens = { key: t, fit: t, geos: items.map((o) => o.geo), d: items.map((o) => o.d).join(' '), name: items[0].name, note: items[0].p ? '' : items[0].note, kind: f.kind, polity, live: true, year: y };
      } else if (f.kind === 'area' && !prev && this.ctx.borders && this.ctx.borders.pending(y)) {
        this.lens = null; // срез границ ещё грузится — подождём, не сбрасывая крупный план
        return;
      } else if (f.kind === 'polity' && !polity) {
        lens = null; // державы в этой линии истории нет (например, отменена в ветке)
      } else if (prev && prev.fkey === fkey) {
        // в этом году её на карте нет — держим последние известные границы
        lens = { ...prev, key: prev.fit, cellData: null, regions: null, live: false, polity: polity || prev.polity, stale: false, d: prev.stale ? prev.geos.map((g) => this.path(g)).join(' ') : prev.d };
      } else if (polity) {
        const yy = Math.max(polity.start, Math.min(polity.end, y));
        const g = this.geom(shapeAt(polity, yy));
        lens = { key: `p:${polity.id}@${yy}`, fit: `p:${polity.id}@${yy}`, geos: [g.geo], d: g.d, name: nameAt(polity, yy), kind: 'polity', polity, live: activeAt(polity, y), year: yy };
      }
    }
    // деление державы на области
    if (lens && lens.kind === 'polity' && lens.live && lens.polity) {
      const sig = this.addCells(lens, y);
      lens.key = sig ? `${lens.fit}#${sig}` : lens.fit;
    }
    if (lens) {
      lens.fkey = fkey;
      lens.center = lens.spot ? [lens.spot.lon, lens.spot.lat] : lens.region ? stageAt(lens.region, y).seeds[0] : d3.geoCentroid(lens.geos[0]);
      lens.has = prev && prev.key === lens.key ? prev.has : new Map();
    } else {
      queueMicrotask(() => this.ctx.store.set({ focus: null })); // показывать нечего — выходим из крупного плана
    }
    this.lens = lens;
  }

  // Лежит ли событие внутри территории крупного плана.
  lensHas(e) {
    const L = this.lens;
    if (!L) return true;
    const key = `${e.id}:${e.lon}:${e.lat}`;
    let v = L.has.get(key);
    if (v === undefined) {
      const pt = [e.lon, e.lat];
      v = L.spot
        ? d3.geoDistance(pt, [L.spot.lon, L.spot.lat]) <= (L.spot.r * Math.PI) / 180
        : L.geos.some((g) => d3.geoContains(g, pt));
      // в крупном плане области — только то, что ближе к её точкам, чем к соседским
      if (v && L.kind === 'region') v = L.cellData.owner(this.projection(pt)) === L.region.id;
      L.has.set(key, v);
    }
    return v;
  }

  // Приблизить карту так, чтобы территория крупного плана заняла большую часть окна.
  fitLens() {
    const L = this.lens;
    if (!L) return;
    let box = this.bounds(L.geos);
    if (!box) return;
    // держава с дальним куском на другом краю карты (Россия с Аляской за 180-м меридианом):
    // приближаем к основной части, а не ко всей ширине мира
    if (box[1][0] - box[0][0] > this.w * 0.6) box = this.mainBounds(L.geos) || box;
    let [[x0, y0], [x1, y1]] = box;
    // область — пересечение габаритов её ячеек и державы
    const cell = L.kind === 'region' && L.cellData.box.get(L.region.id);
    if (cell) {
      x0 = Math.max(x0, cell[0][0]); y0 = Math.max(y0, cell[0][1]);
      x1 = Math.min(x1, cell[1][0]); y1 = Math.min(y1, cell[1][1]);
    }
    const a = this.freeRect(); // сверху лежат фильтры, во время урока ещё и плашка
    const k = Math.max(1, Math.min(60, 0.8 / Math.max((x1 - x0) / a.w, (y1 - y0) / a.h)));
    const t = d3.zoomIdentity.translate(a.cx, a.cy).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    this.go(t, 650);
  }

  // Габарит самой большой части территории и частей рядом с ней; далёкие куски не учитываются.
  mainBounds(geos) {
    const parts = [];
    for (const g of geos) {
      const polys = g.type === 'MultiPolygon' ? g.coordinates : g.type === 'Polygon' ? [g.coordinates] : [];
      for (const c of polys) {
        const poly = { type: 'Polygon', coordinates: c };
        const b = this.path.bounds(poly);
        if (Number.isFinite(b[0][0])) parts.push({ b, a: this.path.area(poly) });
      }
    }
    if (parts.length < 2) return null;
    parts.sort((p, q) => q.a - p.a);
    const main = parts[0].b;
    const mx = (main[0][0] + main[1][0]) / 2;
    const out = [[...main[0]], [...main[1]]];
    for (const { b } of parts.slice(1)) {
      if (Math.abs((b[0][0] + b[1][0]) / 2 - mx) > this.w * 0.3) continue;
      out[0][0] = Math.min(out[0][0], b[0][0]); out[0][1] = Math.min(out[0][1], b[0][1]);
      out[1][0] = Math.max(out[1][0], b[1][0]); out[1][1] = Math.max(out[1][1], b[1][1]);
    }
    return out;
  }

  // ——— навигация ———

  // Плавно (или сразу, если анимации отключены) перевести карту в положение t.
  go(t, ms) {
    if (this.still) this.svg.call(this.zoom.transform, t);
    else this.svg.transition().duration(ms).call(this.zoom.transform, t);
  }

  reset() {
    this.onUserMove?.();
    this.go(d3.zoomIdentity, 500);
  }

  // Часть карты, не закрытая фильтрами и плашкой урока, в пикселях.
  freeRect() {
    const { left = 0, bottom = 0 } = this.pad?.() || {};
    const top = this.toolsHeight();
    const w = Math.max(80, this.w - left);
    const h = Math.max(80, this.h - top - bottom);
    return { x: left, y: top, w, h, cx: left + w / 2, cy: top + h / 2 };
  }

  // Natural Earth: широта зависит только от высоты, а долгота вдоль параллели растёт равномерно.
  // Отсюда точная пара showBox / viewBox: прямоугольник меряется по средним линиям.
  boxX(lon, lat) {
    const cx = this.projection([11, 0])[0];
    return cx + ((this.projection([190.999, lat])[0] - cx) * (lon - 11)) / 180;
  }

  // Показать прямоугольник [запад, юг, восток, север] или 'world' в свободной части карты.
  showBox(box, { animate = true } = {}) {
    if (!this.w) return;
    const a = this.freeRect();
    let t;
    if (box === 'world') {
      const pad = this.pad?.() || {};
      if (!pad.left && !pad.bottom) t = d3.zoomIdentity;
      else {
        const [[x0, y0], [x1, y1]] = this.path.bounds({ type: 'Sphere' });
        const k = Math.min(1, a.w / (x1 - x0), a.h / (y1 - y0));
        t = d3.zoomIdentity.translate(a.cx, a.cy).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
      }
    } else {
      let [w, s, e, n] = box;
      // шов карты — по 169° з. д.: вид, пересекающий его, прижимаем к большей части
      const span = e - w;
      w = ((((w + 169) % 360) + 360) % 360) - 169;
      e = w + span;
      if (e > 191) {
        // обе части малы (вид через весь Тихий океан) — честнее показать весь мир, там видны оба берега
        if (Math.max(191 - w, e - 191) < span * 0.7) { this.showBox('world', { animate }); return; }
        if (191 - w >= e - 191) e = 191;
        else { e -= 360; w = -169; }
      }
      const mid = (s + n) / 2;
      const x0 = this.boxX(w, mid);
      const x1 = this.boxX(e, mid);
      const y0 = this.projection([11, n])[1];
      const y1 = this.projection([11, s])[1];
      const k = Math.max(0.5, Math.min(60, Math.min(a.w / Math.max(1, x1 - x0), a.h / Math.max(1, y1 - y0))));
      t = d3.zoomIdentity.translate(a.cx, a.cy).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    }
    this.svg.interrupt();
    if (animate) this.go(t, 700);
    else {
      this.svg.call(this.zoom.transform, t);
      this.flush();
    }
  }

  // Что сейчас видно: [запад, юг, восток, север], до десятых.
  viewBox() {
    if (!this.w) return null;
    const a = this.freeRect();
    const cx = this.projection([11, 0])[0];
    const top = this.projection([11, 90])[1];
    const bottom = this.projection([11, -90])[1];
    const lat = (sy) => {
      const y = Math.max(top, Math.min(bottom, this.t.invertY(sy)));
      return Math.max(-90, Math.min(90, this.projection.invert([cx, y])[1]));
    };
    const n = lat(a.y);
    const s = lat(a.y + a.h);
    const mid = (s + n) / 2;
    const half = this.projection([190.999, mid])[0] - cx;
    const lon = (sx) => Math.max(-169, Math.min(191, 11 + ((this.t.invertX(sx) - cx) / half) * 180));
    const r = (v) => Math.round(v * 10) / 10;
    let w = r(lon(a.x));
    let e = r(lon(a.x + a.w));
    if (w < -180 || e > 360) { w = -169; e = 191; }
    return [w, r(s), e, r(n)];
  }

  // Показать прямоугольник [запад, юг, восток, север] в градусах.
  fitView([w, s, e, n]) {
    this.onUserMove?.();
    const pts = [];
    for (let i = 0; i <= 8; i++) {
      const lon = w + ((e - w) * i) / 8;
      const lat = s + ((n - s) * i) / 8;
      pts.push(this.projection([lon, s]), this.projection([lon, n]), this.projection([w, lat]), this.projection([e, lat]));
    }
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const k = Math.max(1, Math.min(16, 0.9 / Math.max((x1 - x0) / this.w, (y1 - y0) / this.h)));
    const t = d3.zoomIdentity.translate(this.w / 2, this.h / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    this.go(t, 600);
  }

  // Подвинуть карту к точке, только если она сейчас за пределами видимой области.
  reveal(lon, lat) {
    const p = this.projection([lon, lat]);
    if (!p) return;
    const sx = this.t.applyX(p[0]);
    const sy = this.t.applyY(p[1]);
    const m = 60;
    const { left = 0, bottom = 0 } = this.pad?.() || {};
    if (sx > left + m && sy > m && sx < this.w - m && sy < this.h - bottom - m) return;
    const k = Math.max(this.k, 2.2);
    const t = d3.zoomIdentity.translate((this.w + left) / 2, (this.h - bottom) / 2).scale(k).translate(-p[0], -p[1]);
    this.go(t, 600);
  }

  // Подвинуть карту к началу пути, только если ни одна его точка сейчас не видна.
  revealRoute(r) {
    if (!this.w) return;
    const seen = r.lines.some((l) => l.some((p) => {
      const xy = this.projection(p.at);
      const sx = this.t.applyX(xy[0]);
      const sy = this.t.applyY(xy[1]);
      return sx > 0 && sy > 0 && sx < this.w && sy < this.h;
    }));
    if (!seen) this.reveal(...r.lines[0][0].at);
  }

  // ——— ввод с карты для редактора ———

  lonLat(ev) {
    const [x, y] = d3.pointer(ev, this.root.node());
    const ll = this.projection.invert([x, y]);
    // щелчок мимо земного шара даёт широту за полюсом или не число
    return ll && Number.isFinite(ll[0]) && Math.abs(ll[1]) <= 90 ? [Math.round(ll[0] * 100) / 100, Math.round(ll[1] * 100) / 100] : null;
  }

  onClick(ev) {
    if (!this.mode) {
      this.ctx.select(null);
      return;
    }
    const ll = this.lonLat(ev);
    if (!ll) return;
    if (this.mode.type === 'point') {
      this.finish(ll);
    } else {
      this.mode.pts.push(ll);
      if (this.mode.pts.length >= (this.mode.max || Infinity)) { this.finish(this.mode.pts); return; }
      this.showHint();
      this.renderDraw();
    }
  }

  showHint() {
    const m = this.mode;
    if (!m) { this.hint.hidden = true; return; }
    const many = m.type !== 'point'; // набор из нескольких точек
    const n = many ? m.pts.length : 0;
    this.hint.innerHTML = `<span>${esc(m.text)}${many ? ` Точек: ${n}.` : ''}</span>`
      + (many ? `<button class="btn btn-small" data-a="undo" ${n ? '' : 'disabled'}>Убрать точку</button><button class="btn btn-small btn-accent" data-a="done" ${n >= (m.type === 'poly' ? 3 : 1) ? '' : 'disabled'}>Готово</button>` : '')
      + '<button class="btn btn-small" data-a="cancel">Отмена</button>';
    this.hint.hidden = false;
    this.hint.onclick = (e) => {
      const a = e.target.dataset && e.target.dataset.a;
      if (a === 'cancel') this.finish(null);
      if (a === 'done') this.finish(m.pts);
      if (a === 'undo') { m.pts.pop(); this.showHint(); this.renderDraw(); }
    };
  }

  finish(result) {
    const m = this.mode;
    this.mode = null;
    this.el.classList.remove('picking');
    this.showHint();
    this.renderDraw();
    if (m) m.resolve(result);
  }

  start(type, text) {
    if (this.mode) this.finish(null);
    return new Promise((resolve) => {
      this.mode = { type, text, pts: [], resolve, max: type === 'seeds' ? 4 : 0 };
      this.el.classList.add('picking');
      this.tip(null);
      this.showHint();
    });
  }

  pickPoint(text = 'Щёлкните по карте, чтобы указать место.') { return this.start('point', text); }

  drawPolygon(text = 'Щёлкайте по карте, обводя контур.') { return this.start('poly', text); }

  pickSeeds(text = 'Щёлкните внутри области: от одной до четырёх точек.') { return this.start('seeds', text); }

  renderDraw() {
    const m = this.mode;
    const xy = (m && m.pts ? m.pts : []).map((p) => this.projection(p));
    this.gDraw.selectAll('polygon').data(m && m.type === 'poly' && xy.length >= 2 ? [xy] : []).join('polygon')
      .attr('points', (d) => d.map((p) => p.join(',')).join(' '));
    this.gDraw.selectAll('circle').data(xy).join('circle')
      .attr('cx', (p) => p[0]).attr('cy', (p) => p[1]).attr('r', 4 / this.k);
  }
}

function areaTip(o) {
  return `<b>${esc(o.name)}</b>${o.note ? `<br>${esc(o.note)}` : ''}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
