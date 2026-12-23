// Шкала времени: дорожка на каждый регион, точки событий, бегунок с «окном».
import { d3 } from '../lib.js';
import { fmtYear, fmtYearShort } from '../core/time.js';

const GUTTER = 108; // место под названия регионов
const RIGHT = 14;
const ERA_H = 18;
const LANE_H = 15;
const AXIS_H = 20;
const STEPS = [1000, 500, 250, 100, 50, 25, 10];

export class Timeline {
  constructor(el, ctx) {
    this.el = el;
    this.ctx = ctx;
    this.regions = ctx.pack.regions;
    this.height = ERA_H + this.regions.length * LANE_H + AXIS_H;
    this.svg = d3.select(el).append('svg').attr('class', 'tl-svg').attr('height', this.height);
    this.gEras = this.svg.append('g').attr('class', 'tl-eras');
    this.gLanes = this.svg.append('g').attr('class', 'tl-lanes');
    this.gAxis = this.svg.append('g').attr('class', 'tl-axis');
    this.gBranch = this.svg.append('g').attr('class', 'tl-branch');
    this.gDots = this.svg.append('g').attr('class', 'tl-dots');
    this.gCursor = this.svg.append('g').attr('class', 'tl-cursor');
    this.gCursor.append('rect').attr('class', 'tl-window');
    this.gCursor.append('line').attr('class', 'tl-line');
    this.gCursor.append('rect').attr('class', 'tl-flag');
    this.gCursor.append('text').attr('class', 'tl-flag-text');
    this.track = this.svg.append('rect').attr('class', 'tl-track');
    this.gLabels = this.svg.append('g').attr('class', 'tl-labels');

    const seek = (ev) => {
      const [x] = d3.pointer(ev, this.svg.node());
      this.ctx.goto(this.yearAt(x), { keepSelection: true });
    };
    this.track
      .on('pointerdown', (ev) => {
        try { this.track.node().setPointerCapture(ev.pointerId); } catch { /* указатель уже отпущен */ }
        this.drag = { x: ev.clientX, moved: false };
        this.ctx.store.set({ playing: false });
      })
      .on('pointermove', (ev) => {
        if (this.drag) {
          if (Math.abs(ev.clientX - this.drag.x) > 3) this.drag.moved = true;
          if (this.drag.moved) seek(ev);
        } else this.hover(ev);
      })
      .on('pointerup', (ev) => {
        const d = this.drag;
        this.drag = null;
        if (!d) return;
        // щелчок без протяжки: если под курсором точка события — выбрать его
        const hit = d.moved ? null : this.hit(ev);
        if (hit) this.ctx.select(hit.id, { jump: true });
        else seek(ev);
      })
      .on('pointerleave', () => this.ctx.tip(null));
    new ResizeObserver(() => this.resize()).observe(el);
  }

  x(year) {
    return GUTTER + this.ctx.scale.t(year) * (this.w - GUTTER - RIGHT);
  }

  yearAt(x) {
    return this.ctx.scale.year((x - GUTTER) / (this.w - GUTTER - RIGHT));
  }

  laneY(regionId) {
    const i = this.regions.findIndex((r) => r.id === regionId);
    return ERA_H + (i < 0 ? 0 : i) * LANE_H + LANE_H / 2;
  }

  resize() {
    const w = this.el.clientWidth;
    if (!w) return;
    this.w = w;
    this.svg.attr('width', w);
    this.track.attr('x', GUTTER).attr('y', 0).attr('width', w - GUTTER - RIGHT).attr('height', this.height);
    this.renderStatic();
  }

  renderStatic() {
    if (!this.w) return;
    const { pack, scale } = this.ctx;
    const state = this.ctx.store.state;
    const laneBottom = ERA_H + this.regions.length * LANE_H;

    // эпохи
    const eras = this.gEras.selectAll('g').data(pack.eras).join('g');
    eras.selectAll('*').remove();
    eras.append('rect').attr('x', (d) => this.x(d.from)).attr('y', 0)
      .attr('width', (d) => Math.max(0, this.x(d.to) - this.x(d.from) - 1)).attr('height', ERA_H - 3)
      .attr('class', (d, i) => `tl-era era-${i % 2}`);
    eras.append('text').attr('x', (d) => (this.x(d.from) + this.x(d.to)) / 2).attr('y', ERA_H - 7)
      .attr('text-anchor', 'middle')
      .text((d) => {
        const room = Math.floor((this.x(d.to) - this.x(d.from) - 8) / 6);
        return room >= d.title.length ? d.title : room > 8 ? d.title.slice(0, room - 1).trimEnd() + '…' : '';
      });

    // дорожки и подписи регионов
    this.gLanes.selectAll('rect').data(this.regions).join('rect')
      .attr('x', GUTTER).attr('width', this.w - GUTTER - RIGHT)
      .attr('y', (d, i) => ERA_H + i * LANE_H).attr('height', LANE_H)
      .attr('class', (d, i) => `tl-lane lane-${i % 2}${state.regions.has(d.id) ? '' : ' off'}`);
    const lab = this.gLabels.selectAll('g').data(this.regions).join('g')
      .attr('class', (d) => `tl-label${state.regions.has(d.id) ? '' : ' off'}`)
      .attr('transform', (d, i) => `translate(0,${ERA_H + i * LANE_H})`)
      .on('click', (ev, d) => this.ctx.toggleRegion(d.id, ev.shiftKey || ev.ctrlKey || ev.altKey));
    lab.selectAll('*').remove();
    lab.append('title').text((d) => `${d.title}: показать только этот регион (Shift — добавить или убрать)`);
    lab.append('rect').attr('width', GUTTER - 4).attr('height', LANE_H).attr('class', 'tl-label-bg');
    lab.append('circle').attr('cx', 9).attr('cy', LANE_H / 2).attr('r', 4).style('fill', (d) => d.color);
    lab.append('text').attr('x', 19).attr('y', LANE_H / 2 + 4).text((d) => d.short);

    // ось: шаг подбирается отдельно для каждого отрезка нелинейной шкалы
    const ticks = [];
    for (let i = 1; i < scale.stops.length; i++) {
      const [y0] = scale.stops[i - 1];
      const [y1] = scale.stops[i];
      const pxPerYear = (this.x(y1) - this.x(y0)) / (y1 - y0);
      const minGap = y0 < 0 ? 84 : 46; // подписи «до н.э.» шире
      const step = STEPS.slice().reverse().find((s) => s * pxPerYear >= minGap) || 1000;
      for (let y = Math.ceil(y0 / step) * step; y < y1 || (i === scale.stops.length - 1 && y <= y1); y += step) {
        ticks.push(y === 0 ? 1 : y);
      }
    }
    const uniq = [...new Set(ticks)];
    const tk = this.gAxis.selectAll('g').data(uniq).join('g').attr('transform', (y) => `translate(${this.x(y)},0)`);
    tk.selectAll('*').remove();
    tk.append('line').attr('y1', ERA_H).attr('y2', laneBottom + 4);
    tk.append('text').attr('y', laneBottom + 15).attr('text-anchor', 'middle').text((y) => fmtYearShort(y === 1 ? 1 : y));
    // на стыках отрезков шкалы деления сходятся вплотную: подпись, налезающую на предыдущую, пропускаем
    let right = -Infinity;
    const x = (y) => this.x(y);
    tk.select('text').each(function (y) {
      const half = this.getComputedTextLength() / 2;
      if (x(y) - half < right + 4) this.remove();
      else right = x(y) + half;
    });

    // развилка активной ветки
    const br = this.ctx.branch();
    const showBranch = br && state.viewMode !== 'real';
    this.gBranch.selectAll('*').remove();
    if (showBranch) {
      const bx = this.x(br.divergence.year);
      this.gBranch.append('rect').attr('x', bx).attr('y', ERA_H).attr('width', Math.max(0, this.w - RIGHT - bx))
        .attr('height', laneBottom - ERA_H).style('fill', br.color).attr('class', 'tl-branch-zone');
      this.gBranch.append('line').attr('x1', bx).attr('x2', bx).attr('y1', 2).attr('y2', laneBottom)
        .style('stroke', br.color).attr('class', 'tl-branch-line');
      this.gBranch.append('path').attr('d', `M${bx - 5},2 L${bx + 5},2 L${bx},10 Z`).style('fill', br.color);
    }

    // события
    const view = this.ctx.visible();
    this.dots = view.events.map((e) => ({ e, x: this.x(e.year), y: this.laneY(e.region) }));
    // в крупном плане события вне территории приглушаются — на шкале остаётся хронология самого места
    const lens = this.ctx.lens();
    const out = (e) => !!lens && !this.ctx.lensHas(e);
    const spans = this.dots.filter((d) => d.e.end != null && d.e.end !== d.e.year);
    this.gDots.selectAll('line').data(spans, (d) => d.e.id).join('line')
      .attr('x1', (d) => d.x).attr('x2', (d) => this.x(d.e.end)).attr('y1', (d) => d.y).attr('y2', (d) => d.y)
      .style('stroke', (d) => this.ctx.colorOf(d.e)).attr('class', (d) => `tl-span st-${d.e._status}${d.e.end - d.e.year > 150 ? ' long' : ''}${out(d.e) ? ' out' : ''}`);
    this.gDots.selectAll('circle').data(this.dots, (d) => d.e.id).join('circle')
      .attr('cx', (d) => d.x).attr('cy', (d) => d.y).attr('r', (d) => 1.4 + d.e.weight * 0.9)
      .style('--c', (d) => this.ctx.colorOf(d.e))
      .attr('class', (d) => `tl-dot st-${d.e._status}${state.selected === d.e.id ? ' selected' : ''}${out(d.e) ? ' out' : ''}`);
    this.renderCursor();
  }

  renderCursor() {
    if (!this.w) return;
    const { year, window: win } = this.ctx.store.state;
    const x = this.x(year);
    const x0 = this.x(year - win);
    const x1 = this.x(year + win);
    const bottom = ERA_H + this.regions.length * LANE_H;
    this.gCursor.select('.tl-window').attr('x', x0).attr('width', Math.max(2, x1 - x0)).attr('y', ERA_H).attr('height', bottom - ERA_H);
    this.gCursor.select('.tl-line').attr('x1', x).attr('x2', x).attr('y1', 0).attr('y2', bottom + 4);
    const label = fmtYear(year);
    const tw = label.length * 6.6 + 12;
    const fx = Math.max(GUTTER, Math.min(this.w - RIGHT - tw, x - tw / 2));
    this.gCursor.select('.tl-flag').attr('x', fx).attr('y', 0).attr('width', tw).attr('height', ERA_H - 2).attr('rx', 3);
    this.gCursor.select('.tl-flag-text').attr('x', fx + tw / 2).attr('y', ERA_H - 6).attr('text-anchor', 'middle').text(label);
  }

  hit(ev) {
    if (!this.dots) return null;
    const [x, y] = d3.pointer(ev, this.svg.node());
    let best = null;
    let bd = 7;
    for (const d of this.dots) {
      if (Math.abs(d.y - y) > LANE_H / 2) continue;
      const dx = Math.abs(d.x - x);
      if (dx < bd || (dx === bd && best && d.e.weight > best.weight)) { bd = dx; best = d.e; }
    }
    return best;
  }

  hover(ev) {
    const e = this.hit(ev);
    this.track.classed('over-dot', !!e);
    this.ctx.tip(e ? { ev, html: `<b>${escapeHtml(e.title)}</b><br>${fmtYear(e.year, e.approx)}` } : null);
  }
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
