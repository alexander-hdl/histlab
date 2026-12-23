// Диалог ИИ-помощника: настройка подключения, запрос, просмотр предложений и перенос их в ветку.
import { PROVIDERS, complete } from '../ai/providers.js';
import { buildPrompt, parseProposal } from '../ai/prompt.js';
import { fmtYear } from '../core/time.js';
import { esc, htmlDialog } from './dom.js';

const LS_KEY = 'histlab.ai';
const TYPE = { remove: 'не произошло', patch: 'изменилось', event: 'новое событие', polity: 'новая держава', place: 'новый город' };
// Ключи хранятся отдельно для каждого поставщика, чтобы ключ одного сервиса не ушёл другому.
let sessionKeys = {}; // ключи, которые пользователь не просил запоминать, живут только до закрытия вкладки

function loadCfg() {
  let c = {};
  try { c = JSON.parse(localStorage.getItem(LS_KEY)) || {}; } catch { /* нет настроек */ }
  const { key, keys, ...rest } = c;
  const saved = keys && typeof keys === 'object' ? keys : key && c.provider ? { [c.provider]: key } : {}; // key — прежний формат настроек
  return { provider: 'manual', baseUrl: '', model: '', remember: false, horizon: 150, count: 10, ...rest, keys: { ...sessionKeys, ...saved } };
}

function saveCfg(c) {
  sessionKeys = c.remember ? {} : { ...c.keys };
  const out = { provider: c.provider, baseUrl: c.baseUrl, model: c.model, remember: c.remember, horizon: c.horizon, count: c.count };
  if (c.remember) out.keys = c.keys;
  try { localStorage.setItem(LS_KEY, JSON.stringify(out)); } catch { /* хранилище недоступно */ }
}

export class AiAssistant {
  constructor(ctx, editor) {
    this.ctx = ctx;
    this.editor = editor;
  }

  async open() {
    const br = await this.editor.editable();
    if (!br) return;
    const cfg = loadCfg();
    let proposal = null;
    let prompt = null;
    let busy = false;
    let error = '';
    let closed = false;
    const abort = new AbortController();

    const view = () => {
      const p = PROVIDERS[cfg.provider] || PROVIDERS.manual;
      const api = p.needs.length > 0;
      const d = p.defaults || {};
      return `<div class="form ai">
        <h2>ИИ-помощник</h2>
        <p class="intro">Развилка: <b>${esc(fmtYear(br.divergence.year))}</b> — ${esc(br.divergence.title || br.title)}. Модель предложит последствия, вы выберете, что взять в ветку.</p>
        <div class="fields">
          <label class="field"><span>Как обращаться к модели</span>
            <select name="provider">${Object.entries(PROVIDERS).map(([id, x]) => `<option value="${id}"${id === cfg.provider ? ' selected' : ''}>${esc(x.title)}</option>`).join('')}</select>
            ${p.hint ? `<small>${esc(p.hint)}</small>` : ''}</label>
          ${api ? `<label class="field half"><span>Адрес API</span><input name="baseUrl" value="${esc(cfg.baseUrl || d.baseUrl || '')}" placeholder="${esc(d.baseUrl || '')}"></label>
          <label class="field half"><span>Модель</span><input name="model" value="${esc(cfg.model || d.model || '')}" placeholder="название модели"></label>
          <label class="field"><span>Ключ API</span><input name="key" type="password" value="${esc(cfg.keys[cfg.provider] || '')}" autocomplete="off" placeholder="вводите сами; сайт никуда его не отправляет, кроме указанного адреса">
            <span class="check"><input type="checkbox" name="remember"${cfg.remember ? ' checked' : ''}> запомнить ключ в этом браузере (иначе — до закрытия вкладки)</span></label>` : ''}
          <label class="field half"><span>Горизонт, лет после развилки</span><input name="horizon" type="number" min="10" max="2000" value="${cfg.horizon}"></label>
          <label class="field half"><span>Сколько новых событий</span><input name="count" type="number" min="3" max="30" value="${cfg.count}"></label>
          <label class="field"><span>Пожелания к сценарию</span><textarea name="notes" rows="2" placeholder="Например: больше внимания Америке и торговле">${esc(cfg.notes || '')}</textarea></label>
        </div>
        ${!api && prompt ? `<div class="manual">
          <label class="field"><span>1. Скопируйте запрос и отправьте его в любой чат-ИИ</span><textarea name="prompt" rows="6" readonly>${esc(prompt.system + '\n\n' + prompt.user)}</textarea></label>
          <button type="button" class="btn btn-small" data-a="copy">Скопировать запрос</button>
          <label class="field"><span>2. Вставьте сюда ответ модели</span><textarea name="answer" rows="6" placeholder="{ &quot;summary&quot;: … }"></textarea></label>
        </div>` : ''}
        ${error ? `<p class="form-error">${esc(error)}</p>` : ''}
        ${busy ? '<p class="busy">Модель думает… обычно это занимает до минуты.</p>' : ''}
        ${proposal ? this.proposalHtml(proposal) : ''}
        <div class="actions">
          <span class="spacer"></span>
          <button type="button" class="btn" data-a="close">Закрыть</button>
          ${api ? `<button type="button" class="btn ${proposal ? '' : 'btn-accent'}" data-a="ask"${busy ? ' disabled' : ''}>${proposal ? 'Спросить ещё раз' : 'Спросить модель'}</button>`
    : (prompt ? '<button type="button" class="btn btn-accent" data-a="parse">Разобрать ответ</button>' : '<button type="button" class="btn btn-accent" data-a="make">Составить запрос</button>')}
          ${proposal && proposal.items.length ? '<button type="button" class="btn btn-accent" data-a="apply">Добавить выбранное в ветку</button>' : ''}
        </div></div>`;
    };

    await htmlDialog(view(), (d, close) => {
      const read = () => {
        // ключ в поле принадлежит прежнему поставщику, поэтому читаем его до смены provider
        const key = d.querySelector('[name=key]');
        if (key) cfg.keys[cfg.provider] = key.value.trim();
        for (const name of ['provider', 'baseUrl', 'model', 'notes']) {
          const el = d.querySelector(`[name=${name}]`);
          if (el) cfg[name] = el.value.trim();
        }
        const rem = d.querySelector('[name=remember]');
        if (rem) cfg.remember = rem.checked;
        cfg.horizon = Math.max(10, Math.min(2000, Number(d.querySelector('[name=horizon]').value) || 150));
        cfg.count = Math.max(3, Math.min(30, Number(d.querySelector('[name=count]').value) || 10));
        saveCfg(cfg);
      };
      const redraw = () => {
        const answer = d.querySelector('[name=answer]');
        const keep = answer ? answer.value : '';
        d.innerHTML = view();
        const a2 = d.querySelector('[name=answer]');
        if (a2) a2.value = keep;
      };
      const makePrompt = () => buildPrompt({
        pack: this.ctx.pack, branch: br, world: this.ctx.world(), horizon: cfg.horizon, count: cfg.count, notes: cfg.notes,
      });
      const parse = (text) => parseProposal(text, {
        pack: this.ctx.pack, divergenceYear: br.divergence.year, find: (id) => this.ctx.findReal(id),
      });
      d.onchange = (e) => {
        if (e.target.name !== 'provider') return;
        const answer = d.querySelector('[name=answer]');
        read();
        // у каждого поставщика свои адрес и модель по умолчанию
        cfg.baseUrl = '';
        cfg.model = '';
        saveCfg(cfg);
        prompt = null;
        error = '';
        if (answer) answer.value = '';
        redraw();
      };
      d.onclick = async (e) => {
        const a = e.target.dataset && e.target.dataset.a;
        if (!a) return;
        if (a === 'close') { read(); close(null); return; }
        if (a === 'copy') {
          const t = d.querySelector('[name=prompt]');
          t.select();
          try { await navigator.clipboard.writeText(t.value); e.target.textContent = 'Скопировано'; } catch { document.execCommand('copy'); }
          return;
        }
        if (a === 'make') { read(); prompt = makePrompt(); error = ''; redraw(); return; }
        if (a === 'parse') {
          read();
          try { proposal = parse(d.querySelector('[name=answer]').value); error = ''; } catch (err) { error = err.message; }
          redraw();
          return;
        }
        if (a === 'ask') {
          read();
          const p = PROVIDERS[cfg.provider];
          const run = { ...cfg, baseUrl: cfg.baseUrl || p.defaults.baseUrl, model: cfg.model || p.defaults.model, key: cfg.keys[cfg.provider] || '' };
          if (!run.model) { error = 'Укажите название модели.'; redraw(); return; }
          busy = true; error = ''; redraw();
          let text = null;
          try {
            text = await complete(run, makePrompt(), abort.signal);
          } catch (err) {
            error = err.message;
          }
          if (closed) return; // окно закрыли: в общем диалоге уже может быть другая форма
          read(); // пока модель думала, поля могли изменить
          if (text !== null) {
            try { proposal = parse(text); } catch (err) { error = err.message; }
          }
          busy = false;
          redraw();
          return;
        }
        if (a === 'apply') {
          const picked = [...d.querySelectorAll('input[data-i]:checked')].map((el) => proposal.items[Number(el.dataset.i)]);
          this.apply(br, picked);
          read();
          close(picked.length);
        }
      };
    }, 'wide');
    closed = true;
    abort.abort();
  }

  proposalHtml(p) {
    const rows = p.items.map((it, i) => `<label class="prop type-${it.type}">
      <input type="checkbox" data-i="${i}" checked>
      <span class="prop-body"><span class="prop-head"><b>${esc(fmtYear(it.year))}</b> · <em>${TYPE[it.type]}</em> · ${esc(it.label)}</span>
      ${it.event ? `<span class="prop-text">${esc(it.event.text)}</span>` : ''}
      ${it.polity ? `<span class="prop-text">${esc(it.polity.text)}</span>` : ''}
      ${it.place ? `<span class="prop-text">${esc(it.place.text)}</span>` : ''}
      ${it.changes ? `<span class="prop-text">${esc(Object.entries(it.changes).filter(([k]) => k !== 'names').map(([k, v]) => `${k}: ${v}`).join('; '))}</span>` : ''}
      ${it.why ? `<span class="prop-why">Почему: ${esc(it.why)}</span>` : ''}</span></label>`).join('');
    return `<div class="proposal">
      <h4>Предложение модели</h4>
      ${p.summary ? `<p class="text">${esc(p.summary)}</p>` : ''}
      ${rows || '<p class="empty">Модель не предложила ни одного подходящего изменения.</p>'}
      ${p.skipped.length ? `<details class="orig"><summary>Отброшено при проверке: ${p.skipped.length}</summary><p>${p.skipped.map(esc).join('<br>')}</p></details>` : ''}
    </div>`;
  }

  apply(br, items) {
    const b = this.ctx.branches;
    for (const it of items) {
      if (it.type === 'remove') b.removeItem(br, it.id);
      else if (it.type === 'patch') b.patchItem(br, it.orig._orig || it.orig, it.changes);
      else if (it.type === 'event') b.addItem(br, 'event', it.event);
      else if (it.type === 'polity') b.addItem(br, 'polity', it.polity);
      else if (it.type === 'place') b.addItem(br, 'place', it.place);
    }
    if (items.length) this.ctx.store.set({ viewMode: 'diff', tab: 'changes', selected: null });
  }
}
