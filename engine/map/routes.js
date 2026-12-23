// Пути на карте: походы, плавания, переселения, торговые дороги.
// Отдельный слой: линии растут вместе со шкалой времени, подписи встают только на свободное место.
import { d3 } from '../lib.js';
import { ROUTE_KINDS } from '../core/data.js';
import { fmtSpan, fmtYearShort } from '../core/time.js';
import { esc } from '../ui/dom.js';

// С какого масштаба виден путь: по значимости.
const SHOW_K = { 3: 1, 2: 1.6, 1: 3 };
const POINTS_K = 4; // подписи точек у невыбранных путей
const ORDER = { migration: 0, trade: 1, voyage: 2, campaign: 3 }; // широкая полоса — в самый низ
const STATUS = { added: 'добавлено в ветке', changed: 'изменено в ветке', removed: 'отменено в ветке' };

// Часть линии, пройденная к году y: координаты и подписанные точки. null — линия ещё не начата.
function reach(line, y) {
  if (y < line[0].year) return null;
  let i = 1;
  while (i < line.length && line[i].year <= y) i++;
  const done = line.slice(0, i);
  const coords = done.map((p) => p.at);
  const a = line[i - 1];
  const b = line[i];
  if (b && y > a.year) coords.push(d3.geoInterpolate(a.at, b.at)((y - a.year) / (b.year - a.year)));
  // откуда пришли к голове — для направления стрелки; в самом начале смотрим вперёд
  const head = coords[coords.length - 1];
  const back = coords.length > 1 ? d3.geoInterpolate(coords[coords.length - 2], head)(0.98) : null;
  return { coords, done, head, back, ahead: back ? null : d3.geoInterpolate(head, line[1].at)(0.02) };
}

export class RouteLayer {
  constructor(map, gLines, gLabels) {
    this.map = map;
    this.gLines = gLines;
    this.gHeads = gLines.append('g');
    this.gMarks = gLabels;
    this.path = d3.geoPath(map.projection);
    if (this.path.digits) this.path.digits(2);
    this.cache = new WeakMap();
    this.items = [];
    this.marks = [];
  }

  // Проекция изменилась — линии посчитаны заново.
  invalidate() {
    this.cache = new WeakMap();
  }

  // Геометрия пути в году y. Торговый путь и закончившийся путь показаны целиком.
  geom(r, y) {
    const full = r.kind === 'trade' || y >= r.end;
    const key = full ? 'full' : y;
    let g = this.cache.get(r);
    if (g && g.key === key) return g;
    const lines = [];
    for (const line of r.lines) {
      const part = full ? reach(line, Infinity) : reach(line, y);
      if (part) lines.push(part);
    }
    const coords = lines.filter((l) => l.coords.length > 1).map((l) => l.coords);
    g = { key, lines, d: coords.length ? this.path({ type: 'MultiLineString', coordinates: coords }) : null };
    this.cache.set(r, g);
    return g;
  }

  // Какие пути и с какой силой видны в этом году и при этом масштабе.
  visible(y) {
    const { ctx } = this.map;
    const { state } = ctx.store;
    const found = state.selected ? ctx.find(state.selected) : null;
    const sel = found && found._kind === 'route' ? found : null;
    const list = state.routes === 'off' ? [] : ctx.visible().routes.slice();
    if (sel && !list.some((r) => r.id === sel.id)) list.push(sel); // выбранный путь виден всегда
    const fade = Math.max(10, state.window);
    const out = [];
    for (const r of list) {
      const on = !!sel && sel.id === r.id;
      if (y < r.start) continue;
      let opacity = 1;
      if (r.kind === 'trade') {
        if (y > r.end && !on) continue;
      } else if (y > r.end && !on) {
        if (y - r.end > fade) continue;
        opacity = 0.7 - 0.55 * ((y - r.end) / fade);
      }
      if (!on && this.map.k < SHOW_K[r.weight || 2]) continue;
      if (sel && !on) opacity *= 0.3;
      out.push({ r, on, opacity, g: this.geom(r, y) });
    }
    return out.sort((a, b) => a.on - b.on || ORDER[a.r.kind] - ORDER[b.r.kind]);
  }

  // Линии и стрелки. Подписи — отдельно: сначала begin(), затем labels(), в конце commit().
  draw() {
    const { map } = this;
    const k = map.k;
    const y = Math.round(map.ctx.store.state.year);
    this.items = this.visible(y);
    const cls = (o) => `route k-${o.r.kind} st-${o.r._status}${o.on ? ' selected' : ''}`;
    const g = this.gLines.selectAll('g.route').data(this.items, (o) => o.r.id).join((enter) => {
      const n = enter.insert('g', () => this.gHeads.node()).attr('class', 'route');
      n.append('path').attr('class', 'under');
      n.append('path').attr('class', 'line');
      n.append('path').attr('class', 'hit');
      return n;
    });
    g.attr('class', cls).attr('data-id', (o) => o.r.id).style('opacity', (o) => o.opacity);
    g.select('path.under').attr('d', (o) => o.g.d);
    g.select('path.line').attr('d', (o) => o.g.d);
    g.select('path.hit').attr('d', (o) => o.g.d)
      .on('click', (ev, o) => this.click(ev, o))
      .on('mousemove', (ev, o) => this.hover(ev, o))
      .on('mouseleave', () => map.tip(null));
    g.order();
    this.gHeads.raise();

    const heads = [];
    for (const o of this.items) {
      if (o.r.kind === 'trade') continue;
      o.g.lines.forEach((l, i) => {
        const xy = map.projection(l.head);
        const other = map.projection(l.back || l.ahead);
        if (!xy || !other) return;
        let dx = l.back ? xy[0] - other[0] : other[0] - xy[0];
        const dy = l.back ? xy[1] - other[1] : other[1] - xy[1];
        if (Math.abs(dx) > map.w / 2) dx = -dx; // соседняя точка оказалась за краем карты
        heads.push({ o, key: `${o.r.id}:${i}`, xy, angle: (Math.atan2(dy, dx) * 180) / Math.PI });
      });
    }
    this.gHeads.selectAll('path.head').data(heads, (h) => h.key).join('path')
      .attr('class', (h) => `head ${cls(h.o)}`)
      .attr('d', 'M6,0L-4,-4.5L-1.5,0L-4,4.5Z')
      .attr('transform', (h) => `translate(${h.xy[0]},${h.xy[1]}) scale(${(h.o.on ? 1.35 : 1) / k}) rotate(${h.angle})`)
      .style('opacity', (h) => h.o.opacity)
      .on('click', (ev, h) => this.click(ev, h.o))
      .on('mousemove', (ev, h) => this.hover(ev, h.o))
      .on('mouseleave', () => map.tip(null));
    this.heads = heads;
  }

  click(ev, o) {
    if (this.map.mode) return;
    ev.stopPropagation();
    clearTimeout(this.map.clickTimer);
    this.map.ctx.select(o.r.id);
  }

  hover(ev, o) {
    const r = o.r;
    this.map.tip(ev, `<b>${esc(r.title)}</b><br>${esc(ROUTE_KINDS[r.kind].title)} · ${esc(fmtSpan(r.start, r.end, r.approx))}${STATUS[r._status] ? `<br>${STATUS[r._status]}` : ''}`);
  }

  begin() {
    this.marks = [];
    this.dots = [];
  }

  screen(ll) {
    const xy = this.map.projection(ll);
    if (!xy) return null;
    const sx = this.map.t.applyX(xy[0]);
    const sy = this.map.t.applyY(xy[1]);
    return sx < 4 || sy < 4 || sx > this.map.w - 4 || sy > this.map.h - 4 ? null : { xy, sx, sy };
  }

  // Подписать точку: пробуем четыре положения; false — свободного места нет.
  place(at, text, cls, key, o, boxes, free) {
    const s = this.screen(at);
    if (!s) return false;
    const tw = text.length * (cls === 'name' ? 6.4 : 5.6) + 4;
    const spots = [
      { box: [s.sx + 8, s.sy - 7, s.sx + 8 + tw, s.sy + 7], x: 8, y: 4, anchor: 'start' },
      { box: [s.sx - 8 - tw, s.sy - 7, s.sx - 8, s.sy + 7], x: -8, y: 4, anchor: 'end' },
      { box: [s.sx - tw / 2, s.sy - 22, s.sx + tw / 2, s.sy - 8], x: 0, y: -11, anchor: 'middle' },
      { box: [s.sx - tw / 2, s.sy + 8, s.sx + tw / 2, s.sy + 22], x: 0, y: 19, anchor: 'middle' },
    ];
    const spot = spots.find((p) => free(p.box));
    if (!spot) return false;
    boxes.push(spot.box);
    this.marks.push({ key, cls, text, o, xy: s.xy, ...spot });
    return true;
  }

  // selected: true — только выбранный путь (его подписи важнее подписей событий), false — остальные.
  labels(boxes, free, selected) {
    const list = this.items.filter((o) => o.on === selected).reverse()
      .sort((a, b) => (b.r.weight || 2) - (a.r.weight || 2) || b.opacity - a.opacity);
    // стрелки не закрываем
    for (const h of this.heads) {
      if (h.o.on !== selected) continue;
      const sx = this.map.t.applyX(h.xy[0]);
      const sy = this.map.t.applyY(h.xy[1]);
      boxes.push([sx - 5, sy - 5, sx + 5, sy + 5]);
    }
    for (const o of list) {
      const { r } = o;
      const title = r.title.length > 44 ? r.title.slice(0, 42) + '…' : r.title;
      // название — у головы пути, у торгового — у середины; не вышло — пробуем другую ветвь
      o.g.lines.some((l) => this.place(r.kind === 'trade' ? l.coords[Math.floor(l.coords.length / 2)] : l.head,
        title, 'name', `${r.id}:name`, o, boxes, free));
      if (!o.on && this.map.k < POINTS_K) continue;
      const seen = new Set();
      for (const l of o.g.lines) {
        for (const p of l.done) {
          const id = p.label && `${p.label}|${p.at}`;
          if (!id || seen.has(id)) continue;
          seen.add(id);
          const s = this.screen(p.at);
          if (!s) continue;
          this.dots.push({ key: `${r.id}:${id}`, o, xy: s.xy });
          const text = p.dated && r.kind !== 'trade' ? `${p.label} · ${fmtYearShort(p.year)}` : p.label;
          this.place(p.at, text, 'point', `${r.id}:${id}`, o, boxes, free);
        }
      }
    }
  }

  commit() {
    const k = this.map.k;
    const move = (d) => `translate(${d.xy[0]},${d.xy[1]}) scale(${1 / k})`;
    this.gMarks.selectAll('circle').data(this.dots, (d) => d.key).join('circle')
      .attr('class', (d) => `route-dot k-${d.o.r.kind} st-${d.o.r._status}`)
      .attr('r', 2.6).attr('transform', move).style('opacity', (d) => d.o.opacity);
    this.gMarks.selectAll('text').data(this.marks, (d) => `${d.cls}:${d.key}`).join('text')
      .attr('class', (d) => `route-label ${d.cls} k-${d.o.r.kind} st-${d.o.r._status}${d.o.on ? ' selected' : ''}`)
      .attr('transform', move)
      .attr('x', (d) => d.x).attr('y', (d) => d.y).attr('text-anchor', (d) => d.anchor)
      .style('opacity', (d) => Math.max(0.55, d.o.opacity))
      .text((d) => d.text);
  }
}
