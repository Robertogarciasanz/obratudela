#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Ordena los BC3 de licitaciones y prepara las paginas para la web.

Uso:
  python scripts/generar-licitaciones.py --copiar-en .

Todo vive dentro de la carpeta de la web, en datos-licitaciones/ (no se sube: esta en .gitignore).
Lee los .bc3 y resumen*.json de las carpetas de --origen (lo que deja buscar-bc3-placsp.py; por defecto
datos-licitaciones/descargas y datos-licitaciones/descargas-2026, se pueden dar varias) y crea en --destino
(por defecto datos-licitaciones/ordenadas):
  indice.csv                 control en Excel (todas, con la columna "estado")
  <ano>/<expediente_titulo>/ original.bc3, partidas.csv, datos.json
Con --copiar-en <carpeta de la web> deja en <web>/licitaciones/ lo que se publica: indice.json y las
descargas de cada licitacion. No hay una pagina por licitacion: la lista la pinta pages/licitaciones.html
leyendo indice.json, y licitaciones/index.html solo lleva a esa pagina.
No modifica los originales ni sube nada. Solo van a la web las licitaciones con organismo, expediente y partidas.
"""
import argparse
import csv
import hashlib
import json
import os
import re
import shutil
import sys
import unicodedata

from provincias import provincia_de   # scripts/provincias.py

URL_WEB = 'https://www.obratudela.com/licitaciones/'
URL_PAGINA = 'https://www.obratudela.com/pages/licitaciones.html'
RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # carpeta de la web
DATOS = os.path.join(RAIZ, 'datos-licitaciones')
# GitHub avisa a partir de 50 MB por archivo y rechaza los de mas de 100 MB: lo que pase de aqui no se sube
MAX_WEB = 10 * 1024 * 1024   # con cientos de licitaciones, a 45 MB la web pasaria del limite de 1 GB de GitHub Pages
DESCARGAS = (('original.bc3', 'BC3', 'text/plain'), ('partidas.csv', 'CSV', 'text/csv'),
             ('datos.json', 'JSON', 'application/json'))
CORREO = re.compile(rb'[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,80}\.[A-Za-z]{2,10}')   # con tope: sin el se atasca


def leer_mediciones(campo):
  """Lineas de un registro ~M (TIPO\\COMENTARIO\\UDS\\LONGITUD\\LATITUD\\ALTURA\\ ...), como en Presto.
  Devuelve [[comentario, uds, longitud, anchura, altura, parcial], ...]; las lineas de subtotal
  llevan un septimo elemento 'subtotal'. Los huecos van como None."""
  t = campo.replace('\n', '').split('\\')
  lineas, desde_sub, acumulado = [], 0.0, 0.0
  for i in range(0, len(t) - 5, 6):
    tipo, coment = t[i].strip(), ' '.join(t[i + 1].split('#')[0].split())
    dims = [numero(x, None) if x.strip() else None for x in t[i + 2:i + 6]]
    # subtotal parcial (desde el anterior) o acumulado (desde el principio). Algunos programas marcan asi
    # lineas que si llevan medidas: esas cuentan como una linea normal (Presto tambien las suma)
    if tipo in ('1', '2') and all(d is None for d in dims):
      lineas.append([coment, None, None, None, None, round(desde_sub if tipo == '1' else acumulado, 4), 'subtotal'])
      desde_sub = 0.0
      continue
    if tipo == '3':   # expresion: el comentario es la formula con a, b, c, d = uds, longitud, anchura, altura
      parcial = formula(coment, dims)
    elif any(d is not None for d in dims):
      parcial = 1.0
      for d in dims:
        if d is not None:
          parcial *= d
    else:
      parcial = None   # solo texto (un titulo dentro de la medicion)
    if parcial is not None:
      parcial = round(parcial, 4)
      desde_sub += parcial
      acumulado += parcial
    if coment or parcial is not None:
      lineas.append([coment] + dims + [parcial])
  return lineas


def formula(expr, dims):
  """Calcula una linea de tipo 3 (p. ej. '(b+c)/2'), como Presto: la formula, con a, b, c, d = uds,
  longitud, anchura, altura, multiplicada por las casillas que la formula no usa ('(b+c)/2' con
  1, 1.07, 1.08, 7.36 da (1.07+1.08)/2 * 1 * 7.36). Solo numeros, a-d, + - * / y ( ); si trae algo mas
  (potencias incluidas, que con un BC3 malicioso podrian colgar el script), None."""
  e = expr.lower().replace(',', '.')
  if not e or len(e) > 120 or '**' in e or not re.fullmatch(r'[0-9abcd.+\-*/() ]+', e):
    return None
  valores = dict(zip('abcd', [d if d is not None else 0.0 for d in dims]))
  try:
    resultado = float(eval(e, {'__builtins__': {}}, valores))
  except Exception:
    return None
  for letra, d in zip('abcd', dims):
    if letra not in e and d is not None:
      resultado *= d
  return resultado


def leer_bc3(ruta):
  """Devuelve (conceptos, descomposicion, textos, mediciones). conceptos: codigo -> (unidad, resumen, precio);
  mediciones: (capitulo, partida) -> lineas de leer_mediciones (capitulo sin '#'; '' si el BC3 no lo dice)."""
  crudo = open(ruta, 'rb').read()
  cab = crudo[:600].split(b'~', 2)
  juego = cab[1] if len(cab) > 1 and cab[1].startswith(b'V') else b''
  campos = juego.split(b'|')
  marca = campos[5].strip().upper() if len(campos) > 5 else b''
  codif = {b'850': 'cp850', b'437': 'cp437', b'ANSI': 'cp1252'}.get(marca)
  try:
    texto = crudo.decode('utf-8')
  except UnicodeDecodeError:
    texto = crudo.decode(codif or 'cp1252', errors='replace')
  conceptos, desc, textos, med = {}, {}, {}, {}
  for reg in texto.split('~'):
    reg = reg.replace('\r', '').rstrip('\n\x1a ')
    p = reg.split('|')
    if p[0] == 'C' and len(p) >= 5:
      cod = p[1].split('\\')[0].strip()
      conceptos[cod] = (p[2].strip(), ' '.join(p[3].split()), numero(p[4].split('\\')[0]))
    elif p[0] == 'D' and len(p) >= 3:
      t = p[2].replace('\n', '').split('\\')
      hijos = [(t[i].strip(), numero(t[i + 1], 1.0), numero(t[i + 2], 1.0))
               for i in range(0, len(t) - 2, 3) if t[i].strip()]
      desc.setdefault(p[1].split('\\')[0].strip(), []).extend(hijos)
    elif p[0] == 'T' and len(p) >= 3:
      textos[p[1].split('\\')[0].strip()] = ' '.join(p[2].split())
    elif p[0] == 'M' and len(p) >= 5:
      codigos = p[1].split('\\')
      padre, hijo = (codigos[0], codigos[1]) if len(codigos) > 1 else ('', codigos[0])
      lineas = leer_mediciones(p[4])
      if lineas:
        med.setdefault((padre.strip().rstrip('#'), hijo.strip().rstrip('#')), []).extend(lineas)
  return conceptos, desc, textos, med


def numero(s, defecto=0.0):
  try:
    return float(s.strip().replace(',', '.'))
  except ValueError:
    return defecto


def indirectos(ruta):
  """Porcentaje de costes indirectos del registro ~K (0 si no lo trae)."""
  crudo = open(ruta, 'rb').read()
  m = re.search(rb'~K\|[^|~]*\|([^\\|~]*)', crudo)
  return numero(m.group(1).decode('ascii', 'ignore')) if m else 0.0


def arbol(conceptos, desc, textos, ci=0.0, med=None):
  """Recorre desde la raiz (##) y devuelve (capitulos de primer nivel, partidas, total declarado).
  Con med (de leer_bc3), cada partida que tenga lineas de medicion las lleva en 'mediciones'."""
  med = med or {}
  def clave(c):
    for k in (c, c + '#', c.rstrip('#'), c + '##'):
      if k in conceptos or k in desc:
        return k
    return c
  raiz = next((c for c in conceptos if c.endswith('##')), None)
  if raiz is None:
    return [], [], 0.0
  partidas, caps = [], []

  def baja(cod, ruta, mult, visto):
    suma = 0.0
    for hijo, factor, rend in desc.get(clave(cod), []):
      k = clave(hijo)
      uni, res, precio = conceptos.get(k, ('', hijo, 0.0))
      cant = factor * rend
      if k.endswith('#'):
        if k in visto:
          continue
        sub = baja(k, ruta + [res], mult * (cant or 1.0), visto | {k})
        if not ruta:
          caps.append({'codigo': k.rstrip('#'), 'resumen': res, 'importe': round(sub, 2)})
        suma += sub
      elif '%' not in k:
        if ci:   # Presto suma los indirectos al precio unitario de cada partida
          precio = round(precio * (1 + ci / 100) + 1e-9, 2)
        importe = round(cant * precio + 1e-9, 2) * mult
        partida = {'capitulo': ' > '.join(ruta), 'codigo': k, 'unidad': uni, 'resumen': res,
                   'cantidad': round(cant * mult, 4), 'precio': precio, 'importe': round(importe, 2),
                   'descripcion': textos.get(k, '')}
        lineas = med.get((clave(cod).rstrip('#'), k.rstrip('#'))) or med.get(('', k.rstrip('#')))
        if lineas:
          partida['mediciones'] = lineas
        partidas.append(partida)
        suma += importe
    return suma

  baja(raiz, [], 1.0, {raiz})
  return caps, partidas, conceptos[raiz][2]


def slug(s, largo):
  s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().lower()
  return re.sub(r'[^a-z0-9]+', '-', s).strip('-')[:largo].strip('-')


def nombres_de_partes(nombres_bc3, fichas):
  """Si una licitacion trae varios BC3 (p. ej. 252_2026_Arucas.bc3, 252_2026_Moya.bc3...), da a cada uno
  el nombre de su parte, sacado de lo que cambia en el nombre del archivo: {archivo: 'Arucas', ...}."""
  grupos = {}
  for nombre in sorted(nombres_bc3):
    d = fichas.get(nombre)
    if d and d.get('expediente'):
      grupos.setdefault((d['expediente'], d.get('titulo', '')), []).append(nombre)
  partes = {}
  for nombres in grupos.values():
    if len(nombres) < 2:
      continue
    raices = [os.path.splitext(n)[0] for n in nombres]
    comun = os.path.commonprefix(raices)
    comun = comun[:comun.rfind('_') + 1] if '_' in comun else ''   # cortar en un "_", no a media palabra
    for n, r in zip(nombres, raices):
      # quitar un "de_"/"de_la_" del principio ("DE_LA_BT" -> "BT"), pero no el articulo de un pueblo ("La_Aldea")
      resto = re.sub(r'^(de|del)_((la|el|los|las)_)?', '', r[len(comun):], flags=re.I)
      partes[n] = resto.replace('_', ' ').strip() or r
  return partes


def coma(v):
  return str(v).replace('.', ',')


def seguro_excel(s):
  s = str(s)
  return "'" + s if s[:1] in ('=', '+', '-', '@') else s


def pagina_redireccion():
  """licitaciones/index.html: los enlaces antiguos a /licitaciones/ llevan a la pagina de licitaciones."""
  return f'''<!DOCTYPE html>
<html lang="es">
<head>
<meta charset="utf-8">
<title>Licitaciones públicas</title>
<meta name="robots" content="noindex">
<meta http-equiv="refresh" content="0; url=../pages/licitaciones.html">
</head>
<body>
<p><a href="../pages/licitaciones.html">Ir a las licitaciones públicas</a></p>
</body>
</html>
'''


def copiar_al_sitio(web, repo):
  """Copia las descargas a <repo>/licitaciones y deja sitemap.xml y llms.txt apuntando a la pagina de
  licitaciones (las descargas no van al sitemap). No hace commit ni sube."""
  dest = os.path.join(repo, 'licitaciones')
  if os.path.isdir(dest):
    shutil.rmtree(dest)
  shutil.copytree(web, dest)
  ruta = os.path.join(repo, 'sitemap.xml')
  mapa = open(ruta, encoding='utf-8', newline='').read()
  mapa = re.sub(r'[ \t]*<url><loc>' + re.escape(URL_WEB) + r'[^<]*</loc></url>\r?\n', '', mapa)
  open(ruta, 'w', encoding='utf-8', newline='').write(mapa)
  ruta = os.path.join(repo, 'llms.txt')
  txt = open(ruta, encoding='utf-8', newline='').read()
  linea = (f'- [Presupuestos de licitaciones en BC3, CSV y JSON]({URL_PAGINA}) · '
           f'[índice JSON]({URL_WEB}indice.json)\n')
  if URL_WEB + 'indice.json' in txt:
    txt = re.sub(r'- \[Presupuestos de licitaciones en BC3, CSV y JSON\][^\n]*\n', lambda _: linea, txt)
  else:
    txt = txt.replace('## Más información', '## Licitaciones públicas (gratis)\n\n' + linea + '\n## Más información', 1)
  open(ruta, 'w', encoding='utf-8', newline='').write(txt)
  print('Copiado a', dest)


def main():
  ap = argparse.ArgumentParser()
  # varias carpetas de descargas: cada busqueda de buscar-bc3-placsp.py puede haber guardado en una distinta
  ap.add_argument('--origen', nargs='+', default=[os.path.join(DATOS, 'descargas'), os.path.join(DATOS, 'descargas-2026')])
  ap.add_argument('--destino', default=os.path.join(DATOS, 'ordenadas'))
  ap.add_argument('--copiar-en', help='carpeta del repositorio de la web donde copiar las paginas')
  a = ap.parse_args()
  os.makedirs(a.destino, exist_ok=True)
  # los datos de cada licitacion se acumulan: resumen.json se reescribe en cada busqueda
  fichas_ruta = os.path.join(a.destino, 'fichas.json')
  fichas = json.load(open(fichas_ruta, encoding='utf-8')) if os.path.exists(fichas_ruta) else {}
  # resumen.json (ultima busqueda), resumen-AAAAMM.json (buscar-bc3-placsp.py --mes) y otros resumen-*.json guardados
  origenes = [o for o in a.origen if os.path.isdir(o)]
  resumenes = [os.path.join(o, f) for o in origenes for f in sorted(os.listdir(o))
               if re.fullmatch(r'resumen[-\w]*\.json', f)]
  for res in resumenes:
    for r in json.load(open(res, encoding='utf-8')):
      urls = r.get('documentos_bc3', [])
      for i, f in enumerate(r.get('archivos_guardados', [])):
        fichas[os.path.basename(f.replace('\\', '/'))] = {
          'expediente': r.get('expediente', ''), 'organismo': r.get('organo', ''),
          'titulo': ' '.join(r.get('titulo', '').split()), 'fecha': r.get('fecha', '')[:10],
          'importe_anuncio': r.get('importe', ''), 'enlace_documento': urls[i]['url'] if i < len(urls) else ''}
  json.dump(fichas, open(fichas_ruta, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
  # todos los BC3 de las carpetas de origen; si un nombre se repite, vale el de la primera carpeta
  bc3s = {}
  for o in origenes:
    for nombre in sorted(os.listdir(o)):
      if nombre.lower().endswith('.bc3'):
        bc3s.setdefault(nombre, os.path.join(o, nombre))
  partes = nombres_de_partes(bc3s, fichas)

  web = os.path.join(a.destino, 'web', 'licitaciones')
  if os.path.isdir(web):
    shutil.rmtree(web)
  os.makedirs(web)
  filas, publicadas, vistos, carpetas = [], [], {}, set()
  for nombre, ruta in sorted(bc3s.items()):
    crudo = open(ruta, 'rb').read()
    huella = hashlib.sha1(crudo).hexdigest()
    if huella in vistos:
      filas.append({'archivo': nombre, 'estado': 'repetido de ' + vistos[huella]})
      continue
    vistos[huella] = nombre
    d = fichas.get(nombre, {})
    if d:
      # la provincia sale del organismo ("Ayuntamiento de Arucas") o del titulo ("... en Grijota (Palencia)")
      prov, comunidad = provincia_de(d.get('organismo', ''), d.get('titulo', ''))
      d = dict(d, provincia=prov, comunidad=comunidad)
    if nombre in partes:
      # una licitacion con varios BC3 (p. ej. uno por municipio): cada pagina lleva el nombre de su parte
      d = dict(d, parte=partes[nombre], titulo=f"{partes[nombre]} · {d.get('titulo', '')}")
    conceptos, desc, textos, med = leer_bc3(ruta)
    caps, partidas, total = arbol(conceptos, desc, textos, med=med)
    suma = round(sum(p['importe'] for p in partidas), 2)
    ci = indirectos(ruta)
    aplicado = 0.0
    if ci and total and abs(suma - total) > max(1.0, total * 0.005):
      c2, p2, _ = arbol(conceptos, desc, textos, ci, med)
      s2 = round(sum(p['importe'] for p in p2), 2)
      if abs(s2 - total) < abs(suma - total):
        caps, partidas, suma, aplicado = c2, p2, s2, ci
    # solo correos: los "DNI" que salian eran codigos de partida (8 cifras y una letra, p. ej. 17109513A)
    # y los registros ~E (entidades) suelen ir vacios o con el promotor publico
    personales = len(set(CORREO.findall(crudo)))
    faltas = []
    if not d.get('expediente') or not d.get('organismo'):
      faltas.append('falta ficha (organismo/expediente)')
    if not partidas:
      faltas.append('sin partidas')
    elif total and abs(suma - total) > max(1.0, total * 0.005):
      faltas.append('la suma no cuadra con el total del BC3')
    elif not suma:
      faltas.append('sin precios')
    if personales:
      faltas.append('revisar datos personales')
    ano = (d.get('fecha') or '')[:4] or '_sin_fecha'
    base = slug(d.get('expediente', ''), 30) or slug(os.path.splitext(nombre)[0], 40)
    carpeta = base + '_' + slug(fichas.get(nombre, {}).get('titulo') or os.path.splitext(nombre)[0], 50)
    if d.get('parte'):
      carpeta += '_' + slug(d['parte'], 30)
    unica, n = carpeta, 2
    while unica in carpetas:
      unica, n = f'{carpeta}-{n}', n + 1
    carpeta = unica
    carpetas.add(carpeta)
    local = os.path.join(a.destino, ano, carpeta)
    os.makedirs(local, exist_ok=True)
    shutil.copy2(ruta, os.path.join(local, 'original.bc3'))
    datos = dict(d, archivo_origen=nombre, total_bc3=total, suma_partidas=suma, costes_indirectos_pct=aplicado, capitulos=caps, partidas=partidas)
    with open(os.path.join(local, 'datos.json'), 'w', encoding='utf-8') as f:
      # compacto: con las lineas de medicion, con sangria ocupaba un tercio mas
      json.dump(datos, f, ensure_ascii=False, separators=(',', ':'))
    with open(os.path.join(local, 'partidas.csv'), 'w', encoding='utf-8-sig', newline='') as f:
      w = csv.writer(f, delimiter=';')
      w.writerow(['capitulo', 'codigo', 'unidad', 'resumen', 'cantidad', 'precio', 'importe', 'descripcion'])
      for p in partidas:
        w.writerow([seguro_excel(p['capitulo']), seguro_excel(p['codigo']), seguro_excel(p['unidad']),
                    seguro_excel(p['resumen']), coma(p['cantidad']), coma(p['precio']), coma(p['importe']),
                    seguro_excel(p['descripcion'])])
    estado = '; '.join(faltas) or 'lista para web'
    filas.append({'archivo': nombre, 'estado': estado, 'fecha': d.get('fecha', ''),
                  'expediente': d.get('expediente', ''), 'organismo': d.get('organismo', ''),
                  'titulo': d.get('titulo', ''), 'importe_anuncio': d.get('importe_anuncio', ''),
                  'total_bc3': coma(total), 'suma_partidas': coma(suma), 'partidas': len(partidas),
                  'carpeta': os.path.join(ano, carpeta)})
    if faltas:
      continue
    dest = os.path.join(web, carpeta)
    shutil.copytree(local, dest)
    archivos = []
    for f, _, _ in DESCARGAS:
      if os.path.getsize(os.path.join(dest, f)) > MAX_WEB:
        os.remove(os.path.join(dest, f))
        print(f'  {carpeta}/{f}: pasa de {MAX_WEB // 2**20} MB, no se sube a la web')
      else:
        archivos.append(f)
    publicadas.append(dict(d, carpeta=carpeta, partidas=len(partidas), total=suma, archivos=archivos))

  publicadas.sort(key=lambda x: x['fecha'], reverse=True)
  with open(os.path.join(web, 'index.html'), 'w', encoding='utf-8') as f:
    f.write(pagina_redireccion())
  with open(os.path.join(web, 'indice.json'), 'w', encoding='utf-8') as f:
    # "bc3": false si el original pasa de MAX_WEB (pages/licitaciones.html enlaza entonces el documento oficial)
    json.dump([dict({k: p.get(k, '') for k in ('expediente', 'organismo', 'titulo', 'fecha', 'partidas', 'total', 'provincia', 'comunidad')},
                    url=URL_WEB + p['carpeta'] + '/',
                    **({} if 'original.bc3' in p['archivos'] else
                       {'bc3': False, 'enlace_documento': p.get('enlace_documento', '')}))
               for p in publicadas], f, ensure_ascii=False, indent=1)
  if a.copiar_en:
    copiar_al_sitio(web, a.copiar_en)
    # una sola copia: lo publicado queda en <web>/licitaciones, no tambien aqui
    shutil.rmtree(os.path.join(a.destino, 'web'))
  campos = ['archivo', 'estado', 'fecha', 'expediente', 'organismo', 'titulo', 'importe_anuncio', 'total_bc3',
            'suma_partidas', 'partidas', 'carpeta']
  try:
    with open(os.path.join(a.destino, 'indice.csv'), 'w', encoding='utf-8-sig', newline='') as f:
      w = csv.DictWriter(f, campos, delimiter=';')
      w.writeheader()
      for r in filas:
        w.writerow({k: (seguro_excel(v) if k in ('titulo', 'organismo', 'expediente') else v) for k, v in r.items()})
  except PermissionError:
    sys.exit('Cierra indice.csv en Excel y vuelve a ejecutar.')
  print(f'{len(filas)} BC3, {len(publicadas)} listas para web')
  for r in filas:
    print(f"  {r['estado'][:70]:70s} {r.get('suma_partidas', '')!s:>14s} {r.get('total_bc3', '')!s:>14s}  {r['archivo'][:45]}")


if __name__ == '__main__':
  main()
