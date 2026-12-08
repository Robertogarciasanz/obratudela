# ObraTudela — Web corporativa

Sitio web de **Excavaciones y Servicios Arturo S.L.**, empresa de excavaciones,
movimiento de tierras y obra civil en Tudela de Duero (Valladolid).

**[www.obratudela.com](https://www.obratudela.com)**

HTML, CSS y JavaScript sin frameworks ni compilación: los archivos se publican
tal cual.

## Qué hay en la web

- **Portada, obras, alquileres** (enlaza a Maquiduero) **y topografía** con mapa,
  GPS y catastro.
- **Gestor de presupuestos** (`pages/gestor-presupuestos.html`) y
  **calculadora** (`pages/calculadora-ia.html`), con la base de precios
  BCEXTREM 2026: **63.447 partidas** en `data/base-precios.json`.
- **Licitaciones públicas** (`pages/licitaciones.html`), con comparativa de
  precios frente a la base.
- **Compraventa de maquinaria** (`pages/anuncios.html`, datos en `anuncios.json`).
- **API de pago para agentes de IA** (`api-agentes/`, se despliega aparte en
  Cloudflare).
- **App instalable** (PWA: `manifest.json` + `sw.js`).

## Estructura de carpetas

```
/
├── index.html            # Portada
├── anuncios.html         # Redirección antigua a pages/anuncios.html
├── anuncios.json         # Anuncios de maquinaria (lo gestiona admin-server.js)
├── manifest.json, sw.js  # App instalable (PWA): tienen que estar en la raíz
├── robots.txt, sitemap.xml, llms.txt, CNAME
├── BingSiteAuth.xml, google*.html, f7183483….txt   # Verificaciones de buscadores (no mover)
│
├── pages/                # Páginas de la web (obras, anuncios, topografía, gestor, calculadora…)
├── partidas/             # Páginas SEO de precios por oficio (generadas por scripts/)
├── licitaciones/         # Licitaciones públicas (generado por scripts/generar-licitaciones.py)
├── api/                  # Redirección antigua a pages/api-agentes.html
├── api-agentes/          # Cloudflare Worker de la API de pago (se despliega aparte)
│
├── css/                  # Un CSS por página + global.css, header.css, correcciones.css
├── js/                   # Un JS por página + compartidos
├── fonts/                # Fuentes WOFF2 autoalojadas
├── img/                  # Imágenes en WebP (400w/800w/1200w); img/anuncios/<id>/ por anuncio
├── video/                # Vídeo de la portada (sin sonido)
├── data/                 # Base de precios (JSON + .gz/.br) y datos que leen las páginas
│
├── scripts/              # Scripts de la oficina (Python/Node, iniciar-servidor.bat). NO se publican
├── docs/                 # Documentación (docs/index.html redirige a la página de la API)
└── .github/workflows/    # deploy.yml: push a main → GitHub Pages
```

---

## Publicar cambios

Cada `git push` a la rama `main` publica la web en **www.obratudela.com** en
menos de un minuto (GitHub Actions, `.github/workflows/deploy.yml`). No hay
entorno de pruebas: lo que entra en `main` se ve al momento.

Para probar en local antes de publicar:

```bash
python -m http.server 8080      # o doble clic en scripts\iniciar-servidor.bat
```

y abrir [http://localhost:8080](http://localhost:8080).

El panel de anuncios (`admin-server.js`, `iniciar-admin.bat`) solo vive en el
ordenador de la oficina y no está en el repositorio.

---

## Empresa

| | |
|---

## Más documentación

- **[CLAUDE.md](CLAUDE.md)** — Contexto técnico completo del proyecto
- **[docs/README-BASE-DATOS.md](docs/README-BASE-DATOS.md)** — Base de precios
- **[scripts/README.md](scripts/README.md)** — Qué hace cada script
- **[js/README.md](js/README.md)** — Qué hace cada archivo JavaScript
- **[api-agentes/LEEME.md](api-agentes/LEEME.md)** — API para agentes de IA

---

## Licencia

© 2026 Excavaciones y Servicios Arturo S.L. Todos los derechos reservados.

La base de datos BCEXTREM es propiedad de la Junta de Extremadura y se utiliza
bajo licencia de uso.
