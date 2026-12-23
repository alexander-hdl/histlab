# Сторонние файлы

Лежат в проекте, чтобы сайт работал без интернета. Скачаны с jsDelivr (зеркало npm) 25.11.2026.

| Файл | Что это | Версия | Лицензия | Источник |
|---|---|---|---|---|
| `d3.min.js` | библиотека D3: проекция карты, масштабирование, привязка данных к SVG | 7.9.0 | ISC | <https://cdn.jsdelivr.net/npm/d3@7.9.0/dist/d3.min.js> |
| `topojson-client.min.js` | чтение формата TopoJSON | 3.1.0 | ISC | <https://cdn.jsdelivr.net/npm/topojson-client@3.1.0/dist/topojson-client.min.js> |
| `land-50m.json` | береговая линия мира, масштаб 1:50 млн | world-atlas 2.0.2 | ISC; данные Natural Earth — общественное достояние | <https://cdn.jsdelivr.net/npm/world-atlas@2.0.2/land-50m.json> |
| `geo/rivers.json`, `geo/lakes.json`, `geo/places.json` | реки, озёра и современные города — ориентиры на карте | Natural Earth 5.x: реки и озёра 1:10 млн, города 1:50 млн | общественное достояние | <https://github.com/nvkelso/natural-earth-vector> (папка `geojson`) |
| `land-lowres.json` | облегчённая береговая линия для общего вида карты (около 150 КБ) | производная от `land-50m.json`, сборка `tools/build_lowres.py` | как у `land-50m.json` | — |

Файлы в `geo/` — не копии, а сжатая выборка: линии упрощены, оставлены только названия и ранг, убраны
водохранилища, каналы и научные станции. Собираются скриптом `tools/build_geo.py` из трёх исходных файлов:
`ne_10m_rivers_lake_centerlines.geojson`, `ne_10m_lakes.geojson`, `ne_50m_populated_places.geojson` (скачаны 25.11.2026).
Русские названия рек взяты из `tools/river-names.ru.json`. Если удалить папку `geo/`, сайт продолжит работать — без ориентиров.

Чтобы обновить библиотеку, замените файл новой версией с того же адреса (поменяв номер версии).
Подключаются они в `index.html`, движок берёт их через `engine/lib.js`.
