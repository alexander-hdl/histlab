// Ориентиры на карте: реки, озёра и современные города.
// Необязательный слой базовой карты (как береговая линия): нет файлов — карта работает как раньше.
import { d3 } from '../lib.js';
import { collect, pathData, thin } from './detail.js';

// Ярусы по рангу Natural Earth: чем мельче река или озеро, тем при большем приближении они появляются.
const TIERS = [
  { rank: 3, k: 1, w: 1.15 },
  { rank: 5, k: 2.2, w: 0.95 },
  { rank: 7, k: 4.5, w: 0.75 },
  { rank: 99, k: 9, w: 0.6 },
];
// С какого масштаба подписывать: индекс — ранг объекта.
const CITY_K = [2.6, 3, 4, 5.5, 8, 11, 12, 14, 16, 16, 16];
const RIVER_K = [2.4, 2.4, 3, 4, 5.5, 7, 9, 12, 16, 22];
const LAKE_K = [2.6, 4, 5.5, 8, 11, 14, 18];
const at = (list, i) => list[Math.min(i, list.length - 1)];

export class GeoLayer {
  constructor(map, gWater, gMarks) {
    this.map = map;
    this.gWater = gWater;
    this.gMarks = gMarks;
    this.ready = false;
    this.ver = 0;
    this.lod = { low: true, rect: null };
    this.tiers = TIERS.map((t) => {
      const g = gWater.append('g').attr('class', 'tier').style('display', 'none');
      return { ...t, g, pRiver: g.append('path').attr('class', 'river').style('stroke-width', t.w), pLake: g.append('path').attr('class', 'lake'), lines: [], polys: [], ver: -1, parts: null, shown: false };
    });
    this.places = [];
    this.labels = [];
  }

  async load(cfg) {
    const get = (u) => (u ? fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null) : null);
    const [rv, lk, pl] = await Promise.all([get(cfg.rivers), get(cfg.lakes), get(cfg.places)]);
    const tierOf = (rank) => this.tiers.find((t) => rank <= t.rank);
    for (const r of (rv && rv.rivers) || []) {
      tierOf(r.r).lines.push(...r.l);
      if (r.n) this.labels.push({ n: r.n, ll: r.at, need: at(RIVER_K, r.r), size: r.len || 0, cls: 'river' });
    }
    for (const l of (lk && lk.lakes) || []) {
      // d3 считает на сфере: «вывернутый» контур закрасил бы всю карту — на всякий случай проверяем обход
      let rings = l.p;
      if (d3.geoArea({ type: 'Polygon', coordinates: rings }) > 2 * Math.PI) rings = rings.map((ring) => ring.slice().reverse());
      tierOf(l.r).polys.push(rings);
      if (l.n) this.labels.push({ n: l.n, ll: l.at, need: at(LAKE_K, l.r), size: l.a || 0, cls: 'lake' });
    }
    this.labels.sort((a, b) => a.need - b.need || b.size - a.size);
    this.places = ((pl && pl.places) || []).map(([lon, lat, n, rank]) => ({ n, ll: [lon, lat], rank, need: at(CITY_K, rank) }));
    this.ready = !!(rv || lk || pl);
    this.invalidate();
  }

  // Проекция изменилась (размер окна) — всё пересчитать. Первый ярус сразу, остальные в паузах, чтобы не дёргать интерфейс.
  invalidate() {
    if (!this.ready || !this.map.w) return;
    const ver = ++this.ver;
    const proj = this.map.projection;
    for (const o of this.places) o.xy = proj(o.ll);
    for (const o of this.labels) o.xy = proj(o.ll);
    this.project(this.tiers[0]);
    let i = 1;
    const next = () => {
      if (ver !== this.ver || i >= this.tiers.length) return;
      this.project(this.tiers[i++]);
      setTimeout(next, 30);
    };
    setTimeout(next, 200);
  }

  project(t) {
    if (t.ver === this.ver) return;
    t.ver = this.ver;
    const proj = this.map.projection;
    t.parts = {
      river: collect(proj, { type: 'MultiLineString', coordinates: t.lines }),
      lake: collect(proj, { type: 'MultiPolygon', coordinates: t.polys }),
    };
    t.low = null; // облегчённые линии — по первой надобности
    this.draw(t);
  }

  // Сменилась подробность или показанная часть карты.
  detail(lod) {
    this.lod = lod;
    for (const t of this.tiers) this.draw(t);
  }

  // Контуры яруса в DOM: у скрытого — никаких, на общем виде — облегчённые, вблизи — только рядом с экраном.
  draw(t) {
    if (!t.parts) return;
    let { river, lake } = t.parts;
    const { low, rect } = this.lod;
    if (low && t.shown) {
      t.low ||= { river: thin(river, 0.3), lake: thin(lake, 0.3) };
      ({ river, lake } = t.low);
    }
    for (const [p, parts] of [[t.pRiver, river], [t.pLake, lake]]) {
      const d = t.shown ? pathData(parts, rect) : null;
      if (p.attr('d') !== d) p.attr('d', d);
    }
  }

  // mode: all — реки, озёра и города; water — без городов; off — ничего.
  // boxes/free — общий с картой учёт занятого места: ориентиры подписываются последними и никого не заслоняют.
  // skip — координаты показанных исторических городов: современный город рядом с ними не повторяем.
  render({ k, t, w, h, boxes, free, mode, lens, skip = [] }) {
    const on = this.ready && mode !== 'off';
    this.gWater.style('display', on ? null : 'none');
    if (!on) { this.gMarks.selectAll('*').remove(); return; }
    const kk = k * (lens ? 1.5 : 1); // в крупном плане подробности нужны раньше
    for (const tier of this.tiers) {
      const show = kk >= tier.k;
      if (show) this.project(tier);
      if (show !== tier.shown) { tier.shown = show; this.draw(tier); }
      tier.g.style('display', show ? null : 'none');
    }
    this.gWater.classed('far', k < 1.6);

    const seen = (o) => {
      if (!o.xy) return null;
      const sx = t.applyX(o.xy[0]);
      const sy = t.applyY(o.xy[1]);
      return sx < 4 || sy < 4 || sx > w - 4 || sy > h - 4 ? null : [sx, sy];
    };

    const cities = [];
    if (mode === 'all') {
      for (const o of this.places) {
        if (o.need > kk) break; // список отсортирован по рангу
        if (cities.length >= 45) break;
        const s = seen(o);
        if (!s) continue;
        if (skip.some((ll) => d3.geoDistance(o.ll, ll) < (0.4 * Math.PI) / 180)) continue;
        const tw = o.n.length * 5.7 + 4;
        const dot = [s[0] - 3, s[1] - 3, s[0] + 3, s[1] + 3];
        if (!free(dot)) continue;
        const right = [s[0] + 5, s[1] - 7, s[0] + 5 + tw, s[1] + 7];
        const left = [s[0] - 5 - tw, s[1] - 7, s[0] - 5, s[1] + 7];
        const side = free(right) ? 1 : free(left) ? -1 : 0;
        if (!side) continue;
        boxes.push(dot, side > 0 ? right : left);
        cities.push({ o, side });
      }
    }
    this.gMarks.selectAll('g.city').data(cities, (c) => c.o.n + c.o.ll).join((enter) => {
      const g = enter.append('g').attr('class', 'city');
      g.append('circle').attr('r', 1.9);
      g.append('text').attr('y', 3.5);
      return g;
    })
      .attr('transform', (c) => `translate(${c.o.xy[0]},${c.o.xy[1]}) scale(${1 / k})`)
      .select('text')
      .attr('x', (c) => c.side * 5).attr('text-anchor', (c) => (c.side > 0 ? 'start' : 'end'))
      .text((c) => c.o.n);

    // подписи рек и озёр; одно и то же название не повторяем ближе чем через треть экрана
    const water = [];
    const placed = new Map();
    for (const o of this.labels) {
      if (o.need > kk) break;
      if (water.length >= 28) break;
      const s = seen(o);
      if (!s) continue;
      const same = placed.get(o.n);
      if (same && same.some((p) => Math.hypot(p[0] - s[0], p[1] - s[1]) < Math.max(260, w / 3))) continue;
      const tw = o.n.length * 5.6 + 6;
      const box = [s[0] - tw / 2, s[1] - 7, s[0] + tw / 2, s[1] + 7];
      if (!free(box)) continue;
      boxes.push(box);
      if (same) same.push(s); else placed.set(o.n, [s]);
      water.push(o);
    }
    this.gMarks.selectAll('text.water-label').data(water, (o) => o.cls + o.n + o.ll).join('text')
      .attr('class', (o) => `water-label ${o.cls}`)
      .attr('transform', (o) => `translate(${o.xy[0]},${o.xy[1]}) scale(${1 / k})`)
      .attr('y', 3.5)
      .text((o) => o.n);
  }
}
