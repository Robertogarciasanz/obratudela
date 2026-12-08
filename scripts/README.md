# 🐍 Scripts Python - ObraTudela

## Uso de los scripts

Ejecuta siempre desde la raíz del proyecto (donde está `index.html`):

```bash
python scripts/nombre-del-script.py
```

## Base de precios (fuente de verdad: `data/base-precios.json`)

Ver la sección "Herramientas de presupuestos" en `CLAUDE.md` para la
arquitectura completa. Resumen de los scripts activos:

### parsear_bc3.py
Parser genérico del formato FIEBDC-3/BC3 (CYPE, Presto...). No se ejecuta
directamente, lo importan los dos scripts siguientes.

### enriquecer-base-precios.py ⭐
Lee `data/BCEXTREM26.bc3` (banco de precios original, NO versionado — hay
que colocarlo ahí antes de ejecutar) y `data/base-precios.json`, y añade:
- `capitulo`/`subcapitulo`: jerarquía real de capítulos del banco de precios.
- `desc`: rellena descripciones que faltaran, usando el texto del BC3.
- `data/precios-con-desgloses.json` (NO versionado): desglose de recursos
  (mano de obra, maquinaria, materiales) de las partidas compuestas.

```bash
python scripts/enriquecer-base-precios.py
```

### unificar-bases-precios.py ⭐
Regenera el bloque de datos incrustado en `pages/gestor-presupuestos.html`
a partir de `data/base-precios.json` (agrupando por el campo `grupo`).
Ejecútalo siempre que edites `data/base-precios.json` a mano y quieras que
el gestor refleje el cambio — **no edites el `DATA_B64` del gestor a mano**.

```bash
python scripts/unificar-bases-precios.py
```

### generar-paginas-partidas-seo.py
Genera páginas HTML estáticas en `/partidas/` (una por categoría: demolición,
imbornales, sumideros, arquetas...) con el listado completo de precios de esa
categoría en el propio HTML (no vía JS), para que buscadores e IAs puedan
leer los precios sin ejecutar nada. Añade categorías nuevas a la lista
`PARTIDAS_POPULARES` del script. Si generas páginas nuevas, añádelas también
a `sitemap.xml` y, si quieres que sean navegables, enlázalas desde
`pages/base-precios-listado.html`.

```bash
python scripts/generar-paginas-partidas-seo.py
```

### compress-precios.js / compress-precios.cjs
Generan las versiones comprimidas `.gz`/`.br` de `data/base-precios.json`
(también las regeneran `enriquecer-base-precios.py` y
`unificar-bases-precios.py` al tocar el JSON).

### buscar-bc3-placsp.py
Busca en la Plataforma de Contratación del Sector Público (PLACSP) —la
plataforma única del Estado, y de la práctica totalidad de CCAA/diputaciones/
ayuntamientos que publican en ella— licitaciones que lleven adjunto un banco
de precios en formato BC3, y los descarga a `datos-licitaciones/descargas/`
(no versionado) junto con un `resumen*.json` con expediente, órgano, importe
y título de cada una. Es un descubrimiento pasivo (PLACSP no tiene API de
búsqueda por palabra clave): recorre las licitaciones y se queda con las que
tengan algún documento BC3 (por extensión `.bc3` del nombre o por su tipo de
documento declarado, bajo cualquier etiqueta `*DocumentReference`).
Independiente de la base de precios del sitio — no toca
`data/base-precios.json`.

No cubre comunidades autónomas con plataforma de contratación propia e
independiente de PLACSP (p. ej. Catalunya, Euskadi) — eso necesitaría un
conector por plataforma, no este mismo script.

Probado en vivo contra PLACSP (no es una versión teórica) para el feed en
vivo y los archivos mensuales: encuentra y descarga bancos de precios BC3
reales de licitaciones de obra pública. El archivo **anual** (`--anio`) es
una extrapolación del mismo patrón de nombre que el mensual, sin confirmar
contra el sitio real — si falla, `--todos` lo avisa y sigue sin detenerse.

```bash
python scripts/buscar-bc3-placsp.py                                    # ultimos 30 dias, feed en vivo
python scripts/buscar-bc3-placsp.py --verbose                          # con detalle
python scripts/buscar-bc3-placsp.py --dias 15 --max-expedientes 50 --verbose
python scripts/buscar-bc3-placsp.py --no-descargar                     # solo listar, sin bajar archivos
python scripts/buscar-bc3-placsp.py --desde-ultima                     # continua desde la ultima vez
python scripts/buscar-bc3-placsp.py --mes 2026-01                      # un mes concreto (archivo mensual)
python scripts/buscar-bc3-placsp.py --anio 2022                        # un anio cerrado (archivo anual)
python scripts/buscar-bc3-placsp.py --todos                            # barrido historico completo (tarda, pesa)
```

## Después de regenerar `data/base-precios.json`

1. Actualiza `CACHE_VERSION` en `js/precios-loader.js`.
2. Sube en uno el parámetro `?v=` del import de `precios-loader.js` en
   `js/main.js` (cache-busting del módulo).
3. Si ha cambiado el número total de partidas, revisa los textos que lo
   mencionan (`pages/gestor-presupuestos.html`, `pages/calculadora-ia.html`,
   `CLAUDE.md`).

### actualizar-precios-licitaciones.py ⭐
Compara las licitaciones de `licitaciones/` con `data/base-precios.json` y
regenera la comparativa (`data/comparativa-licitaciones.json` y las cifras de
`pages/comparativa-licitaciones.html`) y las partidas de licitaciones que no
están en la base (`data/partidas-licitaciones.json` y `.json.gz`, las que carga
el botón del gestor). Las partidas que ya existían conservan su código `LIC26`.
Ejecútalo cada vez que descargues licitaciones nuevas, después de
`generar-licitaciones.py --copiar-en .`. Solo usa la biblioteca estándar.

```bash
python scripts/actualizar-precios-licitaciones.py
```

## Otros scripts

- `generar-licitaciones.py` — ordena los BC3 descargados en
  `datos-licitaciones/` y rehace `licitaciones/` (`--copiar-en .`). Usa
  `provincias.py` para deducir la provincia de cada licitación.
- `generar-base-ligera.py` — regenera `data/base-precios-ligero.json`, la
  base reducida que usa la API de `api-agentes/`. Ejecútalo si cambia
  `data/base-precios.json`.
- `generar-superficies-bici.py` — calcula `api-agentes/bici-superficies.js`
  a partir de las piezas de la bici de cenital.org (para la API).
- `avisar-buscadores.py` — avisa a Bing y otros buscadores (IndexNow) de las
  páginas cambiadas, después de publicar.
- `iniciar-servidor.bat` — servidor local en http://localhost:8080.

Históricos (sirvieron para una migración ya hecha; no hace falta volver a
ejecutarlos): `actualizar-gestor-2026.py`, `reclasificar-oficios.py` y
`recuperar-descripciones-perdidas.py`.
