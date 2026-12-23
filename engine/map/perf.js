// Счётчик скорости карты (perf=1 в ссылке): кадры при движении, время перерисовок, объём SVG.
export class PerfBadge {
  constructor(el, svg) {
    this.svg = svg;
    this.box = el.appendChild(document.createElement('div'));
    this.box.className = 'perf-badge';
    this.fps = this.overlayMs = this.renderMs = null;
    this.frames = [];
    this.moving = false;
    this.raf = 0;
    this.shown = 0;
    this.show();
  }

  // выполнить fn и запомнить, сколько она заняла
  time(key, fn) {
    const t = performance.now();
    fn();
    this[key] = performance.now() - t;
    if (!this.moving) this.later();
  }

  start() {
    this.moving = true;
    this.frames = [];
    if (this.raf) return;
    const tick = (ts) => {
      const f = this.frames;
      f.push(ts);
      while (ts - f[0] > 1000 && f.length > 2) f.shift();
      if (f.length > 1) this.fps = (1000 * (f.length - 1)) / (ts - f[0]);
      if (ts - this.shown > 250) { this.shown = ts; this.show(); }
      this.raf = this.moving ? requestAnimationFrame(tick) : 0;
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop() {
    this.moving = false;
    this.later();
  }

  // подсчёт узлов и объёма контуров небесплатен — не во время движения и не чаще пары раз в секунду
  later() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.show(true), 200);
  }

  show(count = false) {
    if (count || this.nodes === undefined) {
      const svg = this.svg.node();
      this.nodes = svg.querySelectorAll('*').length;
      let n = 0;
      for (const p of svg.querySelectorAll('path')) n += (p.getAttribute('d') || '').length;
      this.kb = n / 1024;
    }
    const f = (v, d = 1) => (v === null ? '—' : v.toFixed(d));
    this.box.textContent = `кадров/с в движении: ${f(this.fps, 0)}\nподписи: ${f(this.overlayMs)} мс\nперерисовка: ${f(this.renderMs)} мс\nузлов SVG: ${this.nodes}\nконтуры: ${f(this.kb, 0)} КБ`;
  }
}
