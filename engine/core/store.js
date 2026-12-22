// Крошечное хранилище состояния: set() сообщает подписчикам, какие ключи изменились.
export function createStore(initial) {
  const state = { ...initial };
  const subs = [];
  const notify = (changed) => {
    for (const s of subs) if (!s.keys || s.keys.some((k) => changed.includes(k))) s.fn(state, changed);
  };
  return {
    state,
    set(patch) {
      const changed = Object.keys(patch).filter((k) => state[k] !== patch[k]);
      if (!changed.length) return;
      Object.assign(state, patch);
      notify(changed);
    },
    on(keys, fn) {
      subs.push({ keys, fn });
    },
  };
}
