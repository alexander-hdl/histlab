// Единственное место, где движок берёт сторонние библиотеки.
// Они лежат в vendor/ и подключаются в index.html обычными <script>, поэтому сайт работает без интернета.
if (!window.d3 || !window.topojson) {
  throw new Error('Не загружены библиотеки из папки vendor/ (d3.min.js, topojson-client.min.js).');
}
export const d3 = window.d3;
export const feature = window.topojson.feature;
