// Боковая панель: «мир в выбранном году» по регионам, карточка события или державы, изменения ветки.
import { dist, activeAt, nameAt, ROUTE_KINDS } from '../core/data.js';
import { CONFIG } from '../config.js';
import { fmtYear, fmtSpan, fmtCentury, addYears } from '../core/time.js';
import { isUrl } from '../core/clean.js';
import { esc } from './dom.js';
import { d3 } from '../lib.js';

const MAX_PER_REGION = 7;
const STATUS = { added: 'добавлено в ветке', changed: 'изменено в ветке', removed: 'отменено в ветке' };
const KIND_MARK = { polity: '▢', place: '■', region: '◫', battle: '⚔︎', route: '⤳' };

export class Panel {
  constructor(el, ctx) {
    this.el = el;
    this.ctx = ctx;
    el.addEventListener('click', (e) => this.onClick(e));
  }

  onClick(e) {
    const t = e.target.closest('[data-sel],[data-jump],[data-fit],[data-act],[data-tab]');
    if (!t) return;
    const d = t.dataset;
    // в режиме «Ветка» отменённой записи нет — открываем её в «Различиях»
    const id = d.act === 'battle' ? d.id : d.sel;
    if (id) this.ctx.showRemoved(id);
    if (d.at !== undefined) this.ctx.goto(Number(d.at));
    if (d.sel !== undefined) this.ctx.select(d.sel || null, { jump: d.go === '1' });
    else if (d.jump !== undefined) this.ctx.goto(Number(d.jump));
    else if (d.fit) this.ctx.fitRegion(d.fit);
    else if (d.tab) this.ctx.store.set({ tab: d.tab, selected: null });
    else if (d.act) this.ctx.act(d.act, d.id);
  }

  glyph(catId) {
    const c = this.ctx.catById[catId];
    return c ? `<span class="gl" title="${esc(c.title)}">${c.glyph}︎</span>` : '<span class="gl"></span>';
  }

  row(e, y, extra = '') {
    const d = dist(e, y);
    const st = e._status !== 'same' ? ` st-${e._status}` : '';
    return `<li class="ev-row w${esc(e.weight)}${d === 0 ? ' now' : ''}${st}" data-sel="${esc(e.id)}" style="--c:${this.ctx.colorOf(e)}">
      <span class="yr">${extra}${esc(fmtYear(e.year, e.approx).replace(' г.', '').replace('ок. ', '~'))}</span>${this.glyph(e.cat)}<span class="tt">${esc(e.title)}</span></li>`;
  }

  render() {
    const { state } = this.ctx.store;
    const found = state.selected ? this.ctx.find(state.selected) : null;
    const item = found && (found._kind === 'event' || found._kind === 'route') ? found : null;
    const lens = this.ctx.lens();
    const changes = state.tab === 'changes' && this.ctx.branch();
    // что показываем: карточка события → изменения ветки → крупный план места → обзор мира
    const key = item ? item.id : changes ? 'changes' : lens ? lens.fkey : 'world';
    const scroll = this.key === key ? this.el.scrollTop : 0;
    this.key = key;
    this.el.innerHTML = this.head() + (item ? (item._kind === 'route' ? this.route(item) : this.event(item)) : changes ? this.changes() : lens ? this.place(lens) : this.world());
    this.el.scrollTop = scroll;
  }

  head() {
    const { state } = this.ctx.store;
    const y = Math.round(state.year);
    const era = this.ctx.pack.eras.find((e) => y >= e.from && y < e.to) || this.ctx.pack.eras.at(-1);
    const br = this.ctx.branch();
    const n = br ? this.ctx.branches.changeCount(br) : 0;
    const alt = br && state.viewMode !== 'real' && y >= br.divergence.year;
    return `<header class="p-head">
      <div class="p-year">${esc(fmtYear(y))}</div>
      <div class="p-sub">${esc(fmtCentury(y))} · ${esc(era.title)}</div>
      ${alt ? `<div class="p-alt" style="--bc:${esc(br.color)}">Ветка «${esc(br.title)}» · ${y - br.divergence.year} лет после развилки</div>` : ''}
      ${br ? `<nav class="tabs"><button data-tab="world" class="${state.tab !== 'changes' ? 'on' : ''}">Мир</button><button data-tab="changes" class="${state.tab === 'changes' ? 'on' : ''}">Изменения ветки · ${n}</button></nav>` : ''}
    </header>`;
  }

  // Обзор: что происходит в каждом регионе в окне вокруг текущего года.
  world() {
    const { state } = this.ctx.store;
    const y = Math.round(state.year);
    const win = state.window;
    const view = this.ctx.visible();
    const parts = this.ctx.pack.regions.filter((r) => state.regions.has(r.id)).map((r) => {
      const evs = view.events.filter((e) => e.region === r.id);
      const near = evs.filter((e) => dist(e, y) <= win);
      const shown = near.slice().sort((a, b) => dist(a, y) - dist(b, y) || b.weight - a.weight).slice(0, MAX_PER_REGION)
        .sort((a, b) => a.year - b.year);
      const pols = view.polities.filter((p) => p.region === r.id && activeAt(p, y));
      let body;
      if (shown.length) {
        body = `<ul class="evlist">${shown.map((e) => this.row(e, y)).join('')}</ul>`
          + (near.length > shown.length ? `<p class="more">и ещё ${near.length - shown.length} — сузьте окно</p>` : '');
      } else {
        const before = evs.filter((e) => (e.end ?? e.year) < y).sort((a, b) => b.year - a.year)[0];
        const after = evs.filter((e) => e.year > y).sort((a, b) => a.year - b.year)[0];
        body = `<p class="empty">В окне ±${win} лет записей нет.</p><ul class="evlist ctx">`
          + (before ? this.row(before, y, '← ') : '') + (after ? this.row(after, y, '→ ') : '') + '</ul>';
      }
      return `<section class="reg" style="--c:${r.color}">
        <h3><button data-fit="${r.id}" title="Показать регион на карте">${esc(r.title)}</button></h3>
        ${pols.length ? `<div class="pols">${pols.map((p) => `<button class="chip-pol st-${p._status} kind-${esc(p.kind)}" data-sel="${esc(p.id)}">${esc(nameAt(p, y))}</button>`).join('')}</div>` : ''}
        ${body}</section>`;
    });
    return `<div class="p-body">${parts.join('') || '<p class="empty">Все регионы скрыты. Включите их на шкале времени.</p>'}</div>`;
  }

  badge(item) {
    return STATUS[item._status] ? `<span class="badge st-${item._status}">${STATUS[item._status]}</span>` : '';
  }

  branchActions(item) {
    const br = this.ctx.branch();
    const { state } = this.ctx.store;
    if (!br) return `<button class="btn btn-small" data-act="fork" data-id="${esc(item.id)}">Развилка здесь…</button>`;
    if (state.viewMode === 'real') return '';
    const id = esc(item.id);
    if (item._inherited) return ''; // отменена вместе с державой: возвращать надо державу
    if (item._status === 'removed') return `<button class="btn btn-small" data-act="restore" data-id="${id}">Вернуть в ветку</button>`;
    return `<button class="btn btn-small" data-act="edit" data-id="${id}">Изменить в ветке</button>`
      + (item._kind === 'polity' ? `<button class="btn btn-small" data-act="redraw" data-id="${id}">Перерисовать границы</button>` : '')
      + `<button class="btn btn-small" data-act="remove" data-id="${id}">${item._status === 'added' ? 'Удалить' : 'Отменить в ветке'}</button>`
      + (item._status === 'changed' && !item._auto ? `<button class="btn btn-small" data-act="restore" data-id="${id}">Как в реальности</button>` : '');
  }

  // Источники реальной записи. У изменённой в ветке они относятся к исходному тексту и показываются вместе с ним.
  sources(item) {
    if (item._status === 'added' && !item.sources) return '';
    const urls = (item.sources || []).filter(isUrl);
    if (!urls.length) return '<p class="sources">Источник не указан: запись с источниками не сверялась.</p>';
    const links = urls.map((u) => `<a href="${esc(u)}" title="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(new URL(u).hostname.replace(/^www\./, ''))}</a>`);
    return `<p class="sources">${urls.length > 1 ? 'Источники' : 'Источник'}: ${links.join(', ')}</p>`;
  }

  orig(item) {
    if (item._status !== 'changed' || !item._orig) return '';
    const o = item._orig;
    const when = item._kind === 'polity' ? fmtSpan(o.start, o.end) : item._kind === 'place' ? this.life(o)
      : item._kind === 'region' ? this.span(o) : item._kind === 'route' ? fmtSpan(o.start, o.end, o.approx) : fmtSpan(o.year, o.end, o.approx);
    const names = item._kind !== 'event' && o.names ? `<p>Названия: ${o.names.map((n) => `${esc(n.name)} (с ${esc(fmtYear(n.from))})`).join(', ')}</p>` : '';
    return `<details class="orig"><summary>Как было на самом деле</summary>
      <p><b>${esc(o.title || o.name)}</b> · ${esc(when)}</p>${names}<p>${esc(o.text)}</p>${this.sources(o)}</details>`;
  }

  back() {
    const { state } = this.ctx.store;
    const lens = this.ctx.lens();
    const where = state.tab === 'changes' ? 'Изменения ветки' : lens ? lens.name : 'Мир в ' + fmtYear(state.year);
    return `<button class="back" data-sel="">← ${esc(where)}</button>`;
  }

  event(e) {
    const { state } = this.ctx.store;
    const cat = this.ctx.catById[e.cat];
    const reg = this.ctx.regionById[e.region];
    const view = this.ctx.visible();
    const battle = this.ctx.battleFor(e.id);
    const links = (e.links || []).map((id) => this.ctx.find(id)).filter(Boolean);
    const win = state.window;
    const mid = e.year;
    const same = view.events.filter((x) => x.id !== e.id && x.region !== e.region && dist(x, mid) <= win)
      .sort((a, b) => b.weight - a.weight || dist(a, mid) - dist(b, mid)).slice(0, 8).sort((a, b) => a.year - b.year);
    return `<div class="p-body card" style="--c:${reg ? reg.color : 'var(--ink)'}">
      ${this.back()}
      <div class="kicker">${cat ? `${cat.glyph}︎ ${esc(cat.title)}` : ''}${reg ? ` · ${esc(reg.title)}` : ''}</div>
      <h2>${esc(e.title)}</h2>
      <div class="when">${esc(fmtSpan(e.year, e.end, e.approx))} · ${esc(e.place || '')}</div>
      ${this.badge(e)}
      <p class="text">${esc(e.text)}</p>
      ${e._status === 'changed' ? this.orig(e) : this.sources(e)}
      <div class="row-actions">
        ${battle ? `<button class="btn btn-small btn-accent" data-act="battle" data-id="${esc(battle.id)}">Ход сражения${battle._status === 'removed' ? ' (в ветке не состоялось)' : ''}</button>` : ''}
        <button class="btn btn-small" data-jump="${esc(e.year)}">К этой дате</button>
        <button class="btn btn-small" data-act="reveal" data-id="${esc(e.id)}">На карте</button>
        ${this.branchActions(e)}
      </div>
      ${links.length ? `<h4>Связанные события</h4><ul class="evlist">${links.map((x) => this.row(x, mid).replace('data-sel=', 'data-go="1" data-sel=')).join('')}</ul>` : ''}
      <h4>В это же время в других регионах <small>±${win} лет</small></h4>
      ${same.length ? `<ul class="evlist">${same.map((x) => this.row(x, mid).replace('data-sel=', 'data-go="1" data-sel=')).join('')}</ul>` : '<p class="empty">Записей нет — расширьте окно.</p>'}
    </div>`;
  }

  // Карточка пути: вид, годы, описание, точки по порядку и связанные события.
  route(r) {
    const reg = this.ctx.regionById[r.region];
    const kind = ROUTE_KINDS[r.kind];
    const links = (r.links || []).map((id) => this.ctx.find(id)).filter(Boolean);
    const several = r.lines.length > 1;
    const lines = r.lines.map((line, i) => {
      let pts = line.filter((p) => p.label);
      if (!pts.length) pts = [line[0], line[line.length - 1]];
      const rows = pts.map((p) => {
        const dated = p.dated && r.kind !== 'trade'; // посчитанные годы не выдаём за известные
        return `<li ${dated ? `data-jump="${esc(p.year)}"` : ''}><b>${esc(p.label || 'точка пути')}</b>${dated ? ` <span>${esc(fmtYear(p.year, r.approx))}</span>` : ''}</li>`;
      });
      return `${several ? `<h5>Ветвь ${i + 1}</h5>` : ''}<ul class="names">${rows.join('')}</ul>`;
    });
    return `<div class="p-body card route-card" style="--c:${reg ? reg.color : 'var(--ink)'}">
      ${this.back()}
      <div class="kicker">${kind.glyph}︎ ${esc(kind.title)}${reg ? ` · ${esc(reg.title)}` : ''}</div>
      <h2>${esc(r.title)}</h2>
      <div class="when">${esc(fmtSpan(r.start, r.end, r.approx))}${r.approx ? ' · приблизительно' : ''}</div>
      ${this.badge(r)}
      <p class="text">${esc(r.text)}</p>
      ${r._status === 'changed' ? this.orig(r) : this.sources(r)}
      <div class="row-actions">
        <button class="btn btn-small btn-accent" data-act="replay" data-id="${esc(r.id)}">Показать с начала</button>
        ${this.branchActions(r)}
      </div>
      <h4>Точки пути</h4>
      ${lines.join('')}
      ${links.length ? `<h4>Связанные события</h4><ul class="evlist">${links.map((x) => this.row(x, r.start).replace('data-sel=', 'data-go="1" data-sel=')).join('')}</ul>` : ''}
    </div>`;
  }

  // Пути крупного плана: те, у которых хотя бы одна точка внутри территории, за все годы.
  routesHere() {
    const y = Math.round(this.ctx.store.state.year);
    const list = [];
    for (const r of this.ctx.visible().routes) {
      const hit = r.lines.flat().filter((p) => this.ctx.lensHas({ id: r.id, lon: p.at[0], lat: p.at[1] }));
      if (!hit.length) continue;
      // когда путь дошёл до этой земли; торговый путь виден все свои годы
      const at = r.kind !== 'trade' ? Math.min(...hit.map((p) => p.year)) : y >= r.start && y <= r.end ? y : r.start;
      list.push({ r, at });
    }
    list.sort((a, b) => a.r.start - b.r.start);
    return list.length ? `<h4>Пути через эту землю</h4><ul class="battles routes-here">${list.map(({ r, at }) => `<li class="st-${r._status}"><button data-sel="${esc(r.id)}" data-at="${esc(at)}"><span class="yr">${esc(fmtYear(r.start).replace(' г.', ''))}</span><span><span class="tt">${ROUTE_KINDS[r.kind].glyph}︎ ${esc(r.title)}</span> <small>${esc(fmtSpan(r.start, r.end, r.approx))}</small></span></button></li>`).join('')}</ul>` : '';
  }

  // «Весь мир › держава › область › город»: каждая часть — переход на свой уровень.
  crumbs(L) {
    const y = Math.round(this.ctx.store.state.year);
    let { polity, region, place } = L;
    if (place) ({ polity, region } = this.ctx.locate(place.lon, place.lat));
    const link = (act, id, name) => `<button class="crumb" data-act="${act}" data-id="${esc(id)}">${esc(name)}</button>`;
    const parts = [link('unfocus', '', 'Весь мир')];
    if (polity) parts.push(link('go-polity', polity.id, nameAt(polity, y)));
    if (region) parts.push(link('go-region', region.id, nameAt(region, y)));
    if (place) parts.push(link('go-place', place.id, L.name));
    return `<nav class="crumbs">${parts.join('<span>›</span>')}</nav>`;
  }

  // «966–2000 гг. · перерыв: 1796–1917 гг.»
  span(item) {
    const gaps = (item.gaps || []).map((g) => fmtSpan(g[0], g[1]));
    return fmtSpan(item.start, item.end, item.approx) + (gaps.length ? ` · ${gaps.length > 1 ? 'перерывы' : 'перерыв'}: ${gaps.join(', ')}` : '');
  }

  // Годы жизни города: основание, гибель и возрождения.
  life(p) {
    const parts = [`основан: ${fmtYear(p.start, p.approx)}`];
    for (const [a, b] of p.gaps || []) parts.push(`разрушен: ${fmtYear(addYears(a, -1))}`, `основан заново: ${fmtYear(addYears(b, 1))}`);
    if (!p.open) parts.push(`прекратил существование: ${fmtYear(p.end, p.approx)}`);
    return parts.join(' — ');
  }

  // Прежние и будущие названия города; щелчок переносит в те годы.
  nameList(p, y) {
    if (!p.names || !p.names.length) return '';
    const list = p.names.slice();
    if (list[0].from > p.start) list.unshift({ from: p.start, name: p.name });
    const rows = list.map((n, i) => {
      const from = Math.max(n.from, p.start);
      const to = i + 1 < list.length ? addYears(list[i + 1].from, -1) : p.open ? null : p.end;
      const now = y >= from && (to === null || y <= to);
      const when = to === null ? `с ${fmtYear(from)}` : fmtSpan(from, to);
      return `<li class="${now ? 'on' : ''}" data-jump="${esc(from)}"><b>${esc(n.name)}</b> <span>${esc(when)}</span></li>`;
    });
    return `<h4>Названия</h4><ul class="names">${rows.join('')}</ul>`;
  }

  placeChips(y) {
    const list = this.ctx.places.filter((c) => activeAt(c, y) && this.ctx.lensHas(c))
      .sort((a, b) => (a.rank || 3) - (b.rank || 3) || nameAt(a, y).localeCompare(nameAt(b, y), 'ru'));
    return list.length ? `<h4>Города</h4><div class="pols">${list.map((c) => `<button class="chip-pol chip-city st-${c._status}" data-act="go-place" data-id="${esc(c.id)}">${esc(nameAt(c, y))}</button>`).join('')}</div>` : '';
  }

  // Действующие области державы; если в этом году деления нет — подсказка, когда оно известно.
  regionChips(p, y) {
    const now = this.ctx.regionsOf(p.id, y);
    if (now.length) {
      return `<h4>Области</h4><div class="pols">${now.map((r) => `<button class="chip-pol st-${r._status}" data-act="go-region" data-id="${esc(r.id)}">${esc(nameAt(r, y))}</button>`).join('')}</div>`;
    }
    const all = this.ctx.regions.filter((r) => r.parent === p.id);
    if (!all.length) return '';
    const from = Math.min(...all.map((r) => r.start));
    const to = Math.max(...all.map((r) => r.end));
    // переходим к ближайшему году, когда держава разделена
    const near = all.map((r) => Math.max(r.start, Math.min(r.end, y))).filter((v) => activeAt(p, v) && this.ctx.regionsOf(p.id, v).length);
    const go = (near.length ? near : all.map((r) => r.start)).sort((a, b) => Math.abs(a - y) - Math.abs(b - y))[0];
    return `<h4>Области</h4><p class="empty">Деление известно для ${esc(fmtSpan(from, to))} <button class="btn btn-small" data-jump="${esc(go)}">Перейти</button></p>`;
  }

  battles() {
    const list = this.ctx.battles.filter((b) => this.ctx.lensHas({ id: b.id, lon: b.lon, lat: b.lat })).sort((a, b) => a.year - b.year);
    return list.length ? `<h4>Сражения здесь</h4><ul class="battles">${list.map((b) => `<li class="st-${b._status}"><button data-act="battle" data-id="${esc(b.id)}"><span class="yr">${esc(fmtYear(b.year).replace(' г.', ''))}</span><span><span class="tt">⚔︎ ${esc(b.title)}</span>${b._status === 'removed' ? ' <small>— в ветке не состоялось</small>' : ''}</span></button></li>`).join('')}</ul>` : '';
  }

  // Крупный план: держава пакета или её область, город, область исторического атласа или окрестности точки.
  // Показывает, что происходит на этой территории сейчас, и всю её историю — события внутри этих границ за все эпохи.
  place(L) {
    const { state } = this.ctx.store;
    const y = Math.round(state.year);
    const win = state.window;
    const p = L.polity;
    const area = L.kind === 'region' ? L.region : null;
    const city = L.kind === 'place' ? L.place : null;
    const own = p && !area; // крупный план самой державы
    const src = p || city;
    const reg = src ? this.ctx.regionById[src.region] : null;
    const inside = this.ctx.visible().events.filter((e) => this.ctx.lensHas(e)).sort((a, b) => a.year - b.year);
    const now = inside.filter((e) => dist(e, y) <= win);
    const jump = (html) => html.replace('data-sel=', 'data-go="1" data-sel=');

    let title = L.name;
    let kind = 'Область исторического атласа';
    let when = L.note || '';
    if (L.kind === 'spot') {
      const s = L.spot;
      kind = 'Окрестности точки';
      title = `${Math.abs(s.lat).toFixed(1)}° ${s.lat >= 0 ? 'с. ш.' : 'ю. ш.'}, ${Math.abs(s.lon).toFixed(1)}° ${s.lon >= 0 ? 'в. д.' : 'з. д.'}`;
      when = `в радиусе примерно ${Math.round((s.r * 111) / 10) * 10} км`;
    } else if (area) {
      kind = area.kind || 'Область';
      title = nameAt(area, y);
      when = this.span(area);
    } else if (city) {
      kind = 'Город';
      when = this.life(city);
    } else if (p) {
      kind = p.kind === 'culture' ? 'Культура' : 'Государство';
      title = nameAt(p, y);
      when = this.span(p) + (p.names ? ' · ' + p.name : '');
    }

    let about = L.kind === 'area' ? '<p class="note">Описания этой области в базе нет: границы и название взяты из исторического атласа.</p>' : '';
    const item = area || city || p;
    if (item) about = `<p class="text">${esc(item.text)}</p>${item._status === 'changed' ? this.orig(item) : this.sources(item)}`;
    if (item && item._inherited) about += '<p class="note">Отменена вместе с державой.</p>';
    // «+ Область» — только там, где ветку можно править
    const br = this.ctx.branch();
    const canAdd = own && br && state.viewMode !== 'real' && p._status !== 'removed' && this.ctx.branches.isEditable(br.id);
    let gone = '';
    if (!L.live) {
      gone = city ? `<p class="note">В ${esc(fmtYear(y))} этого города нет: ${y < city.start ? 'он ещё не основан' : y > city.end ? 'он уже не существует' : 'перерыв в его истории'}.</p>`
        : `<p class="note">В ${esc(fmtYear(y))} её на карте нет — показана территория на ${esc(fmtYear(L.year).replace(/\.$/, ''))}.</p>`;
    }

    let nowHtml;
    if (now.length) {
      nowHtml = `<ul class="evlist">${now.map((e) => this.row(e, y)).join('')}</ul>`;
    } else {
      const before = inside.filter((e) => (e.end ?? e.year) < y).at(-1);
      const after = inside.find((e) => e.year > y);
      nowHtml = `<p class="empty">В окне ±${win} лет записей нет.</p><ul class="evlist ctx">`
        + (before ? this.row(before, y, '← ') : '') + (after ? this.row(after, y, '→ ') : '') + '</ul>';
    }

    // вся история территории, по эпохам; события времён самой державы выделены
    const eras = this.ctx.pack.eras;
    let hist = '';
    let cur = null;
    for (const e of inside) {
      const era = eras.find((x) => e.year >= x.from && e.year < x.to) || (e.year < eras[0].from ? eras[0] : eras.at(-1));
      if (era !== cur) {
        hist += `${cur ? '</ul>' : ''}<h5>${esc(era.title)}</h5><ul class="evlist">`;
        cur = era;
      }
      const mine = own && activeAt(p, e.year);
      hist += jump(this.row(e, y)).replace('class="ev-row', `class="ev-row${mine ? ' own' : ''}`);
    }
    if (cur) hist += '</ul>';

    // если внутри почти пусто, покажем, что происходило поблизости
    let near = '';
    if (inside.length < 5 && L.center && Number.isFinite(L.center[0])) {
      const ids = new Set(inside.map((e) => e.id));
      const list = this.ctx.visible().events.filter((e) => !ids.has(e.id))
        .map((e) => ({ e, km: d3.geoDistance(L.center, [e.lon, e.lat]) * 6371 }))
        .filter((o) => o.km <= 1500).sort((a, b) => a.km - b.km).slice(0, 8);
      if (list.length) {
        near = '<h4>Рядом с этой территорией</h4><ul class="evlist">'
          + list.map((o) => jump(this.row(o.e, y)).replace('</span></li>', ` <small class="km">· ${Math.round(o.km / 10) * 10} км</small></span></li>`)).join('')
          + '</ul>';
      }
    }

    return `<div class="p-body card place" style="--c:${reg ? reg.color : 'var(--accent)'}">
      ${this.crumbs(L)}
      <div class="kicker">Крупный план · ${esc(kind)}${reg ? ` · ${esc(reg.title)}` : ''}</div>
      <h2>${esc(title)}</h2>
      ${when ? `<div class="when">${esc(when)}</div>` : ''}
      ${item ? this.badge(item) : ''}
      ${gone}
      ${about}
      <div class="row-actions">
        ${item ? `<button class="btn btn-small" data-jump="${esc(item.start)}">К началу</button>${item.open ? '' : `<button class="btn btn-small" data-jump="${esc(item.end)}">К концу</button>`}` : ''}
        ${item ? this.branchActions(item) : ''}
        ${canAdd ? `<button class="btn btn-small" data-act="add-region" data-id="${esc(p.id)}">+ Область</button>` : ''}
        <button class="btn btn-small" data-act="refit">Показать целиком</button>
      </div>
      ${city ? this.nameList(city, y) : ''}
      ${own ? this.regionChips(p, y) : ''}
      ${city ? '' : this.placeChips(y)}
      ${this.battles()}
      ${this.routesHere()}
      <h4>Здесь сейчас <small>±${win} лет</small></h4>
      ${nowHtml}
      <h4>История этой земли <small>${inside.length ? `событий: ${inside.length}` : ''}</small></h4>
      ${hist || '<p class="empty">В базе нет событий внутри этих границ.</p>'}
      ${near}
      ${own && hist ? '<p class="more">Жирной чертой слева отмечены события времён самой державы; остальное происходило на этой земле до или после неё.</p>' : ''}
    </div>`;
  }

  // То, что ветка сделала сама: кнопок «вернуть» нет — это зависит от правки события или державы.
  effects(world) {
    const events = new Map(world.events.map((e) => [e.id, e]));
    const pols = new Map(world.polities.map((p) => [p.id, p]));
    const row = (x, why, year) => `<li class="ev-row effect st-${x._status}" ${x._kind === 'battle' ? `data-act="battle" data-id="${esc(x.id)}"` : `data-go="1" data-sel="${esc(x.id)}"`} style="--c:${this.ctx.colorOf(x)}">
        <span class="yr">${esc(fmtYear(year).replace(' г.', ''))}</span><span class="gl">${KIND_MARK[x._kind]}</span><span class="tt">${esc(x.title || x.name)}</span><small class="why">${esc(why)}</small></li>`;
    const group = (title, list, why) => (list.length ? `<h5>${title} · ${list.length}</h5><ul class="evlist">${list
      .sort((a, b) => (a.year ?? a.start) - (b.year ?? b.start)).map((x) => row(x, why(x), x.year ?? x.start)).join('')}</ul>` : '');
    const parent = (r) => pols.get(r.parent);
    const html = group('Сражения не состоялись', world.battles.filter((b) => b._inherited),
      (b) => `Из-за отмены события «${events.get(b.event)?.title || b.event}»`)
      + group('Области отменены', world.regions.filter((r) => r._inherited),
        (r) => (parent(r)._status === 'removed' ? `Из-за отмены державы «${parent(r).name}»` : `Из-за новых лет державы «${parent(r).name}»`))
      + group('У областей сдвинулись годы', world.regions.filter((r) => r._auto),
        (r) => `${this.span(r._orig)} → ${this.span(r)} · вслед за державой «${parent(r).name}»`);
    return html ? `<h4>Следствия</h4>${html}` : '';
  }

  // Что именно ветка меняет в реальной истории.
  changes() {
    const br = this.ctx.branch();
    const editable = this.ctx.branches.isEditable(br.id);
    const world = this.ctx.world();
    // то, что отменилось или сдвинулось само (вслед за событием или державой), отдельно не перечисляем
    const all = [...world.events, ...world.polities, ...world.places, ...world.regions, ...world.routes, ...world.battles]
      .filter((x) => !x._inherited && !x._auto);
    const group = (status, title) => {
      const items = all.filter((x) => x._status === status).sort((a, b) => (a.year ?? a.start) - (b.year ?? b.start));
      if (!items.length) return '';
      return `<h4>${title} · ${items.length}</h4><ul class="evlist">${items.map((x) => `<li class="ev-row st-${x._status}" ${x._kind === 'battle' ? `data-act="battle" data-id="${esc(x.id)}"` : `data-go="1" data-sel="${esc(x.id)}"`} style="--c:${this.ctx.colorOf(x)}">
        <span class="yr">${esc(fmtYear(x.year ?? x.start).replace(' г.', ''))}</span>${KIND_MARK[x._kind] ? `<span class="gl">${KIND_MARK[x._kind]}</span>` : this.glyph(x.cat)}<span class="tt">${esc(x.title || x.name)}</span></li>`).join('')}</ul>`;
    };
    const lists = group('removed', 'Не произошло') + group('changed', 'Изменилось') + group('added', 'Появилось');
    const effects = this.effects(world);
    return `<div class="p-body card" style="--c:${esc(br.color)}">
      <div class="kicker">Точка развилки · ${esc(fmtYear(br.divergence.year))}</div>
      <h2>${esc(br.divergence.title || br.title)}</h2>
      ${br.divergence.text ? `<p class="text">${esc(br.divergence.text)}</p>` : ''}
      <div class="row-actions">
        <button class="btn btn-small" data-jump="${esc(br.divergence.year)}">К развилке</button>
        ${editable ? `<button class="btn btn-small" data-act="branch-meta">Править описание</button>
        <button class="btn btn-small" data-act="add-event">+ Событие</button>
        <button class="btn btn-small" data-act="add-polity">+ Держава</button>
        <button class="btn btn-small" data-act="add-place">+ Город</button>
        ${CONFIG.ai ? '<button class="btn btn-small btn-accent" data-act="ai">ИИ-помощник</button>' : ''}`
    : '<button class="btn btn-small btn-accent" data-act="copy-branch">Сделать копию для правки</button>'}
        <button class="btn btn-small" data-act="export">Экспорт</button>
      </div>
      ${lists || '<p class="empty">В ветке пока нет изменений. Выберите событие на карте и нажмите «Отменить в ветке» или «Изменить в ветке», добавьте своё событие' + (CONFIG.ai ? ' или позовите ИИ-помощника' : '') + '.</p>'}
      ${effects}
    </div>`;
  }
}
