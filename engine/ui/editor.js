// Редактор альтернативной истории: развилки, отмена и правка событий, свои события и державы.
import { emptyBranch } from '../core/branch.js';
import { fmtYear } from '../core/time.js';
import { esc, formDialog, htmlDialog, confirmDialog, download, pickFile } from './dom.js';

const WEIGHTS = [
  { value: 1, label: '1 — деталь эпохи' },
  { value: 2, label: '2 — важное для региона' },
  { value: 3, label: '3 — веха мирового масштаба' },
];

export class Editor {
  constructor(ctx, map) {
    this.ctx = ctx;
    this.map = map;
  }

  get store() { return this.ctx.store; }

  get branches() { return this.ctx.branches; }

  opts(list) { return list.map((x) => ({ value: x.id, label: x.title })); }

  // Ветка, в которую можно писать. Примеры с сайта сначала копируются.
  async editable() {
    const br = this.ctx.branch();
    if (!br) return this.newBranch();
    if (this.branches.isEditable(br.id)) return br;
    const ok = await confirmDialog('Это ветка-пример', 'Примеры, поставляемые с сайтом, менять нельзя. Сделать вашу копию и править её?', 'Сделать копию');
    return ok ? this.copyBranch() : null;
  }

  copyBranch() {
    const br = this.ctx.branch();
    if (!br) return null;
    const copy = this.branches.copy(br.id);
    this.store.set({ branchId: copy.id });
    return copy;
  }

  async branchForm(values, title) {
    const r = await formDialog({
      title,
      intro: 'Развилка — момент, с которого история пошла иначе. Всё, что раньше, остаётся как было.',
      fields: [
        { name: 'title', label: 'Название ветки', required: true, placeholder: 'Например: Колумб не вернулся' },
        { name: 'year', label: 'Год развилки', type: 'number', required: true, half: true, hint: 'Отрицательное число — до н.э.' },
        { name: 'color', label: 'Цвет ветки', type: 'color', half: true },
        { name: 'dtitle', label: 'Что произошло иначе', placeholder: 'Например: экспедиция погибла в шторм' },
        { name: 'dtext', label: 'Описание', type: 'textarea', rows: 3 },
      ],
      values,
      submit: 'Сохранить',
    });
    if (!r) return null;
    const v = r.values;
    if (!v.year) v.year = 1;
    return v;
  }

  async newBranch(preset = {}) {
    const v = await this.branchForm({
      title: preset.title || '',
      year: preset.year ?? Math.round(this.store.state.year),
      color: '#b23a2e',
      dtitle: preset.dtitle || '',
      dtext: '',
    }, 'Новая развилка');
    if (!v) return null;
    const br = this.branches.add(emptyBranch({
      title: v.title, color: v.color, divergence: { year: v.year, title: v.dtitle, text: v.dtext },
    }));
    if (preset.removeId) this.branches.removeItem(br, preset.removeId);
    this.store.set({ branchId: br.id, viewMode: 'diff', tab: 'changes', selected: null, year: v.year });
    return br;
  }

  // «Развилка здесь»: новая ветка от выбранного события.
  async fork(id) {
    const it = this.ctx.find(id);
    if (!it) return;
    await this.newBranch({ year: it.year ?? it.start, dtitle: `Не произошло: ${it.title || it.name}`, removeId: id });
  }

  async branchMeta() {
    const br = await this.editable();
    if (!br) return;
    const v = await this.branchForm({
      title: br.title, year: br.divergence.year, color: br.color, dtitle: br.divergence.title, dtext: br.divergence.text,
    }, 'Описание ветки');
    if (!v) return;
    Object.assign(br, { title: v.title, color: v.color, divergence: { year: v.year, title: v.dtitle, text: v.dtext } });
    this.branches.save(br);
  }

  async remove(id) {
    const br = await this.editable();
    if (!br) return;
    this.branches.removeItem(br, id);
    if (this.store.state.viewMode === 'alt') this.store.set({ selected: null });
  }

  async restore(id) {
    const br = await this.editable();
    if (br) this.branches.restoreItem(br, id);
  }

  // Событие: новое (id == null) или правка существующего.
  async event(id) {
    const br = await this.editable();
    if (!br) return;
    const src = id ? this.ctx.find(id) : null;
    const { pack } = this.ctx;
    let values = src ? { ...src } : {
      year: Math.max(br.divergence.year, Math.round(this.store.state.year)),
      region: pack.regions[0].id, cat: pack.categories[0].id, weight: 2,
    };
    for (;;) {
      const r = await formDialog({
        title: src ? 'Изменить событие в ветке' : 'Новое событие ветки',
        intro: src && src._status !== 'added' ? 'Реальное событие останется в базе нетронутым — в ветке сохранится только разница.' : '',
        fields: [
          { name: 'title', label: 'Заголовок', required: true },
          { name: 'year', label: 'Год', type: 'number', required: true, third: true },
          { name: 'end', label: 'Год окончания', type: 'number', third: true, hint: 'если длится' },
          { name: 'weight', label: 'Значимость', type: 'select', options: WEIGHTS, third: true },
          { name: 'region', label: 'Регион', type: 'select', options: this.opts(pack.regions), half: true },
          { name: 'cat', label: 'Тема', type: 'select', options: this.opts(pack.categories), half: true },
          { name: 'place', label: 'Место', placeholder: 'Город, страна' },
          { name: 'lon', label: 'Долгота', type: 'number', step: 'any', required: true, half: true },
          { name: 'lat', label: 'Широта', type: 'number', step: 'any', required: true, half: true },
          { name: 'text', label: 'Что произошло и почему это важно', type: 'textarea', rows: 5, required: true },
        ],
        values,
        extra: [{ action: 'pick', label: 'Указать место на карте' }],
      });
      if (!r) return;
      values = { ...values, ...r.values };
      if (r.action === 'pick') {
        const ll = await this.map.pickPoint('Щёлкните по карте — там, где произошло событие.');
        if (ll) {
          values.lon = ll[0];
          values.lat = ll[1];
          // регион подставляем по тому, в чью область на карте попала точка
          const hit = pack.regions.filter((g) => g.view && ll[0] >= g.view[0] && ll[0] <= g.view[2] && ll[1] >= g.view[1] && ll[1] <= g.view[3])
            .sort((a, b) => (a.view[2] - a.view[0]) * (a.view[3] - a.view[1]) - (b.view[2] - b.view[0]) * (b.view[3] - b.view[1]))[0];
          if (hit && !src) values.region = hit.id;
        }
        continue;
      }
      break;
    }
    const f = {
      title: values.title, year: values.year || 1, place: values.place || '',
      lon: Math.abs(values.lon) <= 180 ? values.lon : ((((values.lon + 180) % 360) + 360) % 360) - 180, lat: Math.max(-90, Math.min(90, values.lat)),
      region: values.region, cat: values.cat, weight: Number(values.weight) || 2, text: values.text,
    };
    if (values.end != null && values.end > f.year) f.end = values.end;
    if (src) {
      if (f.end == null && src.end != null) f.end = f.year;
      this.branches.patchItem(br, src._orig || src, f);
      this.ctx.select(src.id, { jump: true });
    } else {
      const it = this.branches.addItem(br, 'event', f);
      this.ctx.select(it.id, { jump: true });
    }
  }

  // Держава: новая или правка сроков, названия, описания.
  async polity(id) {
    const br = await this.editable();
    if (!br) return;
    const src = id ? this.ctx.find(id) : null;
    const { pack } = this.ctx;
    const y = Math.max(br.divergence.year, Math.round(this.store.state.year));
    let values = src ? { ...src } : { start: y, end: y + 100, kind: 'state', region: pack.regions[0].id };
    let poly = null;
    for (;;) {
      const r = await formDialog({
        title: src ? 'Изменить державу в ветке' : 'Новая держава ветки',
        intro: src ? 'Чтобы держава пала раньше или прожила дольше, поменяйте годы.'
          : (poly ? `Контур задан: ${poly.length} точек.` : 'Сначала заполните поля, затем нарисуйте контур на карте.'),
        fields: [
          { name: 'name', label: 'Название', required: true },
          { name: 'start', label: 'Год возникновения', type: 'number', required: true, half: true },
          { name: 'end', label: 'Год конца', type: 'number', required: true, half: true },
          { name: 'kind', label: 'Тип', type: 'select', half: true, options: [{ value: 'state', label: 'государство' }, { value: 'culture', label: 'культура, общность' }] },
          { name: 'region', label: 'Регион', type: 'select', options: this.opts(pack.regions), half: true },
          { name: 'text', label: 'Описание', type: 'textarea', rows: 3, required: true },
        ],
        values,
        extra: src ? [] : [{ action: 'draw', label: poly ? 'Перерисовать контур' : 'Нарисовать контур на карте' }],
        submit: 'Сохранить',
      });
      if (!r) return;
      values = { ...values, ...r.values };
      if (r.action === 'draw' || (!src && !poly)) {
        const p = await this.map.drawPolygon('Обведите территорию: щёлкайте по карте вдоль границы.');
        if (p) poly = p;
        continue;
      }
      break;
    }
    const f = { name: values.name, start: values.start, end: Math.max(values.end, values.start), kind: values.kind, region: values.region, text: values.text };
    if (src) {
      this.branches.patchItem(br, src._orig || src, f);
      this.ctx.select(src.id);
    } else {
      const it = this.branches.addItem(br, 'polity', { ...f, shapes: [{ from: f.start, poly }] });
      this.ctx.select(it.id, { jump: true });
    }
  }

  // Новые границы державы начиная с текущего года; прежние этапы до этого года сохраняются.
  async redraw(id) {
    const br = await this.editable();
    const src = br && this.ctx.find(id);
    if (!src) return;
    const y = Math.max(src.start, Math.round(this.store.state.year));
    const poly = await this.map.drawPolygon(`Новые границы «${src.name}» с ${fmtYear(y)}: обведите территорию.`);
    if (!poly) return;
    const shapes = src.shapes.filter((s) => s.from < y).concat([{ from: y, poly }]);
    this.branches.patchItem(br, src._orig || src, { shapes });
  }

  edit(id) {
    const it = this.ctx.find(id);
    if (!it) return null;
    return it._kind === 'polity' ? this.polity(id) : this.event(id);
  }

  exportBranch(id) {
    const b = this.branches.export(id || this.store.state.branchId);
    if (b) download(`${b.title.replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 40) || 'branch'}.json`, JSON.stringify(b, null, 2));
  }

  async importBranch() {
    const text = await pickFile();
    if (!text) return;
    try {
      const b = JSON.parse(text);
      if (!b || typeof b !== 'object' || !b.title || !b.divergence) throw new Error('это не файл ветки');
      const { branch, dropped } = this.branches.import(b);
      this.store.set({ branchId: branch.id, viewMode: 'diff', tab: 'changes', selected: null });
      if (dropped) await confirmDialog('Ветка импортирована не полностью', `Пропущено записей с ошибками: ${dropped}. Чаще всего в них нет года, координат или контура.`, 'Понятно');
    } catch (e) {
      await confirmDialog('Не удалось импортировать', 'Файл не похож на ветку истории: ' + e.message, 'Понятно');
    }
  }

  // Список всех веток.
  async manage() {
    const render = () => {
      const rows = this.branches.all().map((b) => `<tr>
        <td><span class="swatch" style="background:${esc(b.color)}"></span></td>
        <td><b>${esc(b.title)}</b><br><small>${esc(fmtYear(b.divergence.year))} · изменений: ${this.branches.changeCount(b)}${b._bundled ? ' · пример' : ''}</small></td>
        <td class="nowrap">
          <button class="btn btn-small" data-a="open" data-id="${esc(b.id)}">Открыть</button>
          <button class="btn btn-small" data-a="copy" data-id="${esc(b.id)}">Копия</button>
          <button class="btn btn-small" data-a="export" data-id="${esc(b.id)}">Экспорт</button>
          ${b._bundled ? '' : `<button class="btn btn-small" data-a="delete" data-id="${esc(b.id)}">Удалить</button>`}
        </td></tr>`).join('');
      return `<div class="form"><h2>Ветки альтернативной истории</h2>
        <p class="intro">Ваши ветки хранятся в этом браузере. Чтобы сохранить их надолго или передать другому, выгрузите файл кнопкой «Экспорт».</p>
        ${rows ? `<table class="list">${rows}</table>` : '<p class="empty">Веток пока нет.</p>'}
        <div class="actions"><button class="btn" data-a="import">Импорт из файла…</button><span class="spacer"></span>
        <button class="btn" data-a="close">Закрыть</button><button class="btn btn-accent" data-a="new">+ Новая развилка</button></div></div>`;
    };
    const res = await htmlDialog(render(), (d, close) => {
      d.onclick = async (e) => {
        const { a, id } = e.target.dataset || {};
        if (!a) return;
        if (a === 'close') close(null);
        else if (a === 'open') { this.store.set({ branchId: id, viewMode: 'diff', tab: 'changes', selected: null }); close(null); }
        else if (a === 'copy') { this.branches.copy(id); d.innerHTML = render(); }
        else if (a === 'export') this.exportBranch(id);
        else close({ a, id });
      };
    }, 'wide');
    if (!res) return;
    if (res.a === 'new') await this.newBranch();
    if (res.a === 'import') await this.importBranch();
    if (res.a === 'delete') {
      const b = this.branches.get(res.id);
      if (b && await confirmDialog('Удалить ветку?', `«${b.title}», изменений: ${this.branches.changeCount(b)}. Вернуть её можно будет только из файла, если вы делали «Экспорт».`, 'Удалить')) {
        this.branches.delete(res.id);
      }
      await this.manage();
    }
  }
}
