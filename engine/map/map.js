// Карта мира: суша, ареалы держав, события. Ничего не знает о содержании — рисует то, что дали.
import { d3, feature } from '../lib.js';
import { dist, activeAt, shapeAt, nameAt } from '../core/data.js';
import { fmtSpan, fmtYear, fmtYearShort } from '../core/time.js';
import { GeoLayer } from './geo.js';

const MARK_R = { 1: 3.6, 2: 5.2, 3: 7 };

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
    this.mode = null; // null | {type:'point'|'poly', ...}
    // без анимаций: по системной настройке «уменьшить движение» или с параметром still=1 в ссылке
    this.still = matchMedia('(prefers-reduced-motion: reduce)').matches || location.hash.includes('still=1');

    this.svg = d3.select(el).append('svg').attr('class', 'map-svg');
    const defs = this.svg.append('defs');
    defs.append('clipPath').attr('id', 'land-clip').append('use').attr('href', '#land-path');
    this.root = this.svg.append('g');
    this.pSphere = this.root.append('path').attr('class', 'sphere');
    this.pGrat = this.root.append('path').attr('class', 'graticule');
    this.pLand = this.root.append('path').attr('class', 'land').attr('id', 'land-path');
    this.gHalo = this.root.append('g').attr('class', 'polity-halos');
    this.gPol = this.root.append('g').attr('class', 'polities').attr('clip-path', 'url(#land-clip)');
    this.gWater = this.root.append('g').attr('class', 'water');      // реки и озёра — поверх держав, под затенением
    this.pVeil = this.root.append('path').attr('class', 'veil');      // затенение всего, что вне крупного плана
    this.pLens = this.root.append('path').attr('class', 'lens-edge'); // контур территории крупного плана
    this.gPolLabels = this.root.append('g').attr('class', 'polity-labels');
    this.gGeoMarks = this.root.append('g').attr('class', 'geo-marks'); // города и подписи рек
    this.gEvents = this.root.append('g').attr('class', 'events');
    this.gLabels = this.root.append('g').attr('class', 'event-labels');
    this.gDraw = this.root.append('g').attr('class', 'draw');

    this.projection = d3.geoNaturalEarth1().rotate([-11, 0]);
    this.path = d3.geoPath(this.projection);
    this.geo = new GeoLayer(this, this.gWater, this.gGeoMarks);
    this.zoom = d3.zoom().scaleExtent([1, 60]).on('zoom', (ev) => {
      this.t = ev.transform;
      this.k = ev.transform.k;
      this.root.attr('transform', ev.transform);
      this.renderOverlay();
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
  }

  // Высота полосы сверху, занятой фильтрами: они переносятся на новые строки, когда окно уже.
  toolsHeight() {
    const t = this.tools;
    return t ? Math.min(t.offsetTop + t.offsetHeight + 6, this.h * 0.35) : 6;
  }

  async loadLand(url) {
    try {
      const topo = await (await fetch(url)).json();
      this.land = feature(topo, topo.objects.land);
    } catch (e) {
      console.warn('Не удалось загрузить береговую линию', e);
      this.land = null;
    }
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
    this.areaSig = null;
    if (this.lens) this.lens.stale = true; // контур линзы посчитан в старой проекции
    this.fitKey = null;
    this.sphereD = this.path({ type: 'Sphere' });
    this.pSphere.attr('d', this.sphereD);
    this.pGrat.attr('d', this.path(d3.geoGraticule().step([30, 30])()));
    this.pLand.attr('d', this.land ? this.path(this.land) : null);
    this.geo.invalidate();
    this.zoom.extent([[0, 0], [w, h]]).translateExtent([[0, 0], [w, h]]);
    this.render();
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

  // Полная перерисовка: ареалы + всё, что зависит от масштаба.
  render() {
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
    this.pLens.attr('d', L ? L.d : null).classed('frozen', !!L && !L.live);
    if (L && this.fitKey !== L.key) { this.fitKey = L.key; this.fitLens(); }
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
      .on('mousemove', (ev, o) => this.tip(ev, `<b>${esc(o.name)}</b>${o.note ? `<br>${esc(o.note)}` : ''}`))
      .on('mouseleave', () => this.tip(null))
      .order();
    this.renderOverlay();
  }

  // Проекция области из среза границ (кэшируется, пока не изменится размер карты).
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
    const { state } = this.ctx.store;
    const k = this.k;
    const sel = state.selected;
    const win = state.window || 1;
    const boxes = [];
    const free = (b) => !boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]);

    // события
    const L = this.lens;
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
    this.gPolLabels.selectAll('text').data(polLabels, (o) => o.key).join('text')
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

    // ориентиры — в последнюю очередь, на оставшемся свободном месте
    this.geo.render({ k, t: this.t, w: this.w, h: this.h, boxes, free, mode: state.geo, lens: !!L });

    this.renderDraw();
  }

  tip(ev, html) {
    this.ctx.tip(!ev || this.mode ? null : { ev, html });
  }

  // ——— крупный план ———

  // «Линза» — территория, на которую наведён крупный план: её контур, название и ключ.
  // Источник — state.focus: держава пакета, область атласа или окрестности точки.
  resolveLens(y) {
    const f = this.ctx.store.state.focus;
    const prev = this.lens;
    if (!f) { this.lens = null; return; }
    const fkey = f.kind === 'polity' ? `p:${f.id}` : f.kind === 'area' ? `a:${f.name}` : `s:${f.lon},${f.lat},${f.r}`;
    let lens = null;
    if (f.kind === 'spot') {
      const geo = d3.geoCircle().center([f.lon, f.lat]).radius(f.r).precision(2)();
      lens = { key: fkey, geos: [geo], d: this.path(geo), name: 'Окрестности точки', kind: 'spot', spot: f, live: true, year: y };
    } else {
      const items = this.areas.filter((o) => (f.kind === 'polity' ? o.p && o.p.id === f.id : !o.p && o.raw === f.name));
      const polity = f.kind === 'polity' ? this.ctx.find(f.id) : null;
      if (items.length) {
        lens = { key: items.map((o) => o.key).join('+'), geos: items.map((o) => o.geo), d: items.map((o) => o.d).join(' '), name: items[0].name, note: items[0].p ? '' : items[0].note, kind: f.kind, polity, live: true, year: y };
      } else if (f.kind === 'area' && !prev && this.ctx.borders && this.ctx.borders.pending(y)) {
        this.lens = null; // срез границ ещё грузится — подождём, не сбрасывая крупный план
        return;
      } else if (f.kind === 'polity' && !polity) {
        lens = null; // державы в этой линии истории нет (например, отменена в ветке)
      } else if (prev && prev.fkey === fkey) {
        // в этом году её на карте нет — держим последние известные границы
        lens = { ...prev, live: false, polity: polity || prev.polity, stale: false, d: prev.stale ? prev.geos.map((g) => this.path(g)).join(' ') : prev.d };
      } else if (polity) {
        const yy = Math.max(polity.start, Math.min(polity.end, y));
        const g = this.geom(shapeAt(polity, yy));
        lens = { key: `p:${polity.id}@${yy}`, geos: [g.geo], d: g.d, name: nameAt(polity, yy), kind: 'polity', polity, live: activeAt(polity, y), year: yy };
      }
    }
    if (lens) {
      lens.fkey = fkey;
      lens.center = lens.kind === 'spot' ? [f.lon, f.lat] : d3.geoCentroid(lens.geos[0]);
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
      v = L.kind === 'spot'
        ? d3.geoDistance(pt, [L.spot.lon, L.spot.lat]) <= (L.spot.r * Math.PI) / 180
        : L.geos.some((g) => d3.geoContains(g, pt));
      L.has.set(key, v);
    }
    return v;
  }

  // Приблизить карту так, чтобы территория крупного плана заняла большую часть окна.
  fitLens() {
    const L = this.lens;
    if (!L) return;
    let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
    for (const g of L.geos) {
      const b = this.path.bounds(g);
      if (!Number.isFinite(b[0][0])) continue;
      x0 = Math.min(x0, b[0][0]); y0 = Math.min(y0, b[0][1]);
      x1 = Math.max(x1, b[1][0]); y1 = Math.max(y1, b[1][1]);
    }
    if (!Number.isFinite(x0)) return;
    const top = this.toolsHeight(); // сверху лежат фильтры
    const k = Math.max(1, Math.min(60, 0.8 / Math.max((x1 - x0) / this.w, (y1 - y0) / (this.h - top))));
    const t = d3.zoomIdentity.translate(this.w / 2, (this.h + top) / 2).scale(k).translate(-(x0 + x1) / 2, -(y0 + y1) / 2);
    this.go(t, 650);
  }

  // ——— навигация ———

  // Плавно (или сразу, если анимации отключены) перевести карту в положение t.
  go(t, ms) {
    if (this.still) this.svg.call(this.zoom.transform, t);
    else this.svg.transition().duration(ms).call(this.zoom.transform, t);
  }

  reset() {
    this.go(d3.zoomIdentity, 500);
  }

  // Показать прямоугольник [запад, юг, восток, север] в градусах.
  fitView([w, s, e, n]) {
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
    if (sx > m && sy > m && sx < this.w - m && sy < this.h - m) return;
    const k = Math.max(this.k, 2.2);
    const t = d3.zoomIdentity.translate(this.w / 2, this.h / 2).scale(k).translate(-p[0], -p[1]);
    this.go(t, 600);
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
      this.showHint();
      this.renderDraw();
    }
  }

  showHint() {
    const m = this.mode;
    if (!m) { this.hint.hidden = true; return; }
    const n = m.type === 'poly' ? m.pts.length : 0;
    this.hint.innerHTML = `<span>${esc(m.text)}${m.type === 'poly' ? ` Точек: ${n}.` : ''}</span>`
      + (m.type === 'poly' ? `<button class="btn btn-small" data-a="undo" ${n ? '' : 'disabled'}>Убрать точку</button><button class="btn btn-small btn-accent" data-a="done" ${n >= 3 ? '' : 'disabled'}>Готово</button>` : '')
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
      this.mode = { type, text, pts: [], resolve };
      this.el.classList.add('picking');
      this.tip(null);
      this.showHint();
    });
  }

  pickPoint(text = 'Щёлкните по карте, чтобы указать место.') { return this.start('point', text); }

  drawPolygon(text = 'Щёлкайте по карте, обводя контур.') { return this.start('poly', text); }

  renderDraw() {
    const pts = this.mode && this.mode.type === 'poly' ? this.mode.pts : [];
    const xy = pts.map((p) => this.projection(p));
    this.gDraw.selectAll('polygon').data(xy.length >= 2 ? [xy] : []).join('polygon')
      .attr('points', (d) => d.map((p) => p.join(',')).join(' '));
    this.gDraw.selectAll('circle').data(xy).join('circle')
      .attr('cx', (p) => p[0]).attr('cy', (p) => p[1]).attr('r', 4 / this.k);
  }
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
