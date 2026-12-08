# Archivos JavaScript

Un archivo por página, más unos pocos compartidos. Sin frameworks ni
compilación: cada página carga el suyo con `<script>`.

## Compartidos (todas las páginas)

- `global.js`, `global-features.js` — menú, cabecera y detalles comunes.
- `cookie-consent.js` — aviso de cookies (RGPD); hasta que se acepta no se
  carga Google Tag Manager.
- `analytics.js` — envía a Google Tag Manager los eventos de la calculadora.

## Por página

- `index.js` — portada (galería de obras).
- `anuncios.js` — compraventa de maquinaria: lee `anuncios.json` de la raíz.
- `topografia.js` — mapa, GPS, medición y parcelas del catastro.
- `licitaciones.js` — lista de licitaciones (lee `licitaciones/indice.json`).
- `analisis-licitacion.js` — compara una licitación con la base de precios,
  en el navegador (`pages/analisis-licitacion.html?licitacion=<carpeta>`).
- `comparativa-licitaciones.js` — tabla de `data/comparativa-licitaciones.json`.

## Calculadora de presupuestos (`pages/calculadora-ia.html`)

Módulos ES6 que se importan desde `main.js`:

- `main.js` — arranque y coordinación (mensajes, selección de partidas).
- `precios-loader.js` — descarga `data/base-precios.json` (comprimido si se
  puede) y la guarda en la caché del navegador (Cache API). Al cambiar la
  base, sube `CACHE_VERSION` aquí y el `?v=` de su import en `main.js`.
- `search.js` — búsqueda de partidas por palabras y sinónimos, sin IA externa.
- `presupuesto.js` — partidas elegidas, totales con IVA e impresión.
- `ui.js` — pinta el chat y el presupuesto.

El gestor de presupuestos (`pages/gestor-presupuestos.html`) lleva su código
y sus datos dentro del propio HTML; no usa esta carpeta.
