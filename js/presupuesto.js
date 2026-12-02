/**
 * Módulo de gestión del presupuesto
 * Maneja la colección de partidas, cálculos y exportación
 */

/**
 * Estado del presupuesto actual
 */
let currentPresupuesto = [];

/**
 * Obtiene el presupuesto actual
 * @returns {Array} Array de partidas del presupuesto
 */
export function getPresupuesto() {
  return currentPresupuesto;
}

/**
 * Agrega una partida al presupuesto
 * @param {Object} partida - Partida a agregar
 */
export function agregarPartida(partida) {
  currentPresupuesto.push({
    cod: partida.cod,
    res: partida.res,
    uni: partida.uni,
    precio: partida.precio,
    desc: partida.desc,
    cantidad: partida.cantidad || 1
  });
}

/**
 * Agrega múltiples partidas al presupuesto
 * @param {Array} partidas - Array de partidas a agregar
 */
export function agregarPartidas(partidas) {
  partidas.forEach(p => agregarPartida(p));
}

/**
 * Actualiza la cantidad de una partida
 * @param {number} index - Índice de la partida
 * @param {number} cantidad - Nueva cantidad
 */
export function actualizarCantidad(index, cantidad) {
  if (index >= 0 && index < currentPresupuesto.length) {
    currentPresupuesto[index].cantidad = parseFloat(cantidad) || 0;
  }
}

/**
 * Elimina una partida del presupuesto
 * @param {number} index - Índice de la partida a eliminar
 * @returns {Object} Partida eliminada
 */
export function eliminarPartida(index) {
  if (index >= 0 && index < currentPresupuesto.length) {
    return currentPresupuesto.splice(index, 1)[0];
  }
  return null;
}

/**
 * Calcula los totales del presupuesto
 * @returns {Object} Objeto con subtotal, iva y total
 */
export function calcularTotales() {
  const subtotal = currentPresupuesto.reduce((sum, p) => sum + (p.cantidad * p.precio), 0);
  const iva = subtotal * 0.21;
  const total = subtotal + iva;

  return { subtotal, iva, total };
}

/**
 * Limpia el presupuesto
 */
export function limpiarPresupuesto() {
  currentPresupuesto = [];
}

/**
 * Genera HTML para exportar el presupuesto a imprimir
 * @returns {string} HTML completo del presupuesto
 */
export function generarHTMLExportacion() {
  const { subtotal, iva, total } = calcularTotales();

  return `<!DOCTYPE html>
<html lang="es">
<head>
  <meta charset="UTF-8">
  <title>Presupuesto</title>
  <style>
    @page { margin: 2cm; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: Arial, sans-serif; padding: 20px; line-height: 1.6; color: #333; }
    .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #ff6b00; padding-bottom: 20px; margin-bottom: 30px; }
    .logo { display: flex; align-items: center; gap: 15px; }
    .logo-text h1 { color: #ff6b00; font-size: 24px; margin-bottom: 5px; min-height: 1.2em; }
    .logo-text p { font-size: 12px; color: #666; min-height: 1em; }
    .company-info { text-align: right; font-size: 13px; line-height: 1.8; }
    .company-info strong { color: #ff6b00; }
    .campo { outline: 1px dashed #ccc; outline-offset: 2px; min-width: 120px; display: inline-block; }
    .campo:focus, .logo-text h1:focus, .logo-text p:focus { outline: 1px dashed #ff6b00; }
    .campo:empty::before, .logo-text h1:empty::before, .logo-text p:empty::before { content: attr(data-placeholder); color: #aaa; font-weight: normal; }
    .barra { background: #fff3e6; border: 1px solid #ff6b00; border-radius: 6px; padding: 10px 14px; margin-bottom: 20px; font-size: 13px; display: flex; justify-content: space-between; align-items: center; gap: 12px; }
    .barra button { background: #ff6b00; color: #fff; border: 0; border-radius: 4px; padding: 8px 16px; font-weight: 600; cursor: pointer; }
    @media print { .campo:empty::before, .logo-text h1:empty::before, .logo-text p:empty::before { content: none; } }
    .presupuesto-info { background: #f5f5f5; padding: 15px; border-radius: 8px; margin-bottom: 30px; }
    .presupuesto-info h2 { color: #ff6b00; font-size: 18px; margin-bottom: 10px; }
    table { width: 100%; border-collapse: collapse; margin-bottom: 30px; }
    thead { background: #ff6b00; color: white; }
    th, td { padding: 12px; text-align: left; border-bottom: 1px solid #ddd; }
    th { font-weight: 600; font-size: 13px; }
    td { font-size: 12px; }
    .cod { font-weight: 600; color: #ff6b00; font-size: 11px; }
    .cantidad-col { text-align: center; }
    .precio-col { text-align: right; }
    .total-col { text-align: right; font-weight: 600; }
    .totales { margin-left: auto; width: 350px; border-top: 3px solid #ff6b00; padding-top: 15px; }
    .total-row { display: flex; justify-content: space-between; padding: 8px 0; font-size: 14px; }
    .total-row.final { font-size: 20px; font-weight: bold; color: #ff6b00; border-top: 2px solid #333; margin-top: 10px; padding-top: 15px; }
    .footer { margin-top: 50px; padding-top: 20px; border-top: 1px solid #ddd; text-align: center; font-size: 11px; color: #666; }
    @media print { body { padding: 0; } .no-print { display: none; } }
  </style>
</head>
<body>
  <div class="no-print barra">
    <span>Escribe los datos de tu empresa en los recuadros (son editables) y pulsa Imprimir.</span>
    <button type="button" onclick="window.print()">Imprimir / Guardar PDF</button>
  </div>
  <div class="header">
    <div class="logo">
      <div class="logo-text">
        <h1 contenteditable="true" data-placeholder="Nombre de tu empresa"></h1>
        <p contenteditable="true" data-placeholder="Actividad (opcional)"></p>
      </div>
    </div>
    <div class="company-info">
      <div><strong>NIF:</strong> <span class="campo" contenteditable="true" data-placeholder="NIF"></span></div>
      <div><strong>Dirección:</strong> <span class="campo" contenteditable="true" data-placeholder="Dirección"></span></div>
      <div><strong>Email:</strong> <span class="campo" contenteditable="true" data-placeholder="Email"></span></div>
      <div><strong>Teléfono:</strong> <span class="campo" contenteditable="true" data-placeholder="Teléfono"></span></div>
    </div>
  </div>
  <div class="presupuesto-info">
    <h2>PRESUPUESTO</h2>
    <strong>Fecha:</strong> ${new Date().toLocaleDateString('es-ES', { year: 'numeric', month: 'long', day: 'numeric' })}<br>
    <strong>Nº Partidas:</strong> ${currentPresupuesto.length}
  </div>
  <table>
    <thead>
      <tr>
        <th style="width: 12%">CÓDIGO</th>
        <th style="width: 48%">DESCRIPCIÓN</th>
        <th style="width: 12%" class="cantidad-col">CANTIDAD</th>
        <th style="width: 14%" class="precio-col">PRECIO UNIT.</th>
        <th style="width: 14%" class="total-col">TOTAL</th>
      </tr>
    </thead>
    <tbody>
      ${currentPresupuesto.map(p => `<tr>
        <td><span class="cod">${p.cod}</span></td>
        <td>
          <strong>${p.res}</strong>
          ${p.desc ? `<br><span style="font-size: 0.85em; color: #666;">${p.desc}</span>` : ''}
        </td>
        <td class="cantidad-col">${p.cantidad} ${p.uni}</td>
        <td class="precio-col">${p.precio.toFixed(2)} €</td>
        <td class="total-col">${(p.cantidad * p.precio).toFixed(2)} €</td>
      </tr>`).join('')}
    </tbody>
  </table>
  <div class="totales">
    <div class="total-row">
      <span>Subtotal (sin IVA):</span>
      <span><strong>${subtotal.toFixed(2)} €</strong></span>
    </div>
    <div class="total-row">
      <span>IVA (21%):</span>
      <span><strong>${iva.toFixed(2)} €</strong></span>
    </div>
    <div class="total-row final">
      <span>TOTAL:</span>
      <span>${total.toFixed(2)} €</span>
    </div>
  </div>
  <div class="footer">
    Presupuesto generado el ${new Date().toLocaleString('es-ES')}<br>
    Este presupuesto tiene una validez de 30 días desde la fecha de emisión
  </div>
</body>
</html>`;
}

/**
 * Abre ventana de impresión con el presupuesto
 */
export function exportarPresupuesto() {
  const htmlContent = generarHTMLExportacion();
  const ventanaImpresion = window.open('', '_blank', 'width=800,height=600');

  if (!ventanaImpresion) {
    alert('El navegador ha bloqueado la ventana de impresión. Permite las ventanas emergentes para este sitio e inténtalo de nuevo.');
    return;
  }

  ventanaImpresion.document.write(htmlContent);
  ventanaImpresion.document.close();
  // Sin impresión automática: el usuario rellena los datos de su empresa y pulsa Imprimir
}
