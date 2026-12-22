// Годы: целые числа, отрицательные — до н.э., нулевого года нет.

export function fmtYear(y, approx = false) {
  y = Math.round(y);
  const s = y < 0 ? `${-y} г. до н.э.` : `${y} г.`;
  return approx ? `ок. ${s}` : s;
}

export function fmtYearShort(y) {
  y = Math.round(y);
  return y < 0 ? `${-y} до н.э.` : `${y}`;
}

// «264–146 гг. до н.э.», «1337–1453 гг.», «27 г. до н.э. – 14 г. н.э.»
export function fmtSpan(a, b, approx = false) {
  if (b == null || b === a) return fmtYear(a, approx);
  const pre = approx ? 'ок. ' : '';
  if (a < 0 && b < 0) return `${pre}${-a}–${-b} гг. до н.э.`;
  if (a > 0 && b > 0) return `${pre}${a}–${b} гг.`;
  return `${pre}${-a} г. до н.э. – ${b} г. н.э.`;
}

const ROMAN = [[10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
function roman(n) {
  let s = '';
  for (const [v, r] of ROMAN) while (n >= v) { s += r; n -= v; }
  return s;
}

export function fmtCentury(y) {
  y = Math.round(y);
  const c = Math.ceil(Math.abs(y) / 100) || 1;
  return `${roman(c)} в.${y < 0 ? ' до н.э.' : ''}`;
}

// Шаг по шкале с пропуском нулевого года.
export function addYears(y, d) {
  const r = Math.round(y) + d;
  if (r === 0) return d > 0 ? 1 : -1;
  return r;
}

// Кусочно-линейная шкала: stops = [[год, доля 0..1], …]. Позволяет сжать древность и растянуть близкие эпохи.
export function makeScale(stops) {
  const min = stops[0][0];
  const max = stops[stops.length - 1][0];
  const clamp = (y) => Math.max(min, Math.min(max, y));
  return {
    min, max, stops, clamp,
    t(y) {
      y = clamp(y);
      for (let i = 1; i < stops.length; i++) {
        const [y0, t0] = stops[i - 1];
        const [y1, t1] = stops[i];
        if (y <= y1) return t0 + ((y - y0) / (y1 - y0)) * (t1 - t0);
      }
      return 1;
    },
    year(t) {
      t = Math.max(0, Math.min(1, t));
      for (let i = 1; i < stops.length; i++) {
        const [y0, t0] = stops[i - 1];
        const [y1, t1] = stops[i];
        if (t <= t1) return y0 + ((t - t0) / (t1 - t0)) * (y1 - y0);
      }
      return max;
    },
  };
}
