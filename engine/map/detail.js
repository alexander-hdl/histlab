// Подробность контуров по масштабу: на общем виде — облегчённые линии, вблизи — полные,
// но только то, что рядом с экраном: перерисовывать невидимое браузеру дорого.
import { d3 } from '../lib.js';

export const LOW_K = 2.5; // до этого масштаба хватает облегчённых контуров

// Спроецированные контуры по отдельности: точки и габарит каждого.
export function collect(projection, geo) {
  const parts = [];
  let cur = null;
  const end = () => {
    if (cur && cur.pts.length > 1) parts.push(cur);
    cur = null;
  };
  d3.geoPath(projection, {
    moveTo(x, y) { end(); cur = { pts: [[x, y]], closed: false, box: null, d: null }; },
    lineTo(x, y) { cur.pts.push([x, y]); },
    closePath() { cur.closed = true; },
    arc() {},
  })(geo);
  end();
  for (const p of parts) p.box = bounds(p.pts);
  return parts;
}

function bounds(pts) {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of pts) {
    if (x < x0) x0 = x;
    if (x > x1) x1 = x;
    if (y < y0) y0 = y;
    if (y > y1) y1 = y;
  }
  return [x0, y0, x1, y1];
}

const num = (v) => Math.round(v * 1000) / 1000;
const line = (pts, closed) => `M${pts.map((p) => `${num(p[0])},${num(p[1])}`).join('L')}${closed ? 'Z' : ''}`;

// Атрибут d из тех контуров, что задевают прямоугольник r = [x0, y0, x1, y1] (без r — из всех).
// cut: замкнутый контур, выходящий за прямоугольник, ещё и обрезается по нему (алгоритм Сазерленда — Ходжмана):
// материк — один контур на полмира. Швы от обрезки лежат на краю прямоугольника, то есть за экраном.
export function pathData(parts, r = null, cut = false) {
  let out = '';
  for (const p of parts) {
    const [x0, y0, x1, y1] = p.box;
    if (r && (x1 < r[0] || x0 > r[2] || y1 < r[1] || y0 > r[3])) continue;
    if (r && cut && p.closed && (x0 < r[0] || x1 > r[2] || y0 < r[1] || y1 > r[3])) {
      const pts = clip(p.pts, r);
      if (pts.length > 2) out += line(pts, true);
    } else out += p.d || (p.d = line(p.pts, p.closed));
  }
  return out || null;
}

function clip(pts, r) {
  const sides = [[0, r[0], 1], [1, r[1], 1], [0, r[2], -1], [1, r[3], -1]];
  for (const [axis, v, sign] of sides) {
    const out = [];
    let a = pts[pts.length - 1];
    let inA = a && (a[axis] - v) * sign >= 0;
    for (const b of pts) {
      const inB = (b[axis] - v) * sign >= 0;
      if (inA !== inB) {
        const t = (v - a[axis]) / (b[axis] - a[axis]);
        out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      }
      if (inB) out.push(b);
      a = b;
      inA = inB;
    }
    pts = out;
  }
  return pts;
}

// Упрощение спроецированных линий (Дуглас — Пекер); tol — в единицах карты.
export function thin(parts, tol) {
  return parts.map((p) => {
    const src = p.closed ? [...p.pts, p.pts[0]] : p.pts;
    const keep = new Uint8Array(src.length);
    keep[0] = keep[src.length - 1] = 1;
    const stack = [[0, src.length - 1]];
    while (stack.length) {
      const [a, b] = stack.pop();
      const [ax, ay] = src[a];
      const dx = src[b][0] - ax;
      const dy = src[b][1] - ay;
      const d2 = dx * dx + dy * dy;
      let worst = 0;
      let wi = -1;
      for (let i = a + 1; i < b; i++) {
        const px = src[i][0] - ax;
        const py = src[i][1] - ay;
        const t = d2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / d2)) : 0;
        const d = Math.hypot(px - t * dx, py - t * dy);
        if (d > worst) { worst = d; wi = i; }
      }
      if (worst > tol) { keep[wi] = 1; stack.push([a, wi], [wi, b]); }
    }
    let pts = src.filter((_, i) => keep[i]);
    if (p.closed) pts = pts.slice(0, -1);
    // совсем мелкое озеро при упрощении выродилось бы — оставляем как было
    if (pts.length < (p.closed ? 3 : 2)) return p;
    return { pts, closed: p.closed, box: p.box, d: null };
  });
}
