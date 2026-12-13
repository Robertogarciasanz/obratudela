// Análisis de una licitación (pages/analisis-licitacion.html?licitacion=<carpeta>).
// Se calcula en el navegador al abrir la página, así que vale para cualquier
// licitación de licitaciones/, también las que se añadan más adelante:
//   1. lee licitaciones/<carpeta>/datos.json y partidas.csv
//   2. lee la base de precios ligera (data/base-precios-ligero.json:
//      [código, unidad, precio, resumen, oficio])
//   3. empareja cada partida con la base, por este orden:
//      - mismo código (si la unidad es la misma y la descripción se parece)
//      - misma descripción y unidad
//      - descripción parecida y misma unidad (ver «Emparejar por parecido»)
//      y compara precios. Las parejas con un precio más de 3 veces mayor o
//      menor se enseñan pero no cuentan en los totales: casi siempre es que
//      miden distinto (un día frente a un mes, una unidad frente a un conjunto).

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

  // Unidad real de partidas «por tiempo» que vienen como «ud»: «Hora de limpieza de caseta» (ud) es
  // por hora y «Coste mensual de limpieza» (ud) es por mes. Se mira el resumen y, si no dice nada,
  // el principio de la descripción. «Duración de 6 a 9 meses» no cuenta: es el total.
  const PERIODOS = [[/\b(hora|horas)\b/, 'h'], [/\b(mes|meses|mensual|mensuales)\b/, 'mes'],
    [/\b(dia|dias|diario|diaria)\b/, 'dia'], [/\b(semana|semanas|semanal)\b/, 'semana']];
  function periodo(texto) {
    const t = plano(texto);
    if (/\bdurac/.test(t)) return null;
    let mejor = null, pos = Infinity;
    for (const [re, u] of PERIODOS) {
      const m = re.exec(t);
      if (m && m.index < pos) { mejor = u; pos = m.index; }
    }
    return mejor;
  }
  function unidadReal(uni, resumen, desc) {
    const u = unidad(uni);
    if (!['ud', 'u', '', 'h', 'mes', 'dia', 'semana'].includes(u)) return u;
    return periodo(resumen) || (desc ? periodo(String(desc).slice(0, 150)) : null) || u;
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

  // ── Emparejar por parecido ──
  // Las licitaciones usan códigos y redacciones propias, muy abreviadas
  // («Excv znj mmec», «Horm. arm pilares»). Cada palabra se reduce a su
  // «esqueleto» (primera letra + consonantes: excavación → excvcn, excv → excv)
  // y dos palabras casan si una es el principio de la otra. Luego se elige la
  // partida de la base con la misma unidad que más palabras raras comparte
  // (las palabras frecuentes pesan menos), con estas condiciones:
  //   - la primera palabra de la licitación está en la de la base
  //   - la segunda también, y la primera de la base está en la de la
  //     licitación, salvo que se parezcan mucho (0,6 o más)
  //   - si las dos llevan medidas (DN 125, 20x20, 1/2") y no coincide ninguna, cuenta menos
  //   - el parecido es de al menos PARECIDO_MINIMO (0 a 1)
  const PARECIDO_MINIMO = 0.45;
  // Por debajo, hasta este valor, se acepta como «aproximada» (misma unidad y mismo tipo de partida)
  const APROXIMADA_MINIMO = 0.3;
  const VACIAS = new Set(('de del la las el los en con y o a al por para sin incluso incl i p segun s n su sus tipo ' +
    'medio medios medida totalmente terminado terminada formado formada mediante incluido incluida incluye ' +
    'necesarios necesario cualquier hasta desde como').split(' '));
  const SINONIMOS = { ha: 'hormigon', hm: 'hormigon', hl: 'hormigon', pyl: 'placa', rcd: 'residuos', rcds: 'residuos' };
  const tieneCifra = w => /[0-9]/.test(w);
  // Alquiler (alquiler, usos, amortización, duración) frente a compra: vallas, señales, casetas, andamios...
  // no se comparan entre sí
  const RE_ALQUILER = /\b(alquiler|alq|amortizacion|amort|usos|duracion|durac)\b/;
  // Las casetas de obra (oficina, vestuario, aseo, comedor, almacén) casi siempre son de alquiler,
  // aunque no lo diga; su transporte, acometidas o aparatos no
  const RE_CASETA_OBRA = /\bcaseta\b.*\b(obra|oficina|despacho|vestuarios?|aseos?|comedor|almacen|provisional)\b/;
  const RE_NO_ALQUILER = /\b(limpieza|desinfeccion|conservacion|mantenimiento|transporte|acometida|inodoro|plato|ducha|lavabo|compra|adquisicion|desmontaje|montaje|recogida)\b/;
  const esAlquiler = (texto, uni) => {
    const t = plano(texto);
    return RE_ALQUILER.test(t) ||
      (RE_CASETA_OBRA.test(t) && !RE_NO_ALQUILER.test(t));
  };

  function esqueleto(w) {
    if (tieneCifra(w)) return w;
    return w[0] + w.slice(1).replace(/[aeiouh]/g, '');
  }

  function palabras(texto) {
    const t = String(texto || '').toLowerCase().replace(/([a-z])[./]([a-z])/g, '$1 $2');
    const out = [];
    for (let w of plano(t).split(' ')) {
      if (!w || VACIAS.has(w)) continue;
      w = SINONIMOS[w] || w;
      const e = esqueleto(w);
      if (e.length >= 2) out.push(e.slice(0, 6));
      else if (w.length >= 3) out.push(w.slice(0, 6));  // siglas cortas de vocales (PoE, UPS…): se guardan enteras
    }
    return out;
  }

  function crearBuscador(ligera) {
    const docs = [], primera = [], frec = new Map();
    for (const p of ligera) {
      const ps = palabras(p[3]);
      const d = new Set(ps);
      docs.push(d);
      primera.push(ps.find(w => !tieneCifra(w)) || null);
      d.forEach(w => frec.set(w, (frec.get(w) || 0) + 1));
    }
    const N = ligera.length;
    const peso = new Map();
    frec.forEach((c, w) => peso.set(w, Math.log(N / c)));
    const indice = new Map();
    docs.forEach((d, i) => d.forEach(w => { if (!indice.has(w)) indice.set(w, []); indice.get(w).push(i); }));
    const porPrefijo = new Map();
    frec.forEach((c, w) => {
      const k = w.slice(0, 3);
      if (!porPrefijo.has(k)) porPrefijo.set(k, []);
      porPrefijo.get(k).push(w);
    });
    // Palabra más rara de cada partida de la base (sin cifras)
    const rara = docs.map(d => { let r = null, m = 0; d.forEach(w => { if (!tieneCifra(w) && peso.get(w) > m) { r = w; m = peso.get(w); } }); return r; });
    const pesoDoc = docs.map(d => { let s = 0; d.forEach(w => { s += peso.get(w); }); return s; });
    const unidades = ligera.map(p => unidadReal(p[1], p[3]));
    const alquiler = ligera.map(p => esAlquiler(p[3], p[1]));
    const cacheEq = new Map();

    // Palabras de la base que casan con q
    function equivalentes(q) {
      if (cacheEq.has(q)) return cacheEq.get(q);
      let r;
      if (tieneCifra(q) || q.length < 3) r = frec.has(q) ? [q] : [];
      else r = (porPrefijo.get(q.slice(0, 3)) || []).filter(w => w.startsWith(q) || (w.length >= 3 && q.startsWith(w)));
      cacheEq.set(q, r);
      return r;
    }
    const casa = (q, d) => !q || equivalentes(q).some(w => d.has(w));

    return function buscar(resumen, uni) {
      const q = [...new Set(palabras(resumen))];
      const alq = esAlquiler(resumen, uni);
      if (!q.length) return null;
      const letras = q.filter(w => !tieneCifra(w));
      const medidas = q.filter(tieneCifra);
      const p1 = letras[0], p2 = letras[1];
      const puntos = new Map();
      let pesoQ = 0;
      for (const w of q) {
        const eq = equivalentes(w);
        if (!eq.length) continue;  // palabra que no sale en la base (marcas, modelos): no cuenta
        // Peso de la palabra: el de su forma más frecuente en la base (horm → hormigón)
        const pw = Math.min(...eq.map(e => peso.get(e)));
        pesoQ += pw;
        const vistos = new Set();
        for (const e of eq) {
          for (const i of indice.get(e)) {
            if (vistos.has(i)) continue;
            vistos.add(i);
            puntos.set(i, (puntos.get(i) || 0) + pw);
          }
        }
      }
      // Palabra más rara de la descripción (la que más la distingue: «solera» frente a «muro»)
      let clave = null, pesoClave = 0;
      for (const w of letras.filter(w => w.length >= 3)) {
        const eq = equivalentes(w);
        if (!eq.length) continue;
        const pw = Math.min(...eq.map(e => peso.get(e)));
        if (pw > pesoClave) { clave = w; pesoClave = pw; }
      }
      const candidatos = [...puntos].sort((a, b) => b[1] - a[1]).slice(0, 600);
      let mejor = null, parecido = 0, aprox = null, parecidoAprox = 0;
      for (const [i, s] of candidatos) {
        if (uni && unidades[i] !== uni) continue;
        if (alquiler[i] !== alq) continue;
        const d = docs[i];
        if (!casa(p1, d)) continue;
        let sim = s / Math.sqrt(pesoQ * pesoDoc[i]);
        // Aproximada: misma unidad, la licitación nombra la primera palabra de la base y la base la primera de la licitación
        const mismoTipo = !primera[i] || letras.some(w => equivalentes(w).includes(primera[i]));
        if (mismoTipo && (casa(clave, d) || ((!rara[i] || letras.some(w => equivalentes(w).includes(rara[i]))) && casa(p2, d))) && sim > parecidoAprox) { aprox = ligera[i]; parecidoAprox = sim; }
        // Medidas distintas (DN 125 frente a DN 200): se parecen menos
        if (medidas.length && [...d].some(tieneCifra) && !medidas.some(w => d.has(w))) sim *= 0.75;
        // Si se parecen mucho, se perdona que falte la segunda palabra o que la base empiece distinto
        if (sim < 0.6 && !casa(p2, d)) continue;
        if (sim < 0.6 && !mismoTipo) continue;
        if (sim > parecido) { mejor = ligera[i]; parecido = sim; }
      }
      if (parecido >= PARECIDO_MINIMO) return { p: mejor, como: 'parecida' };
      if (parecidoAprox >= APROXIMADA_MINIMO) return { p: aprox, como: 'aproximada' };
      return null;
    };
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
      const clave = unidadReal(p[1], p[3]) + '|' + plano(p[3]);
      if (!porTexto.has(clave)) porTexto.set(clave, p);
    }

    // Las partidas alzadas (PA, «a mano alzada») son una cantidad global puesta a ojo: no se comparan
    // Seguridad y salud metida entera en una sola línea («SEGURIDAD Y SALUD», «Estudio de Seguridad
    // y Salud (1%)», «P.A. de abono íntegro...»): es un capítulo global, tampoco se compara
    const esSeguridadGlobal = p => {
      const t = plano(p.resumen);
      return /seguridad y salud/.test(t) && t.split(' ').length <= 12 &&
        !/\b(senal|senales|reunion|comite|coordinador|coordinacion|formacion|botiquin|extintor|casco|cartel|valla|hora|horas|mes|meses)\b/.test(t.replace(/\(\d+ meses\)/, ''));
    };
    const esAlzada = p => /^p\.?a\.?$/.test(unidad(p.unidad)) || /\balzada\b/.test(plano(p.resumen)) || esSeguridadGlobal(p);
    const todas = leerCSV(csv).filter(p => num(p.precio) > 0);
    const partidas = todas.filter(p => !esAlzada(p));
    const alzadas = todas.length - partidas.length;
    const seguridad = todas.filter(esSeguridadGlobal);
    if (seguridad.length) {
      const total = seguridad.reduce((t, p) => t + num(p.precio) * (num(p.cantidad) || 1), 0);
      $('aviso-seguridad').textContent = `Ojo: la seguridad y salud viene como una partida única sin desglose (${eurosCorto.format(total)}). No se compara con la base.`;
      $('aviso-seguridad').hidden = false;
    }
    const buscar = crearBuscador(ligera);
    const comparadas = [];
    for (const p of partidas) {
      let como = 'codigo';
      let b = porCodigo.get(p.codigo);
      const alq = esAlquiler(p.resumen, p.unidad);
      const uni = unidadReal(p.unidad, p.resumen, p.descripcion);
      if (b && (unidadReal(b[1], b[3]) !== uni || !parecidas(p.resumen, b[3]) || esAlquiler(b[3], b[1]) !== alq)) b = null;
      if (!b) { b = porTexto.get(uni + '|' + plano(p.resumen)); como = 'igual'; }
      if (!b) { const r = buscar(p.resumen, uni); if (r) { b = r.p; como = r.como; } }
      if (!b || !b[2]) continue;
      const cantidad = num(p.cantidad);
      const precioLic = num(p.precio);
      const veces = precioLic / b[2];
      comparadas.push({
        cod: p.codigo, uni: p.unidad, res: p.resumen, cantidad, precioLic, precioBase: b[2],
        codBase: b[0], resBase: b[3], como, dudosa: veces > 3 || veces < 1 / 3, sinMed: !(cantidad > 0),
        impLic: cantidad * precioLic, impBase: cantidad * b[2]
      });
    }

    if (!comparadas.length) {
      avisar(`Ninguna de las ${partidas.length} partidas de esta licitación coincide con la base de precios: el proyecto usa partidas propias. Puedes verlas en el gestor con «Ver en presupuestos».`);
      return;
    }

    const validas = comparadas.filter(p => !p.dudosa);
    const dudosas = comparadas.length - validas.length;
    // Medición 0: el precio se ve, pero su importe es 0 y no suma
    const sinMedicion = comparadas.filter(p => p.sinMed).length;
    const impLic = validas.reduce((s, p) => s + p.impLic, 0);
    const impBase = validas.reduce((s, p) => s + p.impBase, 0);
    const dif = impBase ? (impLic / impBase - 1) * 100 : 0;
    $('c-comparadas').textContent = `${comparadas.length} de ${partidas.length}`;
    $('c-comparadas-txt').textContent = `partidas comparadas (${Math.round(comparadas.length / partidas.length * 100)} %)` +
      (dudosas ? `; ${dudosas} con el precio más de 3 veces distinto no cuentan en los importes` : '') +
      (alzadas ? `; ${alzadas} partidas alzadas no se comparan` : '') +
      (sinMedicion ? `; ${sinMedicion} con medición 0 se comparan solo por precio (no suman importe)` : '');
    $('c-lic').textContent = eurosCorto.format(impLic);
    $('c-base').textContent = eurosCorto.format(impBase);
    $('c-dif').textContent = `${dif > 0 ? '+' : ''}${dif.toFixed(1).replace('.', ',')} %`;
    $('c-dif-txt').textContent = dif >= 0
      ? 'la licitación es más cara que la base en esas partidas'
      : 'la licitación es más barata que la base en esas partidas';
    $('cifras').hidden = false;

    // Primero las que cuentan, ordenadas por diferencia de importe; al final las dudosas
    comparadas.sort((a, b) => (a.dudosa - b.dudosa) || (a.sinMed - b.sinMed) ||
      Math.abs(b.impLic - b.impBase) - Math.abs(a.impLic - a.impBase));
    const etiqueta = { codigo: 'mismo código', igual: 'misma descripción', parecida: 'parecida', aproximada: 'aproximada, revisar' };
    $('filas').innerHTML = comparadas.map(p => {
      const d = (p.precioLic / p.precioBase - 1) * 100;
      const clase = d > 0.5 ? 'cmp-sube' : (d < -0.5 ? 'cmp-baja' : '');
      const di = p.impLic - p.impBase;
      return `<tr${p.dudosa ? ' class="cmp-dudosa"' : ''}>
        <td class="cod">${esc(p.cod)}</td>
        <td>${esc(p.res)}<span class="obra">Base ${esc(p.codBase)} (${etiqueta[p.como]}): ${esc(p.resBase)}${p.sinMed ? ' · <strong>sin medición: el proyecto la deja a 0, solo se compara el precio</strong>' : ''}${p.dudosa ? ' · <strong>no cuenta: precio más de 3 veces distinto, puede que midan distinto</strong>' : ''}</span></td>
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
