// Настройки движка. Здесь нет ничего про историю — только где лежат данные и как себя ведёт интерфейс.
export const CONFIG = {
  pack: 'data/real/pack.json',
  branches: 'data/branches/index.json',
  lessons: 'data/lessons/index.json', // готовые уроки (необязательно)
  // Береговая линия (Natural Earth через world-atlas), лежит в проекте
  land: 'vendor/land-50m.json',
  // ориентиры (необязательно): реки, озёра, современные города — Natural Earth, сборка tools/build_geo.py
  geo: { rivers: 'vendor/geo/rivers.json', lakes: 'vendor/geo/lakes.json', places: 'vendor/geo/places.json' },
  windows: [5, 10, 25, 50, 100],
  defaultWindow: 25,
  speeds: [2, 5, 20, 50, 100],
  defaultSpeed: 20,
  storageKey: 'histlab',
  // ИИ-помощник виден только при запуске со своего компьютера; на опубликованном сайте он скрыт
  ai: ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname),
};
