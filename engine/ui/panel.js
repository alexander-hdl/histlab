// Боковая панель: «мир в выбранном году» по регионам, карточка события или державы, изменения ветки.
import { dist, activeAt, nameAt } from '../core/data.js';
import { fmtYear, fmtSpan, fmtCentury } from '../core/time.js';
import { esc } from './dom.js';
import { d3 } from '../lib.js';

const MAX_PER_REGION = 7;
const STATUS = { added: 'добавлено в ветке', changed: 'изменено в ветке', removed: 'отменено в ветке' };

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
    const item = found && found._kind === 'event' ? found : null;
    const lens = this.ctx.lens();
    const changes = state.tab === 'changes' && this.ctx.branch();
    // что показываем: карточка события → изменения ветки → крупный план места → обзор мира
    const key = item ? item.id : changes ? 'changes' : lens ? lens.fkey : 'world';
    const scroll = this.key === key ? this.el.scrollTop : 0;
    this.key = key;
    this.el.innerHTML = this.head() + (item ? this.event(item) : changes ? this.changes() : lens ? this.place(lens) : this.world());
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
    if (item._status === 'removed') return `<button class="btn btn-small" data-act="restore" data-id="${id}">Вернуть в ветку</button>`;
    return `<button class="btn btn-small" data-act="edit" data-id="${id}">Изменить в ветке</button>`
      + (item._kind === 'polity' ? `<button class="btn btn-small" data-act="redraw" data-id="${id}">Перерисовать границы</button>` : '')
      + `<button class="btn btn-small" data-act="remove" data-id="${id}">${item._status === 'added' ? 'Удалить' : 'Отменить в ветке'}</button>`
      + (item._status === 'changed' ? `<button class="btn btn-small" data-act="restore" data-id="${id}">Как в реальности</button>` : '');
  }

  orig(item) {
    if (item._status !== 'changed' || !item._orig) return '';
    const o = item._orig;
    const when = item._kind === 'polity' ? fmtSpan(o.start, o.end) : fmtSpan(o.year, o.end, o.approx);
    return `<details class="orig"><summary>Как было на самом деле</summary>
      <p><b>${esc(o.title || o.name)}</b> · ${esc(when)}</p><p>${esc(o.text)}</p></details>`;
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
      ${this.orig(e)}
      <div class="row-actions">
        <button class="btn btn-small" data-jump="${esc(e.year)}">К этой дате</button>
        <button class="btn btn-small" data-act="reveal" data-id="${esc(e.id)}">На карте</button>
        ${this.branchActions(e)}
      </div>
      ${links.length ? `<h4>Связанные события</h4><ul class="evlist">${links.map((x) => this.row(x, mid).replace('data-sel=', 'data-go="1" data-sel=')).join('')}</ul>` : ''}
      <h4>В это же время в других регионах <small>±${win} лет</small></h4>
      ${same.length ? `<ul class="evlist">${same.map((x) => this.row(x, mid).replace('data-sel=', 'data-go="1" data-sel=')).join('')}</ul>` : '<p class="empty">Записей нет — расширьте окно.</p>'}
    </div>`;
  }

  // Крупный план: держава пакета, область исторического атласа или окрестности точки.
  // Показывает, что происходит на этой территории сейчас, и всю её историю — события внутри этих границ за все эпохи.
  place(L) {
    const { state } = this.ctx.store;
    const y = Math.round(state.year);
    const win = state.window;
    const p = L.polity;
    const reg = p ? this.ctx.regionById[p.region] : null;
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
    } else if (p) {
      kind = p.kind === 'culture' ? 'Культура' : 'Государство';
      title = nameAt(p, y);
      when = fmtSpan(p.start, p.end) + (p.names ? ' · ' + p.name : '');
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
      const own = p && e.year >= p.start && e.year <= p.end;
      hist += jump(this.row(e, y)).replace('class="ev-row', `class="ev-row${own ? ' own' : ''}`);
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
      <button class="back" data-act="unfocus">← Весь мир</button>
      <div class="kicker">Крупный план · ${esc(kind)}${reg ? ` · ${esc(reg.title)}` : ''}</div>
      <h2>${esc(title)}</h2>
      ${when ? `<div class="when">${esc(when)}</div>` : ''}
      ${p ? this.badge(p) : ''}
      ${L.live ? '' : `<p class="note">В ${esc(fmtYear(y))} её на карте нет — показана территория на ${esc(fmtYear(L.year))}.</p>`}
      ${p ? `<p class="text">${esc(p.text)}</p>${this.orig(p)}` : L.kind === 'area' ? '<p class="note">Описания этой области в базе нет: границы и название взяты из исторического атласа.</p>' : ''}
      <div class="row-actions">
        ${p ? `<button class="btn btn-small" data-jump="${esc(p.start)}">К началу</button><button class="btn btn-small" data-jump="${esc(p.end)}">К концу</button>${this.branchActions(p)}` : ''}
        <button class="btn btn-small" data-act="refit">Показать целиком</button>
      </div>
      <h4>Здесь сейчас <small>±${win} лет</small></h4>
      ${nowHtml}
      <h4>История этой земли <small>${inside.length ? `событий: ${inside.length}` : ''}</small></h4>
      ${hist || '<p class="empty">В базе нет событий внутри этих границ.</p>'}
      ${near}
      ${p && hist ? '<p class="more">Жирной чертой слева отмечены события времён самой державы; остальное происходило на этой земле до или после неё.</p>' : ''}
    </div>`;
  }

  // Что именно ветка меняет в реальной истории.
  changes() {
    const br = this.ctx.branch();
    const editable = this.ctx.branches.isEditable(br.id);
    const world = this.ctx.world();
    const all = [...world.events, ...world.polities];
    const group = (status, title) => {
      const items = all.filter((x) => x._status === status).sort((a, b) => (a.year ?? a.start) - (b.year ?? b.start));
      if (!items.length) return '';
      return `<h4>${title} · ${items.length}</h4><ul class="evlist">${items.map((x) => `<li class="ev-row st-${x._status}" data-go="1" data-sel="${esc(x.id)}" style="--c:${this.ctx.colorOf(x)}">
        <span class="yr">${esc(fmtYear(x.year ?? x.start).replace(' г.', ''))}</span>${x._kind === 'polity' ? '<span class="gl">▢</span>' : this.glyph(x.cat)}<span class="tt">${esc(x.title || x.name)}</span></li>`).join('')}</ul>`;
    };
    const lists = group('removed', 'Не произошло') + group('changed', 'Изменилось') + group('added', 'Появилось');
    return `<div class="p-body card" style="--c:${esc(br.color)}">
      <div class="kicker">Точка развилки · ${esc(fmtYear(br.divergence.year))}</div>
      <h2>${esc(br.divergence.title || br.title)}</h2>
      ${br.divergence.text ? `<p class="text">${esc(br.divergence.text)}</p>` : ''}
      <div class="row-actions">
        <button class="btn btn-small" data-jump="${esc(br.divergence.year)}">К развилке</button>
        ${editable ? `<button class="btn btn-small" data-act="branch-meta">Править описание</button>
        <button class="btn btn-small" data-act="add-event">+ Событие</button>
        <button class="btn btn-small" data-act="add-polity">+ Держава</button>
        <button class="btn btn-small btn-accent" data-act="ai">ИИ-помощник</button>`
    : '<button class="btn btn-small btn-accent" data-act="copy-branch">Сделать копию для правки</button>'}
        <button class="btn btn-small" data-act="export">Экспорт</button>
      </div>
      ${lists || '<p class="empty">В ветке пока нет изменений. Выберите событие на карте и нажмите «Отменить в ветке» или «Изменить в ветке», добавьте своё событие или позовите ИИ-помощника.</p>'}
    </div>`;
  }
}
