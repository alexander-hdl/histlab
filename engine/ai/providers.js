// Подключение к языковым моделям. Движок не привязан к поставщику:
//   manual    — без ключа: запрос копируется в любой чат, ответ вставляется обратно;
//   openai    — любой сервис с OpenAI-совместимым API (OpenAI, OpenRouter, DeepSeek, Mistral, Ollama, LM Studio…);
//   anthropic — Claude через Messages API.
// Чтобы добавить поставщика, опишите его здесь: заголовок, значения по умолчанию и функцию call().

export const PROVIDERS = {
  manual: {
    title: 'Без ключа — через любой чат-ИИ (копировать и вставить)',
    needs: [],
  },
  openai: {
    title: 'OpenAI-совместимый API',
    needs: ['baseUrl', 'model', 'key'],
    defaults: { baseUrl: 'https://api.openai.com/v1', model: '' },
    hint: 'Подходит для OpenAI, OpenRouter (https://openrouter.ai/api/v1), DeepSeek, Mistral и локальных моделей: Ollama (http://localhost:11434/v1), LM Studio (http://localhost:1234/v1). Для локальных ключ не нужен.',
    async call(cfg, { system, user }, signal) {
      const headers = { 'Content-Type': 'application/json' };
      if (cfg.key) headers.Authorization = `Bearer ${cfg.key}`;
      const r = await fetch(cfg.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
        method: 'POST',
        signal,
        headers,
        body: JSON.stringify({
          model: cfg.model,
          messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        }),
      });
      const data = await readJson(r);
      const text = data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
      if (!text) throw new Error('Модель вернула пустой ответ.');
      return typeof text === 'string' ? text : text.map((p) => p.text || '').join('');
    },
  },
  anthropic: {
    title: 'Anthropic (Claude)',
    needs: ['baseUrl', 'model', 'key'],
    defaults: { baseUrl: 'https://api.anthropic.com', model: 'claude-opus-5-5' },
    hint: 'Ключ создаётся в консоли Anthropic. Запрос уходит из браузера напрямую в API.',
    async call(cfg, { system, user }, signal) {
      const url = cfg.baseUrl.replace(/\/+$/, '') + '/v1/messages';
      const send = (withFallback) => fetch(url, {
        method: 'POST',
        signal,
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': cfg.key,
          'anthropic-version': '2026-10-21',
          'anthropic-dangerous-direct-browser-access': 'true',
          ...(withFallback ? { 'anthropic-beta': 'server-side-fallback-2026-07-01' } : {}),
        },
        body: JSON.stringify({
          model: cfg.model,
          max_tokens: 16000,
          system,
          messages: [{ role: 'user', content: user }],
          // При отказе классификатора безопасности сервер сам переключится на запасную модель.
          ...(withFallback ? { fallbacks: 'default' } : {}),
        }),
      });
      let r = await send(true);
      if (r.status === 400) r = await send(false); // модель или учётная запись без серверных запасных моделей
      const data = await readJson(r);
      if (data.stop_reason === 'refusal') throw new Error('Модель отказалась отвечать на этот запрос.');
      const text = (data.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
      if (!text) throw new Error('Модель вернула пустой ответ.');
      if (data.stop_reason === 'max_tokens') throw new Error('Ответ оборвался по лимиту длины — уменьшите число событий.');
      return text;
    },
  },
};

async function readJson(r) {
  let data = null;
  try {
    data = await r.json();
  } catch { /* тело не JSON */ }
  if (!r.ok) {
    const msg = data && data.error && (data.error.message || data.error.type || data.error);
    throw new Error(`Сервис ответил ${r.status}${msg ? ': ' + (typeof msg === 'string' ? msg : JSON.stringify(msg)) : ''}`);
  }
  if (!data) throw new Error('Сервис вернул ответ не в формате JSON.');
  return data;
}

// signal (необязательно) прерывает запрос, если ответ больше не нужен.
export async function complete(cfg, prompt, signal) {
  const p = PROVIDERS[cfg.provider];
  if (!p || !p.call) throw new Error('Для этого режима автоматический запрос не предусмотрен.');
  try {
    return await p.call(cfg, prompt, signal);
  } catch (e) {
    if (e instanceof TypeError) {
      throw new Error('Не удалось связаться с сервисом: проверьте адрес, сеть и разрешает ли сервис запросы из браузера (CORS).');
    }
    throw e;
  }
}
