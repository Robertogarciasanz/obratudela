/**
 * API de precios para agentes de IA — ObraTudela
 *
 * Cobra en céntimos (USDC) con el protocolo abierto x402, versión 2
 * (https://github.com/coinbase/x402). No usa ninguna librería: x402 es solo
 * HTTP con tres cabeceras, y la comprobación del pago la hace un
 * "facilitador" externo.
 *
 * Se despliega como Cloudflare Worker (ver LEEME.md). Toda la configuración
 * está en wrangler.toml. Mientras PAGOS_ACTIVOS no sea "si" y COBRAR_A esté
 * vacío, los servicios de pago responden "servicio no activo" y no se cobra
 * nada.
 *
 * Rutas:
 *   GET  /                      Información gratuita: servicios, precios, contacto
 *   GET  /api/precio?cod=XXX    Una partida con su precio (de pago)
 *   POST /api/oferta            Rellena una petición de oferta completa (de pago)
 */

// USDC en cada red admitida. "extra" es el dominio EIP-712 del contrato:
// tiene que coincidir exactamente con el del token o el pago no valida.
const REDES = {
  'eip155:84532': {
    nombre: 'Base Sepolia (red de pruebas, dinero ficticio)',
    usdc: '0x036CbD53842c5426634e7929541eC2318f3dCF7e',
    extra: { name: 'USDC', version: '2' }
  },
  'eip155:8453': {
    nombre: 'Base (red real)',
    usdc: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    extra: { name: 'USD Coin', version: '2' }
  }
};

const CONTACTO = {
  empresa: 'Excavaciones y Servicios Arturo S.L.',
  telefono: '+34 607 444 903',
  whatsapp: 'https://wa.me/34607444903',
  email: 'excavacionesart@gmail.com',
  web: 'https://www.obratudela.com'
};

const NOTA_PRECIOS = 'Precios de referencia del banco de precios de la construcción ' +
  'BCEXTREM 2026. Son orientativos: para un presupuesto real de excavación, ' +
  'movimiento de tierras o demolición en la zona de Valladolid, contacte con la empresa.';

const MAX_LINEAS_OFERTA = 100;

const ICONO = 'https://www.obratudela.com/img/icon-192x192.png';

// ---------------------------------------------------------------------------
// Datos: la base de precios ligera se descarga de la web y se guarda en
// memoria mientras el Worker siga vivo (solo lectura).
// ---------------------------------------------------------------------------

let datosPromesa = null;

function cargarDatos(env) {
  if (!datosPromesa) {
    datosPromesa = fetch(env.URL_DATOS, { cf: { cacheTtl: 3600 } })
      .then((res) => {
        if (!res.ok) throw new Error('No se pudo descargar la base de precios: ' + res.status);
        return res.json();
      })
      .then((filas) => {
        const porCodigo = new Map();
        const lista = [];
        for (const [cod, uni, precio, res, grupo] of filas) {
          const partida = { cod, uni, precio, res, grupo, palabras: palabras(res) };
          porCodigo.set(cod.toUpperCase(), partida);
          lista.push(partida);
        }
        return { porCodigo, lista };
      })
      .catch((err) => {
        datosPromesa = null; // reintentar en la siguiente petición
        throw err;
      });
  }
  return datosPromesa;
}

function normalizar(texto) {
  return String(texto || '')
    .toLowerCase()
    .normalize('NFKD') // quita tildes y convierte "m³" en "m3"
    .replace(/[̀-ͯ]/g, '');
}

// Palabras de más de 2 letras, y también medidas cortas como "8" o "m3"
function palabras(texto) {
  return normalizar(texto).split(/[^a-z0-9]+/).filter((p) => p.length > 2 || /\d/.test(p));
}

// Busca la partida cuyo resumen comparte más palabras con el texto pedido.
function buscarPorTexto(lista, texto) {
  const buscadas = [...new Set(palabras(texto))];
  if (buscadas.length === 0) return null;
  let mejor = null;
  let mejorPuntos = 0;
  for (const partida of lista) {
    let aciertos = 0;
    for (const p of buscadas) {
      if (partida.palabras.includes(p)) aciertos++;
    }
    if (aciertos === 0) continue;
    // Premia cubrir lo buscado y, a igualdad, el resumen más corto (más concreto)
    const puntos = aciertos / buscadas.length - partida.palabras.length * 0.001;
    if (puntos > mejorPuntos) {
      mejorPuntos = puntos;
      mejor = partida;
    }
  }
  if (!mejor) return null;
  return { partida: mejor, confianza: Math.round(Math.max(0, mejorPuntos) * 100) / 100 };
}

// Las N partidas que mejor encajan con el texto (para el buscador gratuito)
function buscarVarias(lista, texto, cuantas) {
  const buscadas = [...new Set(palabras(texto))];
  if (buscadas.length === 0) return [];
  const mejores = [];
  for (const partida of lista) {
    let aciertos = 0;
    for (const p of buscadas) {
      if (partida.palabras.includes(p)) aciertos++;
    }
    if (aciertos === 0) continue;
    const puntos = aciertos / buscadas.length - partida.palabras.length * 0.001;
    if (mejores.length < cuantas || puntos > mejores[mejores.length - 1].puntos) {
      mejores.push({ partida, puntos });
      mejores.sort((a, b) => b.puntos - a.puntos);
      if (mejores.length > cuantas) mejores.pop();
    }
  }
  return mejores.map(({ partida, puntos }) => ({
    cod: partida.cod,
    uni: partida.uni,
    res: partida.res,
    grupo: partida.grupo,
    coincidencia: Math.round(Math.max(0, puntos) * 100) / 100
  }));
}

function publica(partida) {
  return { cod: partida.cod, uni: partida.uni, res: partida.res, precio: partida.precio, grupo: partida.grupo };
}

// ---------------------------------------------------------------------------
// x402: pedir el pago, verificarlo y liquidarlo a través del facilitador
// ---------------------------------------------------------------------------

function aBase64(objeto) {
  const bytes = new TextEncoder().encode(JSON.stringify(objeto));
  let binario = '';
  for (const b of bytes) binario += String.fromCharCode(b);
  return btoa(binario);
}

function deBase64(texto) {
  const binario = atob(texto);
  const bytes = Uint8Array.from(binario, (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
}

// "0.01" dólares -> "10000" (USDC tiene 6 decimales)
function aUnidadesUsdc(precio) {
  return String(Math.round(parseFloat(precio) * 1e6));
}

function pagosActivos(env) {
  return env.PAGOS_ACTIVOS === 'si' && /^0x[0-9a-fA-F]{40}$/.test(env.COBRAR_A || '') && REDES[env.RED];
}

// Ficha de cada servicio para los directorios de APIs x402 ("Bazaar" de
// PayAI y Coinbase): qué hace, qué recibe y qué devuelve. Va en la
// respuesta 402, en extensions.bazaar (especificación x402 v2).
const ESQUEMA_JSON = 'https://json-schema.org/draft/2020-12/schema';

const FICHAS = {
  '/api/precio': {
    descripcion: 'Spanish construction unit price lookup (BCEXTREM 2026 + BCCA, 63,447 items). ' +
      'Use when you need the reference price in EUR, unit and description of a Spanish building or ' +
      'civil-works item by its BC3 code, e.g. excavation, demolition, machinery hire. ' +
      'Precio de referencia de una partida de obra por su código BC3.',
    tags: ['construction', 'prices', 'spain', 'bc3', 'civil-works'],
    bazaar: {
      info: {
        input: { type: 'http', method: 'GET', queryParams: { cod: 'M12O013' } },
        output: {
          type: 'json',
          example: { partida: { cod: 'M12O013', uni: 'ud', res: 'Contenedor para escombros 8 m3', precio: 215, grupo: 'MAQUINARIA' } }
        }
      },
      schema: {
        $schema: ESQUEMA_JSON,
        type: 'object',
        properties: {
          input: {
            type: 'object',
            properties: {
              type: { type: 'string', const: 'http' },
              method: { type: 'string', enum: ['GET', 'HEAD', 'DELETE'] },
              queryParams: {
                type: 'object',
                properties: { cod: { type: 'string', description: 'Código BC3 de la partida, p. ej. M12O013' } },
                required: ['cod']
              }
            },
            required: ['type', 'method'],
            additionalProperties: false
          },
          output: { type: 'object', properties: { type: { type: 'string' }, example: { type: 'object' } }, required: ['type'] }
        },
        required: ['input']
      }
    }
  },
  '/api/oferta': {
    descripcion: 'Prices a Spanish construction bill of quantities: up to 100 lines by BC3 code or free-text ' +
      'description (Spanish) with quantity; returns unit price, amount and total in EUR from BCEXTREM 2026 + BCCA. ' +
      'Rellena una petición de oferta de obra con precios de referencia.',
    tags: ['construction', 'quote', 'spain', 'bill-of-quantities', 'prices'],
    bazaar: {
      info: {
        input: {
          type: 'http',
          method: 'POST',
          bodyType: 'json',
          body: { lineas: [{ cod: 'M05RN060', cantidad: 8 }, { texto: 'contenedor escombros 8 m3', cantidad: 2 }] }
        },
        output: {
          type: 'json',
          example: { lineas: [{ cod: 'M05RN060', res: 'Mini retroexcavadora', precio: 31.9, cantidad: 8, importe: 255.2 }], total: 685.2, moneda_precios: 'EUR' }
        }
      },
      schema: {
        $schema: ESQUEMA_JSON,
        type: 'object',
        properties: {
          input: {
            type: 'object',
            properties: {
              type: { type: 'string', const: 'http' },
              method: { type: 'string', enum: ['POST', 'PUT', 'PATCH'] },
              bodyType: { type: 'string', enum: ['json'] },
              body: {
                type: 'object',
                properties: {
                  lineas: {
                    type: 'array',
                    maxItems: 100,
                    items: {
                      type: 'object',
                      properties: {
                        cod: { type: 'string', description: 'Código BC3 (opcional si hay texto)' },
                        texto: { type: 'string', description: 'Descripción en español (si no hay código)' },
                        cantidad: { type: 'number' }
                      }
                    }
                  }
                },
                required: ['lineas']
              }
            },
            required: ['type', 'method', 'bodyType', 'body'],
            additionalProperties: false
          },
          output: { type: 'object', properties: { type: { type: 'string' }, example: { type: 'object' } }, required: ['type'] }
        },
        required: ['input']
      }
    }
  }
};

FICHAS['/api/parcela'] = {
  descripcion: 'Spanish land parcel lookup from the official Cadastre (Catastro): by cadastral reference (14 or 20 chars) or by WGS84 ' +
    'lat/lon. Returns official area in m², perimeter, centre, boundary polygon, municipality, address, class (urban/rustic), ' +
    'properties in it and, for one property, use, built area, year and crops. No owner data. Medición de parcela catastral.',
  tags: ['cadastre', 'land-parcel', 'spain', 'gis', 'real-estate'],
  bazaar: {
    info: {
      input: { type: 'http', method: 'GET', queryParams: { rc: '8451004UM6085S' } },
      output: {
        type: 'json',
        example: { parcela: { referencia_catastral: '8451004UM6085S', superficie_m2: 1137, perimetro_m: 152.3, centro: { lat: 41.58, lon: -4.58 }, municipio: 'TUDELA DE DUERO', inmuebles: 4 } }
      }
    },
    schema: {
      $schema: ESQUEMA_JSON,
      type: 'object',
      properties: {
        input: {
          type: 'object',
          properties: {
            type: { type: 'string', const: 'http' },
            method: { type: 'string', enum: ['GET', 'HEAD', 'DELETE'] },
            queryParams: {
              type: 'object',
              properties: {
                rc: { type: 'string', description: 'Referencia catastral de 14 o 20 caracteres' },
                lat: { type: 'string', description: 'Latitud WGS84 (si no hay referencia)' },
                lon: { type: 'string', description: 'Longitud WGS84 (si no hay referencia)' }
              }
            }
          },
          required: ['type', 'method'],
          additionalProperties: false
        },
        output: { type: 'object', properties: { type: { type: 'string' }, example: { type: 'object' } }, required: ['type'] }
      },
      required: ['input']
    }
  }
};

function requisitosDePago(env, url, precio, ruta) {
  const red = REDES[env.RED];
  const ficha = FICHAS[ruta];
  return {
    x402Version: 2,
    error: 'Hace falta la cabecera PAYMENT-SIGNATURE con el pago',
    resource: {
      url,
      description: ficha.descripcion,
      mimeType: 'application/json',
      serviceName: 'ObraTudela precios',
      tags: ficha.tags,
      iconUrl: ICONO
    },
    accepts: [{
      scheme: 'exact',
      network: env.RED,
      amount: aUnidadesUsdc(precio),
      asset: red.usdc,
      payTo: env.COBRAR_A,
      maxTimeoutSeconds: 60,
      extra: red.extra
    }],
    extensions: { bazaar: ficha.bazaar }
  };
}

// --- Firma para el facilitador de Coinbase (CDP) -------------------------
// Coinbase pide en cada llamada un JWT firmado con la clave secreta de API
// (tipo Ed25519, la que da por defecto). Los secretos CDP_API_KEY_ID y
// CDP_API_KEY_SECRET se guardan en Cloudflare con "npx wrangler secret put".

function aBase64Url(bytes) {
  let binario = '';
  for (const b of bytes) binario += String.fromCharCode(b);
  return btoa(binario).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const jsonABase64Url = (objeto) => aBase64Url(new TextEncoder().encode(JSON.stringify(objeto)));

let clavePromesa = null;

function claveCoinbase(env) {
  if (!clavePromesa) {
    // La clave secreta Ed25519 de Coinbase son 64 bytes en base64: los 32
    // primeros son la semilla privada. WebCrypto la importa en formato PKCS#8.
    const bytes = Uint8Array.from(atob(env.CDP_API_KEY_SECRET.trim()), (c) => c.charCodeAt(0));
    if (bytes.length !== 64) {
      throw new Error('CDP_API_KEY_SECRET no parece una clave Ed25519 de Coinbase (64 bytes en base64)');
    }
    const cabeceraPkcs8 = [0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20];
    const pkcs8 = new Uint8Array([...cabeceraPkcs8, ...bytes.slice(0, 32)]);
    clavePromesa = crypto.subtle.importKey('pkcs8', pkcs8, { name: 'Ed25519' }, false, ['sign'])
      .catch((err) => {
        clavePromesa = null;
        throw err;
      });
  }
  return clavePromesa;
}

async function jwtCoinbase(env, metodo, url) {
  const { host, pathname } = new URL(url);
  const ahora = Math.floor(Date.now() / 1000);
  const nonce = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
  const cabecera = { alg: 'EdDSA', typ: 'JWT', kid: env.CDP_API_KEY_ID, nonce };
  const datos = {
    sub: env.CDP_API_KEY_ID,
    iss: 'cdp',
    aud: ['cdp_service'],
    nbf: ahora,
    exp: ahora + 120,
    uri: metodo + ' ' + host + pathname
  };
  const entrada = jsonABase64Url(cabecera) + '.' + jsonABase64Url(datos);
  const firma = await crypto.subtle.sign({ name: 'Ed25519' }, await claveCoinbase(env), new TextEncoder().encode(entrada));
  return entrada + '.' + aBase64Url(new Uint8Array(firma));
}

async function llamarFacilitador(env, ruta, cuerpo) {
  const url = env.FACILITADOR.replace(/\/$/, '') + ruta;
  const cabeceras = { 'Content-Type': 'application/json' };
  if (env.CDP_API_KEY_ID && env.CDP_API_KEY_SECRET && new URL(url).host === 'api.cdp.coinbase.com') {
    cabeceras.Authorization = 'Bearer ' + await jwtCoinbase(env, 'POST', url);
  } else if (env.FACILITADOR_TOKEN) {
    cabeceras.Authorization = 'Bearer ' + env.FACILITADOR_TOKEN;
  }
  const res = await fetch(url, { method: 'POST', headers: cabeceras, body: JSON.stringify(cuerpo) });
  const texto = await res.text();
  let datos = null;
  try { datos = JSON.parse(texto); } catch { /* respuesta que no es JSON */ }
  if (res.ok && datos) return datos;
  // Algunos facilitadores responden a un pago inválido con un error HTTP
  // (400) en vez de {isValid:false}: se trata como pago rechazado.
  if (res.status >= 400 && res.status < 500 && datos && (datos.isValid === false || datos.success === false || datos.invalidReason || datos.errorReason)) {
    return { isValid: false, success: false, invalidReason: datos.invalidReason || datos.errorReason || 'pago_no_valido', errorReason: datos.errorReason || datos.invalidReason || 'pago_no_valido' };
  }
  if (res.status === 400) {
    return { isValid: false, success: false, invalidReason: 'pago_no_valido', errorReason: 'pago_no_valido' };
  }
  // El detalle va solo al registro de Cloudflare, no al cliente
  console.error('Facilitador', ruta, res.status, texto.slice(0, 500));
  throw new Error('Facilitador ' + ruta + ' respondió ' + res.status);
}

/**
 * Envuelve un servicio de pago. "servir" solo se ejecuta si el pago es
 * válido, y el cobro solo se liquida si "servir" ha funcionado.
 */
async function cobrar(request, env, precio, servir) {
  if (!pagosActivos(env)) {
    return json({
      error: 'servicio_no_activo',
      mensaje: 'Este servicio de pago todavía no está activo. Para precios y presupuestos, contacte con la empresa.',
      contacto: CONTACTO
    }, 503);
  }

  const url = new URL(request.url);
  const requisitos = requisitosDePago(env, url.origin + url.pathname, precio, url.pathname);
  const firma = request.headers.get('PAYMENT-SIGNATURE');

  if (!firma) {
    return json(requisitos, 402, { 'PAYMENT-REQUIRED': aBase64(requisitos) });
  }

  // HEAD no entrega contenido: nunca se cobra (se responde el 402 sin cuerpo)
  if (request.method === 'HEAD') {
    return new Response(null, { status: 402, headers: { ...CORS, 'PAYMENT-REQUIRED': aBase64(requisitos) } });
  }

  let pago;
  try {
    pago = deBase64(firma);
  } catch {
    return json({ error: 'pago_ilegible', mensaje: 'La cabecera PAYMENT-SIGNATURE no es base64 de JSON válido' }, 400);
  }

  const peticion = { x402Version: 2, paymentPayload: pago, paymentRequirements: requisitos.accepts[0] };

  const verificacion = await llamarFacilitador(env, '/verify', peticion);
  if (!verificacion.isValid) {
    console.log(JSON.stringify({ cobro: 'rechazado', ruta: url.pathname, motivo: verificacion.invalidReason || 'pago_no_valido' }));
    const r = { ...requisitos, error: verificacion.invalidReason || 'pago_no_valido' };
    return json(r, 402, { 'PAYMENT-REQUIRED': aBase64(r) });
  }

  const respuesta = await servir();

  const liquidacion = await llamarFacilitador(env, '/settle', peticion);
  if (!liquidacion.success) {
    const r = { ...requisitos, error: liquidacion.errorReason || 'cobro_fallido' };
    return json(r, 402, { 'PAYMENT-REQUIRED': aBase64(r) });
  }

  console.log(JSON.stringify({ cobro: 'hecho', ruta: url.pathname, precio }));
  return json(respuesta, 200, { 'PAYMENT-RESPONSE': aBase64(liquidacion) });
}

// ---------------------------------------------------------------------------
// Servicios
// ---------------------------------------------------------------------------

function info(env) {
  const activo = Boolean(pagosActivos(env));
  return json({
    servicio: 'API de precios de construcción de ObraTudela para agentes de IA',
    estado: activo ? 'activo' : 'en preparación (todavía no cobra ni sirve datos de pago)',
    pago: {
      protocolo: 'x402 v2',
      moneda: 'USDC',
      red: REDES[env.RED] ? env.RED + ' — ' + REDES[env.RED].nombre : env.RED
    },
    mcp: {
      url: 'https://api.obratudela.com/mcp',
      transporte: 'streamable-http',
      descripcion: 'Conector MCP con las mismas herramientas, para Claude, ChatGPT y otros asistentes.'
    },
    servicios: [
      {
        ruta: 'GET /api/parcela?rc=REFERENCIA',
        precio_usd: env.PRECIO_PARCELA,
        descripcion: 'Parcela del Catastro por referencia catastral o por ?lat=&lon=: superficie oficial, perímetro, centro, contorno, municipio, dirección, inmuebles y, si es un inmueble, uso, metros construidos y año. Sin titulares. No cobra si no existe.'
      },
      {
        ruta: 'GET /api/buscar?q=TEXTO',
        precio_usd: '0',
        descripcion: 'Gratis. Busca partidas por texto en español y devuelve sus códigos BC3, unidad y descripción (sin precio).'
      },
      {
        ruta: 'GET /api/precio?cod=CODIGO',
        precio_usd: env.PRECIO_CONSULTA,
        descripcion: 'Una partida de obra con unidad y precio de referencia. Si el código no existe, no se cobra.'
      },
      {
        ruta: 'POST /api/oferta',
        precio_usd: env.PRECIO_OFERTA,
        descripcion: 'Rellena una petición de oferta: hasta ' + MAX_LINEAS_OFERTA + ' líneas con código o descripción y cantidad; devuelve precio, importe y total.',
        ejemplo_cuerpo: { lineas: [{ cod: 'M05RN060', cantidad: 8 }, { texto: 'contenedor escombros 8 m3', cantidad: 2 }] }
      }
    ],
    nota: NOTA_PRECIOS,
    contacto: CONTACTO
  });
}

const redondear = (n, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

// ---------------------------------------------------------------------------
// Parcelas del Catastro (los mismos servicios públicos que usa la
// herramienta de topografía de obratudela.com). Sin titulares: no son públicos.
// ---------------------------------------------------------------------------

const WFS_CATASTRO = 'https://ovc.catastro.meh.es/INSPIRE/wfsCP.aspx';
const DNP_CATASTRO = 'https://ovc.catastro.meh.es/ovcservweb/OVCSWLocalizacionRC/OVCCallejero.asmx/Consulta_DNPRC';
const REF_CATASTRAL = /^[0-9A-Z]{14}([0-9A-Z]{6})?$/;

class CatastroNoResponde extends Error {}

async function textoCatastro(url) {
  let res;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(15000) });
  } catch (err) {
    throw new CatastroNoResponde(String(err));
  }
  if (!res.ok) throw new CatastroNoResponde('HTTP ' + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const inicio = new TextDecoder('ascii').decode(bytes.slice(0, 120));
  return new TextDecoder(/ISO-8859-1/i.test(inicio) ? 'iso-8859-1' : 'utf-8').decode(bytes);
}

function etiqueta(xml, nombre) {
  const m = xml.match(new RegExp('<' + nombre + '(?:\\s[^>]*)?>([^<]*)</' + nombre + '>'));
  return m ? m[1].trim() : '';
}

function bloques(xml, nombre) {
  return [...xml.matchAll(new RegExp('<' + nombre + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + nombre + '>', 'g'))].map((m) => m[1]);
}

// Lee las parcelas de una respuesta WFS (EPSG:4326: pares latitud longitud)
function parcelasWfs(xml) {
  return bloques(xml, 'cp:CadastralParcel').map((b) => {
    const lista = etiqueta(b, 'gml:posList').split(/\s+/).map(Number);
    const puntos = [];
    for (let i = 0; i + 1 < lista.length; i += 2) puntos.push([lista[i], lista[i + 1]]);
    if (puntos.length > 1 && puntos[0][0] === puntos[puntos.length - 1][0] && puntos[0][1] === puntos[puntos.length - 1][1]) puntos.pop();
    return { ref: etiqueta(b, 'cp:nationalCadastralReference'), area: Number(etiqueta(b, 'cp:areaValue')) || null, puntos };
  }).filter((p) => p.ref && p.puntos.length >= 3);
}

function dentroDePoligono(lat, lon, puntos) {
  let dentro = false;
  for (let i = 0, j = puntos.length - 1; i < puntos.length; j = i++) {
    const [yi, xi] = puntos[i];
    const [yj, xj] = puntos[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) dentro = !dentro;
  }
  return dentro;
}

// Perímetro (m) y centro de la parcela, en un plano local (precisión de sobra a escala de parcela)
function medidasParcela(puntos) {
  const lat0 = puntos[0][0] * Math.PI / 180;
  const M = 6371008.8 * Math.PI / 180;
  const xy = puntos.map(([la, lo]) => [lo * M * Math.cos(lat0), la * M]);
  let perimetro = 0;
  let a = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < xy.length; i++) {
    const [x1, y1] = xy[i];
    const [x2, y2] = xy[(i + 1) % xy.length];
    perimetro += Math.hypot(x2 - x1, y2 - y1);
    const f = x1 * y2 - x2 * y1;
    a += f;
    cx += (x1 + x2) * f;
    cy += (y1 + y2) * f;
  }
  const centro = a ? [cy / (3 * a) / M, cx / (3 * a) / (M * Math.cos(lat0))] : puntos[0];
  return {
    perimetro_m: redondear(perimetro, 1),
    superficie_calculada_m2: redondear(Math.abs(a) / 2, 0),
    centro: { lat: redondear(centro[0], 6), lon: redondear(centro[1], 6) }
  };
}

async function parcelaPorReferencia(rc14) {
  const xml = await textoCatastro(WFS_CATASTRO + '?service=wfs&version=2.0.0&request=GetFeature&STOREDQUERY_ID=GetParcel&refcat=' +
    rc14 + '&srsname=EPSG::4326');
  return parcelasWfs(xml)[0] || null;
}

async function parcelaEnPunto(lat, lon) {
  const d = 0.0003;
  const xml = await textoCatastro(WFS_CATASTRO + '?service=wfs&version=2.0.0&request=GetFeature&typenames=CP.CadastralParcel&srsname=EPSG::4326' +
    '&bbox=' + (lat - d) + ',' + (lon - d) + ',' + (lat + d) + ',' + (lon + d) + ',urn:ogc:def:crs:EPSG::4326');
  return parcelasWfs(xml).find((p) => dentroDePoligono(lat, lon, p.puntos)) || null;
}

function direccionCatastro(b) {
  const tv = etiqueta(b, 'tv');
  const nv = etiqueta(b, 'nv');
  const pnp = etiqueta(b, 'pnp');
  const calle = [tv, nv].filter(Boolean).join(' ') + (pnp && pnp !== '0' ? ' ' + pnp : '');
  const paraje = etiqueta(b, 'npa');
  const pol = etiqueta(b, 'cpo');
  const par = etiqueta(b, 'cpa');
  if (calle.trim()) return calle.trim();
  if (pol || par) return 'Polígono ' + pol + ', parcela ' + par + (paraje ? ' (' + paraje + ')' : '');
  return null;
}

async function fichaCatastro(rc) {
  const xml = await textoCatastro(DNP_CATASTRO + '?Provincia=&Municipio=&RC=' + rc);
  if (/<lerr>/.test(xml)) return null;
  const ficha = { provincia: etiqueta(xml, 'np') || null, municipio: etiqueta(xml, 'nm') || null };
  const bico = bloques(xml, 'bico')[0];
  if (bico) {
    const clase = etiqueta(bico, 'cn');
    const larga = etiqueta(bico, 'pc1') + etiqueta(bico, 'pc2') + etiqueta(bico, 'car') + etiqueta(bico, 'cc1') + etiqueta(bico, 'cc2');
    Object.assign(ficha, {
      clase: clase === 'UR' ? 'Urbano' : clase === 'RU' ? 'Rústico' : clase || null,
      direccion: etiqueta(bico, 'ldt') || direccionCatastro(bico),
      inmuebles: 1,
      inmueble: {
        referencia: larga.length === 20 ? larga : null,
        uso: etiqueta(bico, 'luso') || null,
        superficie_construida_m2: Number(etiqueta(bico, 'sfc')) || null,
        anio_construccion: Number(etiqueta(bico, 'ant')) || null,
        construcciones: bloques(bico, 'cons').map((c) => ({ uso: etiqueta(c, 'lcd') || null, superficie_m2: Number(etiqueta(c, 'stl')) || null })),
        cultivos: bloques(bico, 'spr').map((s) => ({ cultivo: etiqueta(s, 'dcc') || null, superficie_m2: Number(etiqueta(s, 'ssp')) || null }))
      }
    });
    return ficha;
  }
  const lista = bloques(xml, 'rcdnp');
  ficha.direccion = lista[0] ? direccionCatastro(lista[0]) : null;
  ficha.inmuebles = lista.length;
  ficha.lista_inmuebles = lista.slice(0, 100).map((b) => {
    const ref = etiqueta(b, 'pc1') + etiqueta(b, 'pc2') + etiqueta(b, 'car') + etiqueta(b, 'cc1') + etiqueta(b, 'cc2');
    const planta = etiqueta(b, 'pt');
    const puerta = etiqueta(b, 'pu');
    const escalera = etiqueta(b, 'es');
    return {
      referencia: ref,
      ubicacion: [escalera && 'escalera ' + escalera, planta && 'planta ' + planta, puerta && 'puerta ' + puerta].filter(Boolean).join(', ') || null
    };
  });
  return ficha;
}

async function parcela(request, env) {
  const url = new URL(request.url);
  const rc = (url.searchParams.get('rc') || '').replace(/[\s-]/g, '').toUpperCase();
  const lat = Number(url.searchParams.get('lat'));
  const lon = Number(url.searchParams.get('lon'));
  const hayPunto = url.searchParams.has('lat') && url.searchParams.has('lon');
  if (!rc && !hayPunto) {
    // Sin datos y sin pago: 402 con la ficha (directorios y agentes)
    if (!request.headers.get('PAYMENT-SIGNATURE')) return cobrar(request, env, env.PRECIO_PARCELA, null);
    return json({ error: 'faltan_datos', mensaje: 'Indique ?rc=REFERENCIA_CATASTRAL o ?lat=..&lon=..' }, 400);
  }
  if (rc && !REF_CATASTRAL.test(rc)) {
    return json({ error: 'referencia_no_valida', mensaje: 'La referencia catastral tiene 14 o 20 caracteres (letras y números), p. ej. 8451004UM6085S' }, 400);
  }
  if (!rc && (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 27 || lat > 44.5 || lon < -19 || lon > 5)) {
    return json({ error: 'coordenadas_no_validas', mensaje: 'Coordenadas WGS84 en España: lat entre 27 y 44,5; lon entre -19 y 5' }, 400);
  }

  // Se busca la parcela ANTES de cobrar: si no existe o el Catastro falla, no se cobra
  let geo;
  try {
    geo = rc ? await parcelaPorReferencia(rc.slice(0, 14)) : await parcelaEnPunto(lat, lon);
  } catch (err) {
    if (err instanceof CatastroNoResponde) {
      return json({ error: 'catastro_no_responde', mensaje: 'El Catastro no responde ahora; inténtelo más tarde. No se ha cobrado nada.' }, 503);
    }
    throw err;
  }
  if (!geo) {
    return json({
      error: 'parcela_no_encontrada',
      mensaje: rc ? 'No existe la parcela ' + rc + ' en el Catastro.' : 'No hay parcela catastral en ese punto.',
      nota: 'El Catastro estatal no incluye Navarra ni el País Vasco. No se ha cobrado nada.'
    }, 404);
  }

  return cobrar(request, env, env.PRECIO_PARCELA, async () => {
    let ficha = null;
    try {
      ficha = await fichaCatastro(rc.length === 20 ? rc : geo.ref);
    } catch (err) {
      ficha = null; // la geometría ya vale; la ficha es un extra
    }
    const medidas = medidasParcela(geo.puntos);
    const contorno = geo.puntos.length > 500 ? geo.puntos.filter((_, i) => i % Math.ceil(geo.puntos.length / 500) === 0) : geo.puntos;
    return {
      parcela: {
        referencia_catastral: geo.ref,
        superficie_m2: geo.area,
        superficie_calculada_m2: medidas.superficie_calculada_m2,
        perimetro_m: medidas.perimetro_m,
        centro: medidas.centro,
        vertices: geo.puntos.length,
        contorno_lat_lon: contorno.map(([la, lo]) => [redondear(la, 7), redondear(lo, 7)]),
        ...(ficha || {}),
        sede_catastro: 'https://www1.sedecatastro.gob.es/CYCBienInmueble/OVCListaBienes.aspx?rc1=' + geo.ref.slice(0, 7) + '&rc2=' + geo.ref.slice(7, 14),
        fuente: 'Dirección General del Catastro (servicios públicos INSPIRE y Consulta_DNPRC). No incluye titulares.'
      },
      nota: 'Superficie oficial del Catastro; el perímetro y el centro se calculan del contorno. Para una medición topográfica real o una obra en la zona de Valladolid, contacte con la empresa.',
      contacto: CONTACTO
    };
  });
}

// Buscador GRATUITO: encuentra códigos BC3 por texto, sin precios. Los
// agentes no suelen conocer los códigos; con esto los encuentran y luego
// piden el precio (/api/precio) o la oferta completa (/api/oferta).
const MAX_RESULTADOS = 20;

async function buscar(request, env) {
  const url = new URL(request.url);
  const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
  const limite = Math.min(MAX_RESULTADOS, Math.max(1, parseInt(url.searchParams.get('limite'), 10) || 10));
  if (!q) {
    return json({ error: 'falta_texto', mensaje: 'Indique ?q=texto, p. ej. ?q=contenedor escombros 8 m3', ejemplo: url.origin + '/api/buscar?q=zanja' }, 400);
  }
  const { lista } = await cargarDatos(env);
  return json({
    consulta: q,
    resultados: buscarVarias(lista, q, limite),
    siguiente_paso: 'Precio de una partida: GET ' + url.origin + '/api/precio?cod=CODIGO (' + env.PRECIO_CONSULTA +
      ' USD). Varias líneas con cantidades: POST ' + url.origin + '/api/oferta (' + env.PRECIO_OFERTA + ' USD). Pago x402.',
    contacto: CONTACTO
  });
}

// llms.txt de la propia API, para agentes que llegan directamente aquí
function llmsTxt(request, env) {
  const o = new URL(request.url).origin;
  const red = REDES[env.RED] ? REDES[env.RED].nombre : env.RED;
  const texto = [
    '# ObraTudela precios — API para agentes de IA',
    '',
    '> Precios de referencia de construcción en España (BCEXTREM 2026 + BCCA, 63.447 partidas con código BC3), de Excavaciones y Servicios Arturo S.L. (Tudela de Duero, Valladolid). Búsqueda gratuita; precios de pago por uso con x402 v2, en USDC (' + red + '), sin registro ni claves.',
    '',
    '## Cómo usarla',
    '',
    '1. Buscar códigos (gratis): `GET ' + o + '/api/buscar?q=contenedor escombros 8 m3` → lista de partidas con código, unidad y descripción.',
    '2. Precio de una partida (' + env.PRECIO_CONSULTA + ' USD): `GET ' + o + '/api/precio?cod=M12O013`.',
    '3. Oferta completa (' + env.PRECIO_OFERTA + ' USD): `POST ' + o + '/api/oferta` con `{"lineas":[{"cod":"M05RN060","cantidad":8},{"texto":"contenedor escombros 8 m3","cantidad":2}]}` (hasta ' + MAX_LINEAS_OFERTA + ' líneas, por código o descripción). Devuelve precio, importe y total en EUR.',
    '',
    '## Parcelas del Catastro (España)',
    '',
    '- Parcela (' + env.PRECIO_PARCELA + ' USD): `GET ' + o + '/api/parcela?rc=8451004UM6085S` o `GET ' + o + '/api/parcela?lat=41.5845&lon=-4.58` → superficie oficial en m², perímetro, centro, contorno, municipio, dirección, clase (urbano o rústico), inmuebles y, si es un inmueble, uso, metros construidos y año. Sin titulares. No se cobra si la parcela no existe o el Catastro no responde. No incluye Navarra ni el País Vasco.',
    '',
    'Los servicios de pago responden 402 con la cabecera PAYMENT-REQUIRED (x402 v2); se repite la petición con la cabecera PAYMENT-SIGNATURE. Si no existe el código o no se encuentra ninguna partida, no se cobra.',
    '',
    '## Conector MCP (para Claude, ChatGPT y otros asistentes)',
    '',
    '- Servidor MCP remoto (HTTP "streamable", sin registro): `' + o + '/mcp`',
    '- Herramientas: buscar_partidas (gratis); precio_partida, oferta_obra y parcela_catastro (de pago). Sin pago, las de pago devuelven el precio y los requisitos x402; con el pago firmado en el argumento `pago_x402` (o en `_meta["x402/payment"]`) devuelven los datos.',
    '',
    '## Documentos',
    '',
    '- [OpenAPI](' + o + '/openapi.json)',
    '- [Descubrimiento x402](' + o + '/.well-known/x402)',
    '- [Información y precios (JSON)](' + o + '/)',
    '- [Web de la empresa](https://www.obratudela.com) y su [llms.txt](https://www.obratudela.com/llms.txt)',
    '',
    '## Contacto',
    '',
    'Para un presupuesto real de excavación, movimiento de tierras o demolición en la zona de Valladolid: ' + CONTACTO.telefono + ', WhatsApp ' + CONTACTO.whatsapp + ', ' + CONTACTO.email + '.',
    ''
  ].join('\n');
  return new Response(texto, { headers: { 'Content-Type': 'text/plain; charset=utf-8', ...CORS } });
}

// Documento de descubrimiento OpenAPI (lo leen x402scan y otros directorios)
function openapi(request, env) {
  const origen = new URL(request.url).origin;
  const pago = (precio) => ({
    price: { mode: 'fixed', currency: 'USD', amount: parseFloat(precio).toFixed(6) },
    protocols: [{ x402: {} }]
  });
  const respuestas = (esquema, ejemplo) => ({
    200: { description: 'Successful response', content: { 'application/json': { schema: esquema, example: ejemplo } } },
    402: { description: 'Payment Required' }
  });
  const partida = {
    type: 'object',
    properties: {
      cod: { type: 'string' }, uni: { type: 'string' }, res: { type: 'string' },
      precio: { type: 'number', description: 'EUR' }, grupo: { type: 'string' }
    },
    required: ['cod', 'uni', 'res', 'precio']
  };
  return {
    openapi: '3.1.0',
    info: {
      title: 'ObraTudela precios',
      version: '1.0.0',
      description: 'Precios de referencia de construcción en España (BCEXTREM 2026 + BCCA, 63.447 partidas) para agentes de IA, con pago por uso x402. ' +
        'Spanish construction reference prices for AI agents, pay-per-use with x402 (USDC on Base).',
      'x-guidance': 'The same tools are also available as a remote MCP server (streamable HTTP) at ' + origen + '/mcp. ' +
        'If you do not know the BC3 code, first use the FREE GET /api/buscar?q=TEXT (Spanish text, e.g. "contenedor escombros 8 m3") to find it. ' +
        'Use GET /api/precio?cod=CODE for the reference price (EUR) of one Spanish construction item by its BC3 code (e.g. M12O013). ' +
        'Use POST /api/oferta with a JSON body {"lineas":[{"cod":"M05RN060","cantidad":8},{"texto":"contenedor escombros 8 m3","cantidad":2}]} ' +
        'to price up to 100 lines by code or Spanish description; returns unit price, amount and total. Nothing is charged if no item is found. ' +
        'LAND PARCELS (Spain): GET /api/parcela?rc=CADASTRAL_REFERENCE or ?lat=..&lon=.. returns official area, perimeter, boundary and cadastral data.',
      contact: { name: CONTACTO.empresa, email: CONTACTO.email, url: CONTACTO.web }
    },
    servers: [{ url: origen }],
    paths: {
      '/api/buscar': {
        get: {
          operationId: 'buscarPartidas',
          summary: 'Buscar partidas (gratis) - Find Spanish construction items and their BC3 codes by text',
          description: 'Free search, no payment. Returns BC3 codes, units and descriptions (no prices) to use with /api/precio or /api/oferta. Búsqueda gratuita de partidas por texto en español.',
          tags: ['Construction prices'],
          security: [],
          parameters: [
            { name: 'q', in: 'query', required: true, description: 'Texto a buscar en español, p. ej. "contenedor escombros 8 m3"', schema: { type: 'string', example: 'zanja' } },
            { name: 'limite', in: 'query', required: false, description: 'Número de resultados (1-' + MAX_RESULTADOS + ', por defecto 10)', schema: { type: 'integer', minimum: 1, maximum: MAX_RESULTADOS } }
          ],
          responses: {
            200: {
              description: 'Successful response',
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      consulta: { type: 'string' },
                      resultados: {
                        type: 'array',
                        items: { type: 'object', properties: { cod: { type: 'string' }, uni: { type: 'string' }, res: { type: 'string' }, grupo: { type: 'string' }, coincidencia: { type: 'number' } }, required: ['cod', 'res'] }
                      }
                    },
                    required: ['resultados']
                  }
                }
              }
            },
            400: { description: 'Missing q parameter' }
          }
        }
      },
      '/api/parcela': {
        get: {
          operationId: 'parcelaCatastro',
          summary: 'Parcela catastral - Spanish cadastral parcel: area, perimeter, boundary and data, by reference or coordinates',
          description: FICHAS['/api/parcela'].descripcion + ' Nothing is charged if the parcel does not exist or the Cadastre does not respond.',
          tags: ['Cadastre'],
          parameters: [
            { name: 'rc', in: 'query', required: false, description: 'Referencia catastral (14 o 20 caracteres), p. ej. 8451004UM6085S', schema: { type: 'string', example: '8451004UM6085S' } },
            { name: 'lat', in: 'query', required: false, description: 'Latitud WGS84, si no se da rc', schema: { type: 'number', example: 41.5845 } },
            { name: 'lon', in: 'query', required: false, description: 'Longitud WGS84, si no se da rc', schema: { type: 'number', example: -4.58 } }
          ],
          responses: respuestas({ type: 'object', properties: { parcela: { type: 'object' } }, required: ['parcela'] }, FICHAS['/api/parcela'].bazaar.info.output.example),
          'x-payment-info': pago(env.PRECIO_PARCELA)
        }
      },
      '/api/precio': {
        get: {
          operationId: 'precioPartida',
          summary: 'Precio de partida - Spanish construction item reference price by BC3 code',
          description: FICHAS['/api/precio'].descripcion,
          tags: ['Construction prices'],
          parameters: [{
            name: 'cod', in: 'query', required: true,
            description: 'Código BC3 de la partida, p. ej. M12O013',
            schema: { type: 'string', example: 'M12O013' }
          }],
          responses: respuestas({
            type: 'object',
            properties: { partida: partida, nota: { type: 'string' }, contacto: { type: 'object' } },
            required: ['partida']
          }, FICHAS['/api/precio'].bazaar.info.output.example),
          'x-payment-info': pago(env.PRECIO_CONSULTA)
        }
      },
      '/api/oferta': {
        post: {
          operationId: 'rellenarOferta',
          summary: 'Rellenar oferta - Price a Spanish construction bill of quantities',
          description: FICHAS['/api/oferta'].descripcion,
          tags: ['Construction prices'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: FICHAS['/api/oferta'].bazaar.schema.properties.input.properties.body,
                example: FICHAS['/api/oferta'].bazaar.info.input.body
              }
            }
          },
          responses: respuestas({
            type: 'object',
            properties: {
              lineas: { type: 'array', items: { type: 'object' } },
              total: { type: 'number', description: 'EUR' },
              moneda_precios: { type: 'string' }
            },
            required: ['lineas', 'total']
          }, FICHAS['/api/oferta'].bazaar.info.output.example),
          'x-payment-info': pago(env.PRECIO_OFERTA)
        }
      }
    }
  };
}

async function precio(request, env) {
  const cod = (new URL(request.url).searchParams.get('cod') || '').trim().toUpperCase();
  if (!cod) {
    // Sin código y sin pago: se responde el 402 con la ficha, para que los
    // directorios y agentes vean el precio y cómo usarlo. Con pago y sin
    // código: error, para no cobrar por nada.
    if (!request.headers.get('PAYMENT-SIGNATURE')) return cobrar(request, env, env.PRECIO_CONSULTA, null);
    return json({ error: 'falta_codigo', mensaje: 'Indique ?cod=CODIGO' }, 400);
  }

  // Comprobar antes de cobrar: si no existe, no se cobra
  const { porCodigo } = await cargarDatos(env);
  const partida = porCodigo.get(cod);
  if (!partida) return json({ error: 'no_encontrada', mensaje: 'No existe la partida ' + cod }, 404);

  return cobrar(request, env, env.PRECIO_CONSULTA, async () => ({
    partida: publica(partida),
    nota: NOTA_PRECIOS,
    contacto: CONTACTO
  }));
}

async function oferta(request, env) {
  // Sin pago: 402 con la ficha antes de mirar el cuerpo (así lo prueban los
  // directorios). Con pago: se valida y calcula antes de cobrar.
  if (!request.headers.get('PAYMENT-SIGNATURE')) return cobrar(request, env, env.PRECIO_OFERTA, null);
  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return json({ error: 'cuerpo_no_valido', mensaje: 'Envíe JSON: {"lineas":[{"cod":"...","cantidad":1}]}' }, 400);
  }
  const lineas = Array.isArray(cuerpo && cuerpo.lineas) ? cuerpo.lineas : null;
  if (!lineas || lineas.length === 0) {
    return json({ error: 'sin_lineas', mensaje: 'El campo "lineas" debe ser una lista no vacía' }, 400);
  }
  if (lineas.length > MAX_LINEAS_OFERTA) {
    return json({ error: 'demasiadas_lineas', mensaje: 'Máximo ' + MAX_LINEAS_OFERTA + ' líneas por oferta' }, 400);
  }

  // Se calcula antes de cobrar (pero solo se entrega tras el pago):
  // si no se encuentra ninguna partida, no se cobra.
  const datos = await cargarDatos(env);
  const calculada = calcularOferta(datos, lineas);
  if (!calculada.lineas.some((l) => l.coincidencia !== 'no_encontrada')) {
    return json({ error: 'nada_encontrado', mensaje: 'No se ha encontrado ninguna de las partidas pedidas; no se cobra.' }, 404);
  }

  return cobrar(request, env, env.PRECIO_OFERTA, async () => calculada);
}

function calcularOferta(datos, lineas) {
  let total = 0;
  const resultado = lineas.map((linea) => {
    const cantidad = Number(linea && linea.cantidad) || 1;
    const cod = String((linea && linea.cod) || '').trim().toUpperCase();
    let partida = cod ? datos.porCodigo.get(cod) : null;
    let coincidencia = partida ? 'codigo' : null;
    let confianza = partida ? 1 : 0;

    if (!partida && linea && linea.texto) {
      const encontrada = buscarPorTexto(datos.lista, linea.texto);
      if (encontrada) {
        partida = encontrada.partida;
        coincidencia = 'texto';
        confianza = encontrada.confianza;
      }
    }

    if (!partida) return { entrada: linea, coincidencia: 'no_encontrada' };

    const importe = Math.round(partida.precio * cantidad * 100) / 100;
    total += importe;
    return { entrada: linea, ...publica(partida), cantidad, importe, coincidencia, confianza };
  });

  return {
    lineas: resultado,
    total: Math.round(total * 100) / 100,
    moneda_precios: 'EUR',
    nota: NOTA_PRECIOS,
    contacto: CONTACTO
  };
}

// ---------------------------------------------------------------------------
// Conector MCP (Model Context Protocol), en POST /mcp, transporte HTTP
// "streamable" sin sesiones y con respuestas JSON. Para asistentes como
// Claude o ChatGPT. Cada herramienta llama por dentro a la misma ruta de la
// API de arriba, así que valida y cobra igual:
// - las gratuitas devuelven los datos;
// - las de pago, sin pago, dicen cuánto cuestan y cómo pagar con x402
//   (no regalan el dato); con el pago firmado (argumento "pago_x402" o
//   _meta["x402/payment"]) devuelven los datos y el justificante.
// ---------------------------------------------------------------------------

const VERSIONES_MCP = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const ARG_PAGO = {
  type: 'string',
  description: 'Opcional. Pago x402 v2 firmado: el valor que iría en la cabecera PAYMENT-SIGNATURE (base64). ' +
    'Sin él, la herramienta responde cuánto cuesta y los requisitos de pago.'
};

const SOLO_LECTURA = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };

function herramientasMcp(env) {
  const pago = (precio) => ' De pago: ' + precio + ' USD por llamada (x402, USDC en Base). No se cobra si no existe.';
  return [
    {
      name: 'buscar_partidas',
      title: 'Buscar partidas de obra (gratis)',
      description: 'Busca partidas de construcción y obra civil en España (banco de precios BCEXTREM 2026 + BCCA, 63.447 partidas) ' +
        'por texto en español, p. ej. "excavación zanja", "contenedor escombros 8 m3", "retroexcavadora". Devuelve código BC3, unidad ' +
        'y descripción, sin precio. Gratis. Úsala primero para encontrar el código y luego precio_partida u oferta_obra.',
      inputSchema: {
        type: 'object',
        properties: {
          texto: { type: 'string', description: 'Qué se busca, en español' },
          limite: { type: 'integer', minimum: 1, maximum: MAX_RESULTADOS, description: 'Máximo de resultados (10 por defecto)' }
        },
        required: ['texto']
      },
      annotations: SOLO_LECTURA
    },
    {
      name: 'precio_partida',
      title: 'Precio de una partida de obra',
      description: 'Precio de referencia en EUR, unidad y descripción de una partida de obra por su código BC3 (búscalo antes con ' +
        'buscar_partidas). Para presupuestos de excavación, movimiento de tierras, demolición, alquiler de maquinaria, etc.' +
        pago(env.PRECIO_CONSULTA),
      inputSchema: {
        type: 'object',
        properties: { codigo: { type: 'string', description: 'Código BC3 de la partida, p. ej. M12O013' }, pago_x402: ARG_PAGO },
        required: ['codigo']
      },
      annotations: SOLO_LECTURA
    },
    {
      name: 'oferta_obra',
      title: 'Presupuesto de varias partidas',
      description: 'Rellena una petición de oferta o presupuesto: hasta ' + MAX_LINEAS_OFERTA + ' líneas, cada una por código BC3 o ' +
        'por descripción, con cantidad. Devuelve precio, importe por línea y total en EUR.' + pago(env.PRECIO_OFERTA),
      inputSchema: {
        type: 'object',
        properties: {
          lineas: {
            type: 'array',
            minItems: 1,
            maxItems: MAX_LINEAS_OFERTA,
            items: {
              type: 'object',
              properties: {
                cod: { type: 'string', description: 'Código BC3 (si se conoce)' },
                texto: { type: 'string', description: 'Descripción, si no hay código' },
                cantidad: { type: 'number', description: 'Cantidad en la unidad de la partida' }
              }
            }
          },
          pago_x402: ARG_PAGO
        },
        required: ['lineas']
      },
      annotations: SOLO_LECTURA
    },
    {
      name: 'parcela_catastro',
      title: 'Parcela del Catastro',
      description: 'Datos de una parcela del Catastro de España por referencia catastral (14 o 20 caracteres) o por coordenadas: ' +
        'superficie oficial en m², perímetro, centro, contorno, municipio, dirección, clase, inmuebles y, si es un inmueble, uso, ' +
        'metros construidos y año. Sin titulares. No incluye Navarra ni el País Vasco.' + pago(env.PRECIO_PARCELA),
      inputSchema: {
        type: 'object',
        properties: {
          referencia: { type: 'string', description: 'Referencia catastral, p. ej. 8451004UM6085S' },
          lat: { type: 'number', description: 'Latitud (si no hay referencia)' },
          lon: { type: 'number', description: 'Longitud (si no hay referencia)' },
          pago_x402: ARG_PAGO
        }
      },
      annotations: { ...SOLO_LECTURA, openWorldHint: true }
    },
  ];
}

// Herramienta → ruta de la API y sus parámetros
const RUTAS_MCP = {
  buscar_partidas: (a) => ({ ruta: '/api/buscar', params: { q: a.texto, limite: a.limite } }),
  precio_partida: (a) => ({ ruta: '/api/precio', params: { cod: a.codigo } }),
  oferta_obra: (a) => ({ ruta: '/api/oferta', cuerpo: { lineas: a.lineas } }),
  parcela_catastro: (a) => ({ ruta: '/api/parcela', params: { rc: a.referencia, lat: a.lat, lon: a.lon } })
};

const textoMcp = (objeto) => [{ type: 'text', text: JSON.stringify(objeto, null, 2) }];

async function llamarHerramienta(request, env, nombre, args, meta) {
  const destino = RUTAS_MCP[nombre];
  if (!destino) return null;
  const { ruta, params, cuerpo } = destino(args || {});
  const url = new URL(ruta, new URL(request.url).origin);
  for (const [k, v] of Object.entries(params || {})) {
    if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
  }

  // El pago puede llegar como argumento (base64) o en _meta["x402/payment"] (objeto)
  let firma = args && typeof args.pago_x402 === 'string' ? args.pago_x402.trim() : '';
  if (!firma && meta && meta['x402/payment']) firma = aBase64(meta['x402/payment']);

  const cabeceras = { 'Content-Type': 'application/json' };
  if (firma) cabeceras['PAYMENT-SIGNATURE'] = firma;
  const interna = new Request(url, {
    method: cuerpo ? 'POST' : 'GET',
    headers: cabeceras,
    body: cuerpo ? JSON.stringify(cuerpo) : undefined
  });
  const r = await api.fetch(interna, env);
  const datos = await r.json().catch(() => ({}));

  if (r.status === 200) {
    const resultado = { content: textoMcp(datos), structuredContent: datos };
    const recibo = r.headers.get('PAYMENT-RESPONSE');
    if (recibo) {
      try { resultado._meta = { 'x402/payment-response': deBase64(recibo) }; } catch { /* sin justificante legible */ }
    }
    return resultado;
  }

  if (r.status === 402) {
    const precioUsd = datos.accepts && datos.accepts[0] ? (Number(datos.accepts[0].amount) / 1e6).toFixed(2) : '?';
    const aviso = {
      pago_requerido: true,
      precio_usd: precioUsd,
      mensaje: 'Este dato es de pago: ' + precioUsd + ' USD (x402 v2, USDC en ' +
        (REDES[env.RED] ? REDES[env.RED].nombre : env.RED) + '). Para obtenerlo, firme el pago con estos requisitos y ' +
        'vuelva a llamar a la herramienta con el argumento pago_x402 (base64), o pida directamente ' + url.href +
        ' con la cabecera PAYMENT-SIGNATURE.',
      ...(datos.error && datos.error !== 'Hace falta la cabecera PAYMENT-SIGNATURE con el pago' ? { error_pago: datos.error } : {}),
      x402: { x402Version: datos.x402Version, accepts: datos.accepts, resource: datos.resource },
      contacto: CONTACTO
    };
    return { content: textoMcp(aviso), structuredContent: aviso, isError: true };
  }

  // 400, 404, 503...: error explicado, sin cobro
  return { content: textoMcp(datos), structuredContent: datos, isError: true };
}

async function atenderMcp(request, env, mensaje) {
  const { id, method, params } = mensaje || {};
  const esNotificacion = id === undefined || id === null;
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  const fallo = (code, message) => ({ jsonrpc: '2.0', id: esNotificacion ? null : id, error: { code, message } });

  if (!mensaje || mensaje.jsonrpc !== '2.0' || typeof method !== 'string') return fallo(-32600, 'Petición JSON-RPC no válida');

  // Registro (Workers Logs): método, herramienta, si trae pago y quién llama
  console.log(JSON.stringify({
    mcp: method,
    herramienta: method === 'tools/call' && params ? params.name : undefined,
    con_pago: !!(params && ((params.arguments && params.arguments.pago_x402) || (params._meta && params._meta['x402/payment']))),
    agente: (request.headers.get('User-Agent') || '').slice(0, 120)
  }));
  if (esNotificacion) return null; // notifications/initialized y demás: nada que responder

  if (method === 'initialize') {
    const pedida = params && params.protocolVersion;
    return ok({
      protocolVersion: VERSIONES_MCP.includes(pedida) ? pedida : VERSIONES_MCP[0],
      capabilities: { tools: { listChanged: false } },
      serverInfo: {
        name: 'obratudela-precios',
        title: 'ObraTudela: precios de obra y Catastro',
        version: '1.0.0',
        websiteUrl: 'https://www.obratudela.com/pages/api-agentes.html',
        icons: [{ src: ICONO, mimeType: 'image/png', sizes: ['192x192'] }]
      },
      instructions: 'Precios de referencia de construcción en España (BC3) y parcelas del Catastro. ' +
        'Para un presupuesto: buscar_partidas (gratis) → precio_partida u oferta_obra (de pago, x402). ' +
        'Las herramientas de pago, sin pago, devuelven el precio y los requisitos x402.'
    });
  }
  if (method === 'ping') return ok({});
  if (method === 'tools/list') return ok({ tools: herramientasMcp(env) });
  if (method === 'tools/call') {
    const resultado = await llamarHerramienta(request, env, params && params.name, params && params.arguments, params && params._meta);
    if (!resultado) return fallo(-32602, 'Herramienta desconocida: ' + (params && params.name));
    return ok(resultado);
  }
  if (method === 'resources/list') return ok({ resources: [] });
  if (method === 'prompts/list') return ok({ prompts: [] });
  return fallo(-32601, 'Método no disponible: ' + method);
}

async function mcp(request, env) {
  let cuerpo;
  try {
    cuerpo = await request.json();
  } catch {
    return json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'JSON no válido' } }, 400);
  }
  if (Array.isArray(cuerpo)) {
    const respuestas = (await Promise.all(cuerpo.map((m) => atenderMcp(request, env, m)))).filter(Boolean);
    return respuestas.length ? json(respuestas) : new Response(null, { status: 202, headers: CORS });
  }
  const respuesta = await atenderMcp(request, env, cuerpo);
  return respuesta ? json(respuesta) : new Response(null, { status: 202, headers: CORS });
}

// ---------------------------------------------------------------------------
// Entrada
// ---------------------------------------------------------------------------

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, PAYMENT-SIGNATURE, Accept, Authorization, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Expose-Headers': 'PAYMENT-REQUIRED, PAYMENT-RESPONSE'
};

function json(cuerpo, estado = 200, cabeceras = {}) {
  return new Response(JSON.stringify(cuerpo, null, 2), {
    status: estado,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...CORS, ...cabeceras }
  });
}

const api = {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
      // Conector MCP: solo POST (sin canal SSE; GET responde 405 como pide el protocolo)
      if (pathname === '/mcp') {
        if (request.method === 'POST') return await mcp(request, env);
        return json({ error: 'solo_post', mensaje: 'Conector MCP: envíe JSON-RPC por POST a esta dirección.' }, 405, { Allow: 'POST, OPTIONS' });
      }
      if (request.method === 'GET' && (pathname === '/' || pathname === '/api' || pathname === '/api/')) return info(env);
      // HEAD como GET: el robot de los directorios prueba primero con HEAD
      if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/api/precio') {
        const r = await precio(request, env);
        return request.method === 'HEAD' ? new Response(null, { status: r.status, headers: r.headers }) : r;
      }
      if (request.method === 'POST' && pathname === '/api/oferta') return await oferta(request, env);
      if (request.method === 'GET' && pathname === '/api/buscar') return await buscar(request, env);
      if ((request.method === 'GET' || request.method === 'HEAD') && pathname === '/api/parcela') {
        const r = await parcela(request, env);
        return request.method === 'HEAD' ? new Response(null, { status: r.status, headers: r.headers }) : r;
      }
      if (request.method === 'GET' && pathname === '/llms.txt') return llmsTxt(request, env);
      if (request.method === 'GET' && pathname === '/openapi.json') return json(openapi(request, env));
      // Icono para directorios: el de la web de ObraTudela
      if ((request.method === 'GET' || request.method === 'HEAD') && (pathname === '/favicon.ico' || pathname === '/favicon.png')) {
        return Response.redirect(ICONO, 302);
      }
      if (request.method === 'GET' && pathname === '/.well-known/x402') {
        const origen = new URL(request.url).origin;
        return json({
          version: 1,
          resources: [origen + '/api/precio', origen + '/api/oferta', origen + '/api/parcela'],
          instructions: 'Spec OpenAPI completa en ' + origen + '/openapi.json. Pago x402 v2 en USDC (Base).'
        });
      }
      return json({ error: 'no_existe', mensaje: 'Ruta no encontrada. Vea GET / para la lista de servicios.' }, 404);
    } catch (err) {
      console.error(err);
      return json({ error: 'error_interno', mensaje: 'Error del servidor; no se ha cobrado nada si el pago no se liquidó.' }, 500);
    }
  }
};

export default api;
