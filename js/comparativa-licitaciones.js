// Tabla partida a partida de pages/comparativa-licitaciones.html.
// Lee data/comparativa-licitaciones.json:
//   licitaciones: [[carpeta, título, organismo, provincia, fecha], ...]
//   partidas:     [[código, unidad, resumen, precio licitación, precio base, oficio, nº licitación], ...]

(function () {
  const POR_PAGINA = 100;
  const euros = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
  const filas = document.getElementById('filas');
  const resumen = document.getElementById('resumen');
  const buscar = document.getElementById('buscar');
  const orden = document.getElementById('orden');
  const masWrap = document.getElementById('mas-wrap');
  let licitaciones = [];
  let partidas = [];
  let visibles = [];
  let mostradas = 0;

  // Ignora mayúsculas y acentos al buscar
  function plano(s) {
    return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  function filtrar() {
    const termino = plano(buscar.value.trim());
    visibles = termino
      ? partidas.filter(p => p.texto.includes(termino))
      : partidas.slice();
    if (orden.value === 'dif-desc') visibles.sort((a, b) => b.ratio - a.ratio);
    else if (orden.value === 'dif-asc') visibles.sort((a, b) => a.ratio - b.ratio);
    else visibles.sort((a, b) => a.cod.localeCompare(b.cod, 'es'));
    filas.innerHTML = '';
    mostradas = 0;
    pintar();
    resumen.innerHTML = `<strong>${visibles.length.toLocaleString('es-ES')}</strong> partidas`;
  }

  function pintar() {
    const trozo = visibles.slice(mostradas, mostradas + POR_PAGINA);
    filas.insertAdjacentHTML('beforeend', trozo.map(p => {
      const dif = (p.ratio - 1) * 100;
      const clase = dif > 0.5 ? 'cmp-sube' : (dif < -0.5 ? 'cmp-baja' : '');
      const lic = licitaciones[p.lic] || [];
      return `<tr>
        <td class="cod">${esc(p.cod)}</td>
        <td>${esc(p.res)}<span class="obra">${esc(lic[1] || '')}${lic[3] ? ' · ' + esc(lic[3]) : ''}</span></td>
        <td>${esc(p.uni)}</td>
        <td class="num">${euros.format(p.base)}</td>
        <td class="num">${euros.format(p.licPrecio)}</td>
        <td class="num ${clase}">${dif > 0 ? '+' : ''}${dif.toFixed(0)} %</td>
      </tr>`;
    }).join(''));
    mostradas += trozo.length;
    masWrap.hidden = mostradas >= visibles.length;
  }

  fetch('../data/comparativa-licitaciones.json?v=2026.1')
    .then(r => {
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    })
    .then(datos => {
      licitaciones = datos.licitaciones;
      partidas = datos.partidas.map(p => ({
        cod: p[0], uni: p[1], res: p[2], licPrecio: p[3], base: p[4], lic: p[6],
        ratio: p[3] / p[4],
        texto: plano(p[0] + ' ' + p[2])
      }));
      filtrar();
    })
    .catch(err => {
      console.error('No se pudo cargar la comparativa', err);
      resumen.textContent = 'No se ha podido cargar la tabla. Recarga la página para intentarlo de nuevo.';
    });

  let espera = null;
  buscar.addEventListener('input', () => {
    clearTimeout(espera);
    espera = setTimeout(filtrar, 200);
  });
  orden.addEventListener('change', filtrar);
  document.getElementById('mas').addEventListener('click', pintar);
})();
