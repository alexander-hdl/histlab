// Геометрия областей державы. Контуров у областей нет: каждая точка территории державы
// принадлежит области с ближайшей к ней точкой seeds (диаграмма Вороного в плоскости проекции).
import { d3 } from '../lib.js';
import { stageAt } from '../core/data.js';

const ring = (pts) => `M${pts.map((p) => `${p[0].toFixed(3)},${p[1].toFixed(3)}`).join('L')}Z`;

// bounds — габарит территории державы [[x0,y0],[x1,y1]]; рамка диаграммы берётся с запасом.
export function buildCells(regions, y, projection, bounds) {
  const points = [];
  const owner = [];
  const first = new Map(); // область → первая точка (для подписи)
  for (const r of regions) {
    for (const ll of stageAt(r, y).seeds) {
      const p = projection(ll);
      if (!p) continue;
      if (!first.has(r.id)) first.set(r.id, { xy: p, ll });
      points.push(p);
      owner.push(r.id);
    }
  }
  const [[x0, y0], [x1, y1]] = bounds;
  const pad = 0.1 * Math.max(x1 - x0, y1 - y0) + 2;
  const frame = [x0 - pad, y0 - pad, x1 + pad, y1 + pad];
  const voronoi = d3.Delaunay.from(points).voronoi(frame);
  const polys = points.map((_, i) => voronoi.cellPolygon(i));

  const d = new Map(regions.map((r) => [r.id, '']));
  const box = new Map();
  const edges = []; // только рёбра между ячейками разных областей
  const eps = (x1 - x0 + y1 - y0) * 1e-6 + 1e-6;
  const gap = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  polys.forEach((poly, i) => {
    if (!poly) return;
    const id = owner[i];
    d.set(id, d.get(id) + ring(poly));
    const b = box.get(id) || [[Infinity, Infinity], [-Infinity, -Infinity]];
    for (const [x, yy] of poly) {
      b[0][0] = Math.min(b[0][0], x); b[0][1] = Math.min(b[0][1], yy);
      b[1][0] = Math.max(b[1][0], x); b[1][1] = Math.max(b[1][1], yy);
    }
    box.set(id, b);
    for (let k = 1; k < poly.length; k++) {
      const a = poly[k - 1];
      const c = poly[k];
      const m = [(a[0] + c[0]) / 2, (a[1] + c[1]) / 2];
      const own = gap(m, points[i]);
      // сосед по ребру — та точка, что так же близка к его середине
      const j = points.findIndex((p, n) => n !== i && polys[n] && Math.abs(gap(m, p) - own) < eps);
      if (j > i && owner[j] !== id) edges.push({ a: id, b: owner[j], d: `M${a[0]},${a[1]}L${c[0]},${c[1]}` });
    }
  });

  return {
    d, box, first, edges, frame,
    // чья это точка карты
    owner(p) {
      let best = null;
      let min = Infinity;
      points.forEach((q, i) => {
        const s = (q[0] - p[0]) ** 2 + (q[1] - p[1]) ** 2;
        if (s < min) { min = s; best = owner[i]; }
      });
      return best;
    },
  };
}
