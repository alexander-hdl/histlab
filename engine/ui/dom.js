// Мелкие помощники интерфейса: экранирование и диалоги.

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

const dlg = () => document.getElementById('dlg');

function fieldHtml(f, v) {
  const val = v ?? '';
  const req = f.required ? ' required' : '';
  let input;
  if (f.type === 'textarea') {
    input = `<textarea name="${f.name}" rows="${f.rows || 4}"${req} placeholder="${esc(f.placeholder || '')}">${esc(val)}</textarea>`;
  } else if (f.type === 'select') {
    input = `<select name="${f.name}">${f.options.map((o) => `<option value="${esc(o.value)}"${String(o.value) === String(val) ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</select>`;
  } else {
    const step = f.type === 'number' ? ` step="${f.step || 1}"` : '';
    input = `<input name="${f.name}" type="${f.type || 'text'}" value="${esc(val)}"${req}${step} placeholder="${esc(f.placeholder || '')}" autocomplete="off">`;
  }
  return `<label class="field${f.half ? ' half' : ''}${f.third ? ' third' : ''}"><span>${esc(f.label)}</span>${input}${f.hint ? `<small>${esc(f.hint)}</small>` : ''}</label>`;
}

// Диалог-форма. Возвращает {action, values} или null при отмене.
// extra — дополнительные кнопки [{action, label}], которые закрывают форму, сохранив введённое.
export function formDialog({ title, intro, fields, values = {}, submit = 'Сохранить', extra = [] }) {
  const d = dlg();
  return new Promise((resolve) => {
    d.className = 'dialog';
    d.innerHTML = `<form class="form" novalidate>
      <h2>${esc(title)}</h2>
      ${intro ? `<p class="intro">${intro}</p>` : ''}
      <div class="fields">${fields.map((f) => fieldHtml(f, values[f.name])).join('')}</div>
      <p class="form-error" hidden></p>
      <div class="actions">
        ${extra.map((x) => `<button type="button" class="btn" data-action="${x.action}">${esc(x.label)}</button>`).join('')}
        <span class="spacer"></span>
        <button type="button" class="btn" data-action="cancel">Отмена</button>
        <button type="submit" class="btn btn-accent">${esc(submit)}</button>
      </div></form>`;
    const form = d.querySelector('form');
    const errBox = d.querySelector('.form-error');
    const read = () => {
      const out = {};
      for (const f of fields) {
        const el = form.elements[f.name];
        if (!el) continue;
        let v = el.value.trim();
        if (f.type === 'number') v = v === '' ? null : Number(v);
        out[f.name] = v;
      }
      return out;
    };
    const done = (r) => {
      d.oncancel = null;
      d.close();
      resolve(r);
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      const values2 = read();
      const missing = fields.find((f) => f.required && (values2[f.name] === '' || values2[f.name] == null || Number.isNaN(values2[f.name])));
      if (missing) {
        errBox.textContent = `Заполните поле «${missing.label}».`;
        errBox.hidden = false;
        form.elements[missing.name].focus();
        return;
      }
      done({ action: 'submit', values: values2 });
    };
    form.onclick = (e) => {
      const a = e.target.dataset && e.target.dataset.action;
      if (!a) return;
      if (a === 'cancel') done(null);
      else done({ action: a, values: read() });
    };
    d.oncancel = (e) => { e.preventDefault(); done(null); };
    d.showModal();
  });
}

// Произвольный диалог: html + обработчик щелчков. close(result) закрывает его.
export function htmlDialog(html, setup, cls = '') {
  const d = dlg();
  return new Promise((resolve) => {
    d.className = 'dialog ' + cls;
    d.innerHTML = html;
    const close = (r) => {
      d.oncancel = null;
      d.onclick = null;
      d.onchange = null;
      d.close();
      resolve(r);
    };
    d.oncancel = (e) => { e.preventDefault(); close(null); };
    setup(d, close);
    d.showModal();
  });
}

export function confirmDialog(title, text, yes = 'Да') {
  return htmlDialog(`<div class="form"><h2>${esc(title)}</h2><p class="intro">${esc(text)}</p>
    <div class="actions"><span class="spacer"></span><button class="btn" data-a="no">Отмена</button><button class="btn btn-accent" data-a="yes">${esc(yes)}</button></div></div>`,
  (d, close) => {
    d.onclick = (e) => {
      const a = e.target.dataset && e.target.dataset.a;
      if (a) close(a === 'yes');
    };
  });
}

export function download(filename, text) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

export function pickFile(accept = '.json') {
  return new Promise((resolve) => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = accept;
    inp.onchange = async () => resolve(inp.files[0] ? await inp.files[0].text() : null);
    inp.click();
  });
}
