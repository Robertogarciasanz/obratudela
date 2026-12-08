// Página de licitaciones públicas: lee licitaciones/indice.json (lo genera
// scripts/generar-licitaciones.py) y pinta la lista con buscador, orden y
// desplegable de provincia (agrupado por comunidad, Castilla y León primero).
(function () {
  'use strict';

  const INDICE = '../licitaciones/indice.json';
  // Las que no traen provincia en el índice se marcan como de la zona por estas palabras
  const ZONA = /\b(valladolid|castilla y le[oó]n|junta de castilla|tudela de duero|palencia|segovia|burgos|zamora|salamanca|soria|le[oó]n)\b/i;

  const lista = document.getElementById('lista');
  const vacio = document.getElementById('vacio');
  const resumen = document.getElementById('resumen');
  const buscar = document.getElementById('buscar');
  const orden = document.getElementById('orden');
  const provincia = document.getElementById('provincia');
  const NUESTRA = 'Castilla y León';

  let licitaciones = [];

  const fmtEuros = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 0, useGrouping: 'always' });
  const fmtFecha = new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'long', year: 'numeric' });

  // Quita tildes y pasa a minúsculas para que «demolicion» encuentre «Demolición»
  function normalizar(s) {
    return (s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  }

  // Importe corto para la cifra grande: 1,46 M€ / 399 mil €
  function importeCorto(v) {
    if (v >= 1e6) return { cifra: (v / 1e6).toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 }), unidad: 'M€' };
    if (v >= 1e3) return { cifra: Math.round(v / 1e3).toLocaleString('es-ES'), unidad: 'mil €' };
    return { cifra: fmtEuros.format(v), unidad: '€' };
  }

  // Posición en la regla: escala logarítmica de 10.000 € (0 %) a 10 millones (100 %)
  function porcentajeRegla(v) {
    if (!v || v <= 0) return 0;
    const p = (Math.log10(v) - 4) / 3 * 100;
    return Math.max(2, Math.min(100, p));
  }

  // Carpeta de la licitación a partir de su URL pública (…/licitaciones/<carpeta>/)
  function carpeta(url) {
    const partes = (url || '').split('/').filter(Boolean);
    return partes[partes.length - 1] || '';
  }

  function escapar(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Los BC3 muy grandes (más de 10 MB) no se suben a la web: en el índice
  // llevan "bc3": false y, si lo hay, "enlace_documento" con el original oficial.
  function enlaceBC3(l, base) {
    if (l.bc3 !== false) return `<a href="${base}original.bc3" download>Descargar BC3</a>`;
    if (l.enlace_documento && /^https:\/\//.test(l.enlace_documento)) {
      return `<a href="${escapar(l.enlace_documento)}" target="_blank" rel="noopener nofollow">BC3 en la web oficial</a>`;
    }
    return '';
  }

  function fecha(iso) {
    const d = new Date(iso + 'T00:00:00');
    return isNaN(d) ? iso : fmtFecha.format(d);
  }

  // Valor del desplegable: '' (todas), 'c:<comunidad>', 'p:<provincia>' o '-' (sin provincia)
  function enProvincia(l, valor) {
    if (!valor) return true;
    if (valor === '-') return !l.provincia;
    if (valor.startsWith('c:')) return l.comunidad === valor.slice(2);
    return l.provincia === valor.slice(2);
  }

  // Rellena el desplegable con las provincias que tienen licitaciones, agrupadas
  // por comunidad (Castilla y León la primera) y con cuántas hay en cada una
  function rellenarProvincias() {
    const comunidades = new Map();
    let sinProvincia = 0;
    licitaciones.forEach(l => {
      if (!l.provincia) { sinProvincia++; return; }
      if (!comunidades.has(l.comunidad)) comunidades.set(l.comunidad, new Map());
      const provs = comunidades.get(l.comunidad);
      provs.set(l.provincia, (provs.get(l.provincia) || 0) + 1);
    });
    const nombres = [...comunidades.keys()].sort((a, b) =>
      (b === NUESTRA) - (a === NUESTRA) || a.localeCompare(b, 'es'));
    let html = `<option value="">Todas las provincias (${licitaciones.length})</option>`;
    nombres.forEach(c => {
      const provs = comunidades.get(c);
      const total = [...provs.values()].reduce((s, n) => s + n, 0);
      html += `<optgroup label="${escapar(c)}">`;
      // La comunidad entera solo si tiene más de una provincia
      if (provs.size > 1) html += `<option value="c:${escapar(c)}">Toda ${escapar(c)} (${total})</option>`;
      [...provs.keys()].sort((a, b) => a.localeCompare(b, 'es')).forEach(p => {
        html += `<option value="p:${escapar(p)}">${escapar(p)} (${provs.get(p)})</option>`;
      });
      html += '</optgroup>';
    });
    if (sinProvincia) html += `<option value="-">Sin provincia (${sinProvincia})</option>`;
    provincia.innerHTML = html;
  }

  function pintar() {
    const q = normalizar(buscar.value.trim());
    let filas = licitaciones.filter(l =>
      (!q || l._texto.includes(q)) && enProvincia(l, provincia.value));

    const criterio = orden.value;
    filas = filas.slice().sort((a, b) => {
      if (criterio === 'importe-asc') return a.total - b.total;
      if (criterio === 'partidas-desc') return b.partidas - a.partidas;
      if (criterio === 'titulo') return a.titulo.localeCompare(b.titulo, 'es');
      if (criterio === 'fecha-desc') return (b.fecha || '').localeCompare(a.fecha || '');
      return b.total - a.total;
    });
    // Las de la zona, siempre primero
    filas.sort((a, b) => (b._cerca ? 1 : 0) - (a._cerca ? 1 : 0));

    lista.innerHTML = filas.map(l => {
      const base = '../licitaciones/' + encodeURIComponent(l._carpeta) + '/';
      const imp = importeCorto(l.total);
      return `
      <li class="lic-item${l._cerca ? ' cerca' : ''}">
        <div class="lic-texto">
          ${l._cerca ? '<span class="lic-etiqueta">En Castilla y León</span>' : ''}
          <h2 class="lic-titulo">${escapar(l.titulo)}</h2>
          <p class="lic-organismo">${escapar(l.organismo)}</p>
          <p class="lic-datos">
            ${l.provincia ? `<span>${escapar(l.provincia)}</span>` : ''}
            <span>Expediente ${escapar(l.expediente)}</span>
            <span>Publicada el ${escapar(fecha(l.fecha))}</span>
            <span>${fmtEuros.format(l.partidas)} partidas</span>
          </p>
          <p class="lic-descargas">
            <a class="lic-ver" href="gestor-presupuestos.html?licitacion=${encodeURIComponent(l._carpeta)}">Ver en presupuestos</a>
            <a class="lic-analisis" href="analisis-licitacion.html?licitacion=${encodeURIComponent(l._carpeta)}">Análisis frente a la base</a>
            ${enlaceBC3(l, base)}
            <a href="${base}partidas.csv" download>Hoja CSV</a>
          </p>
        </div>
        <div class="lic-importe">
          <div class="lic-importe-cifra">${imp.cifra}<small>${imp.unidad}</small></div>
          <div class="lic-importe-texto">${fmtEuros.format(l.total)} € de presupuesto</div>
          <div class="regla" role="img" aria-label="Tamaño de la obra en la escala de 10.000 € a 10 millones de €">
            <div class="regla-relleno" data-ancho="${porcentajeRegla(l.total).toFixed(1)}"></div>
          </div>
          <div class="regla-escala" aria-hidden="true"><span>10 mil</span><span>100 mil</span><span>1 M</span><span>10 M</span></div>
        </div>
      </li>`;
    }).join('');

    vacio.hidden = filas.length > 0;

    // La regla se llena tras pintarse, para que se vea crecer
    requestAnimationFrame(() => {
      lista.querySelectorAll('.regla-relleno').forEach(el => { el.style.width = el.dataset.ancho + '%'; });
    });

    const total = filas.reduce((s, l) => s + l.total, 0);
    resumen.innerHTML = filas.length === licitaciones.length
      ? `<strong>${licitaciones.length} licitaciones</strong> con presupuesto descargable, que suman <strong>${fmtEuros.format(total)} €</strong>.`
      : `Mostrando <strong>${filas.length} de ${licitaciones.length}</strong> licitaciones, que suman <strong>${fmtEuros.format(total)} €</strong>.`;
  }

  fetch(INDICE, { cache: 'no-cache' })
    .then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(datos => {
      licitaciones = (Array.isArray(datos) ? datos : []).map(l => ({
        ...l,
        total: Number(l.total) || 0,
        partidas: Number(l.partidas) || 0,
        _carpeta: carpeta(l.url),
        _cerca: l.comunidad ? l.comunidad === NUESTRA : ZONA.test(l.titulo + ' ' + l.organismo),
        _texto: normalizar([l.titulo, l.organismo, l.expediente, l.provincia].join(' '))
      }));
      rellenarProvincias();
      pintar();
    })
    .catch(() => {
      resumen.textContent = 'No se ha podido cargar la lista de licitaciones. Recarga la página dentro de un momento.';
      lista.innerHTML = '';
    });

  buscar.addEventListener('input', pintar);
  orden.addEventListener('change', pintar);
  provincia.addEventListener('change', pintar);
})();
