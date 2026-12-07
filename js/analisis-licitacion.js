// Análisis de una licitación (pages/analisis-licitacion.html?licitacion=<carpeta>).
// Se calcula en el navegador al abrir la página, así que vale para cualquier
// licitación de licitaciones/, también las que se añadan más adelante:
//   1. lee licitaciones/<carpeta>/datos.json y partidas.csv
//   2. lee la base de precios ligera (data/base-precios-ligero.json:
//      [código, unidad, precio, resumen, oficio])
//   3. empareja cada partida con la base por código (si la unidad es la misma
//      y la descripción se parece) o por descripción + unidad idénticas, y
//      compara precios.

(function () {
  const euros = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' });
  const eurosCorto = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 });
  const numero = new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 });
  const $ = id => document.getElementById(id);
  const carpeta = new URLSearchParams(location.search).get('licitacion') || '';

  // Minúsculas, sin acentos ni signos: para comparar descripciones
  function plano(s) {
    return String(s || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function unidad(u) {
    const p = plano(String(u || '').replace('²', '2').replace('³', '3')).replace(/ /g, '');
    return { ml: 'm', u: 'ud', un: 'ud', uds: 'ud' }[p] || p;
  }

  function esc(s) {
    return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  }

  // "1.670,5" o "1670,5" -> 1670.5
  function num(s) {
    if (!s) return 0;
    const v = parseFloat(String(s).replace(/\./g, '').replace(',', '.'));
    return isNaN(v) ? 0 : v;
  }

  // CSV separado por ';' con comillas (las descripciones pueden llevar ; y saltos de línea)
  function leerCSV(texto) {
    const filas = [];
    let fila = [], campo = '', comillas = false;
    texto = texto.replace(/^﻿/, '');
    for (let i = 0; i < texto.length; i++) {
      const c = texto[i];
      if (comillas) {
        if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
        else if (c === '"') comillas = false;
        else campo += c;
      } else if (c === '"') comillas = true;
      else if (c === ';') { fila.push(campo); campo = ''; }
      else if (c === '\n' || c === '\r') {
        if (c === '\r' && texto[i + 1] === '\n') i++;
        fila.push(campo); filas.push(fila); fila = []; campo = '';
      } else campo += c;
    }
    if (campo || fila.length) { fila.push(campo); filas.push(fila); }
    const cab = filas.shift() || [];
    return filas.filter(f => f.length > 1).map(f => Object.fromEntries(cab.map((k, i) => [k, f[i] || ''])));
  }

  // ¿Se parecen dos descripciones? Proporción de palabras en común
  function parecidas(a, b) {
    const pa = new Set(plano(a).split(' ').filter(w => w.length > 2));
    const pb = new Set(plano(b).split(' ').filter(w => w.length > 2));
    if (!pa.size || !pb.size) return false;
    let comunes = 0;
    pa.forEach(w => { if (pb.has(w)) comunes++; });
    return comunes / Math.min(pa.size, pb.size) >= 0.5;
  }

  function avisar(texto) {
    $('vacio').textContent = texto;
    $('vacio').hidden = false;
  }

  async function cargar(url, tipo) {
    const r = await fetch(url);
    if (!r.ok) throw new Error(url + ' HTTP ' + r.status);
    return tipo === 'json' ? r.json() : r.text();
  }

  async function analizar() {
    if (!carpeta || carpeta.includes('/') || carpeta.includes('..')) {
      $('titulo').textContent = 'No se ha indicado ninguna licitación.';
      avisar('Elige una obra en la lista de licitaciones y pulsa «Análisis».');
      return;
    }
    const base = '../licitaciones/' + encodeURIComponent(carpeta) + '/';
    const [datos, csv, ligera] = await Promise.all([
      cargar(base + 'datos.json', 'json').catch(() => ({})),
      cargar(base + 'partidas.csv', 'text'),
      cargar('../data/base-precios-ligero.json', 'json')
    ]);

    $('titulo').textContent = datos.titulo || carpeta;
    $('organismo').textContent = [datos.organismo, datos.provincia, datos.expediente && 'Expediente ' + datos.expediente]
      .filter(Boolean).join(' · ');
    $('ver-gestor').href = 'gestor-presupuestos.html?licitacion=' + encodeURIComponent(carpeta);
    $('acciones').hidden = false;

    const porCodigo = new Map();
    const porTexto = new Map();
    for (const p of ligera) {
      porCodigo.set(p[0], p);
      const clave = unidad(p[1]) + '|' + plano(p[3]);
      if (!porTexto.has(clave)) porTexto.set(clave, p);
    }

    const partidas = leerCSV(csv).filter(p => num(p.precio) > 0);
    const comparadas = [];
    for (const p of partidas) {
      let b = porCodigo.get(p.codigo);
      if (b && (unidad(b[1]) !== unidad(p.unidad) || !parecidas(p.resumen, b[3]))) b = null;
      if (!b) b = porTexto.get(unidad(p.unidad) + '|' + plano(p.resumen));
      if (!b || !b[2]) continue;
      const cantidad = num(p.cantidad);
      const precioLic = num(p.precio);
      comparadas.push({
        cod: p.codigo, uni: p.unidad, res: p.resumen, cantidad, precioLic, precioBase: b[2],
        impLic: cantidad * precioLic, impBase: cantidad * b[2]
      });
    }

    if (!comparadas.length) {
      avisar(`Ninguna de las ${partidas.length} partidas de esta licitación coincide con la base de precios: el proyecto usa partidas propias. Puedes verlas en el gestor con «Ver en presupuestos».`);
      return;
    }

    const impLic = comparadas.reduce((s, p) => s + p.impLic, 0);
    const impBase = comparadas.reduce((s, p) => s + p.impBase, 0);
    const dif = impBase ? (impLic / impBase - 1) * 100 : 0;
    $('c-comparadas').textContent = `${comparadas.length} de ${partidas.length}`;
    $('c-comparadas-txt').textContent = `partidas comparadas (${Math.round(comparadas.length / partidas.length * 100)} %)`;
    $('c-lic').textContent = eurosCorto.format(impLic);
    $('c-base').textContent = eurosCorto.format(impBase);
    $('c-dif').textContent = `${dif > 0 ? '+' : ''}${dif.toFixed(1).replace('.', ',')} %`;
    $('c-dif-txt').textContent = dif >= 0
      ? 'la licitación es más cara que la base en esas partidas'
      : 'la licitación es más barata que la base en esas partidas';
    $('cifras').hidden = false;

    comparadas.sort((a, b) => Math.abs(b.impLic - b.impBase) - Math.abs(a.impLic - a.impBase));
    $('filas').innerHTML = comparadas.map(p => {
      const d = (p.precioLic / p.precioBase - 1) * 100;
      const clase = d > 0.5 ? 'cmp-sube' : (d < -0.5 ? 'cmp-baja' : '');
      const di = p.impLic - p.impBase;
      return `<tr>
        <td class="cod">${esc(p.cod)}</td>
        <td>${esc(p.res)}</td>
        <td>${esc(p.uni)}</td>
        <td class="num">${numero.format(p.cantidad)}</td>
        <td class="num">${euros.format(p.precioBase)}</td>
        <td class="num">${euros.format(p.precioLic)}</td>
        <td class="num ${clase}">${d > 0 ? '+' : ''}${d.toFixed(0)} %</td>
        <td class="num ${clase}">${di > 0 ? '+' : ''}${eurosCorto.format(di)}</td>
      </tr>`;
    }).join('');
    $('bloque-tabla').hidden = false;
  }

  analizar().catch(err => {
    console.error('No se pudo hacer el análisis', err);
    $('titulo').textContent = 'No se ha podido cargar esta licitación.';
    avisar('Recarga la página dentro de un momento o vuelve a la lista de licitaciones.');
  });
})();
