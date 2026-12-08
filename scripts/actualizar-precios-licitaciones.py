#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Pone al día todo lo que sale de comparar las licitaciones con la base de precios.

Ejecútalo DESPUÉS de descargar licitaciones nuevas y rehacer la carpeta
licitaciones/ (scripts/buscar-bc3-placsp.py y
python scripts/generar-licitaciones.py --copiar-en .):

  python scripts/actualizar-precios-licitaciones.py

Lee licitaciones/*/partidas.csv y datos.json y data/base-precios.json, y
regenera:

  1. data/comparativa-licitaciones.json: partidas con el mismo código en una
     licitación y en la base, con los dos precios. La usa
     pages/comparativa-licitaciones.html, y este script reescribe también las
     cifras y la tabla por oficio de esa página (entre los comentarios
     <!-- CIFRAS --> y <!-- OFICIOS -->).
  2. data/partidas-licitaciones.json: partidas de licitaciones que NO están
     en la base (ni por código ni por descripción + unidad). Código
     LIC26xxxxx (las que ya existían conservan su código), precio = mediana
     de las licitaciones en que aparecen, oficio = el de la partida más
     parecida de la base. Se quitan partidas alzadas, capítulos enteros y
     precios de más de 200.000 €.
  3. data/partidas-licitaciones.json.gz: lo mismo en el formato del gestor
     ({oficio: [[cod, uni, res, precio, desc]]}); el gestor lo descarga al
     pulsar «Incluir partidas de licitaciones 2026».

El análisis de cada licitación (pages/analisis-licitacion.html) no necesita
nada de esto: se calcula en el navegador al abrirlo.

Solo usa la biblioteca estándar de Python.
"""
import csv
import difflib
import glob
import gzip
import html
import json
import math
import os
import re
import statistics
import unicodedata
from collections import Counter, defaultdict
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
BASE = RAIZ / 'data' / 'base-precios.json'
LICITACIONES = RAIZ / 'licitaciones'
COMPARATIVA = RAIZ / 'data' / 'comparativa-licitaciones.json'
PARTIDAS = RAIZ / 'data' / 'partidas-licitaciones.json'
PARTIDAS_GZ = RAIZ / 'data' / 'partidas-licitaciones.json.gz'
PAGINA = RAIZ / 'pages' / 'comparativa-licitaciones.html'
PREFIJO = 'LIC26'
MAX_DESC = 500

OFICIOS = {
  'DEMOLICION': 'Demolición', 'MOVTIERRA': 'Movimiento de tierras', 'A0': 'Auxiliares',
  'E1': 'Estructura', 'N0': 'Aislamiento', 'AISLAMIENTO': 'Rehabilitación energética',
  'R0': 'Rehabilitación / Revestimientos', 'INSTALACIONES': 'Instalaciones',
  'CARPINTERIA': 'Carpintería', 'U0': 'Urbanización', 'JARDINERIA': 'Agroforestal / Jardinería',
  'C0': 'Control de calidad', 'CARGA': 'Residuos y carga', 'SEGURIDAD': 'Seguridad y salud',
  'MANO DE OBRA': 'Mano de obra', 'MATERIALES': 'Materiales', 'MAQUINARIA': 'Maquinaria',
}


def plano(s):
  """Minúsculas, sin acentos ni signos."""
  s = unicodedata.normalize('NFD', (s or '').lower())
  s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
  return re.sub(r'[^a-z0-9]+', ' ', s).strip()


def unidad(u):
  u = plano((u or '').replace('²', '2').replace('³', '3')).replace(' ', '')
  return {'ml': 'm', 'u': 'ud', 'un': 'ud', 'uds': 'ud'}.get(u, u)


def numero(s):
  try:
    return float(s.replace('.', '').replace(',', '.')) if s else None
  except ValueError:
    return None


def palabras(s):
  return [w for w in plano(s).split() if len(w) > 2]


def leer_licitaciones():
  filas = []
  for d in sorted(glob.glob(str(LICITACIONES / '*' / ''))):
    csv_path = os.path.join(d, 'partidas.csv')
    if not os.path.exists(csv_path):
      continue
    carpeta = os.path.basename(d.rstrip('/\\'))
    try:
      datos = json.load(open(os.path.join(d, 'datos.json'), encoding='utf-8'))
    except (OSError, ValueError):
      datos = {}
    with open(csv_path, encoding='utf-8-sig') as f:
      for r in csv.DictReader(f, delimiter=';'):
        precio = numero(r.get('precio'))
        if not precio or precio <= 0 or not (r.get('resumen') or '').strip():
          continue
        filas.append({
          'lic': carpeta, 'datos': datos, 'cod': r.get('codigo', ''), 'uni': r.get('unidad', ''),
          'res': r['resumen'].strip(), 'desc': (r.get('descripcion') or '').strip(), 'precio': precio,
        })
  return filas


def comparativa(filas, por_codigo):
  pares = []
  for r in filas:
    b = por_codigo.get(r['cod'])
    if not b or not b.get('precio') or unidad(r['uni']) != unidad(b['uni']):
      continue
    if difflib.SequenceMatcher(None, plano(r['res'])[:80], plano(b['res'])[:80]).ratio() <= 0.6:
      continue
    pares.append((r, b))
  pares.sort(key=lambda p: p[0]['precio'] / p[1]['precio'])
  lics = sorted({r['lic'] for r, _ in pares})
  datos_lic = {r['lic']: r['datos'] for r, _ in pares}
  indice = {l: i for i, l in enumerate(lics)}
  salida = {
    'licitaciones': [[l, datos_lic[l].get('titulo', '')[:140], datos_lic[l].get('organismo', '')[:90],
                      datos_lic[l].get('provincia', ''), datos_lic[l].get('fecha', '')] for l in lics],
    'partidas': [[b['cod'], b['uni'], b['res'], r['precio'], b['precio'], b.get('grupo', ''), indice[r['lic']]]
                 for r, b in pares],
  }
  COMPARATIVA.write_text(json.dumps(salida, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')
  print(f'{len(pares):,} partidas con el mismo código, de {len(lics)} licitaciones -> {COMPARATIVA.name}')
  return pares, lics


def pct(v):
  return f'{(v - 1) * 100:+.0f} %'.replace('-', '−')


def miles(n):
  return f'{n:,}'.replace(',', '.')


def reescribir_pagina(pares, lics):
  if not pares:
    return
  ratios = [r['precio'] / b['precio'] for r, b in pares]
  q = statistics.quantiles(ratios, n=4)
  dentro = sum(0.95 <= v < 1.2 for v in ratios) / len(ratios)
  cifras = f'''
    <div class="cmp-cifra"><strong>{miles(len(pares))}</strong><span>partidas comparadas, de {len(lics)} licitaciones</span></div>
    <div class="cmp-cifra cmp-destacada"><strong>{pct(statistics.median(ratios))}</strong><span>diferencia típica entre licitación y base</span></div>
    <div class="cmp-cifra"><strong>{pct(q[0])} a {pct(q[2])}</strong><span>donde está la mitad de las partidas</span></div>
    <div class="cmp-cifra"><strong>{dentro * 100:.0f} %</strong><span>de las partidas, entre −5 % y +20 %</span></div>
    '''
  por_oficio = defaultdict(list)
  for r, b in pares:
    por_oficio[b.get('grupo', '')].append(r['precio'] / b['precio'])
  oficios = '\n' + '\n'.join(
    f'        <tr><td>{html.escape(OFICIOS.get(k, k))}</td><td class="num">{miles(len(v))}</td>'
    f'<td class="num">{pct(statistics.median(v))}</td></tr>'
    for k, v in sorted(por_oficio.items(), key=lambda t: -len(t[1])) if len(v) >= 10
  ) + '\n        '
  texto = PAGINA.read_text(encoding='utf-8')
  for marca, contenido in (('CIFRAS', cifras), ('OFICIOS', oficios)):
    texto, n = re.subn(rf'(<!-- {marca} -->).*?(<!-- /{marca} -->)',
                       lambda m: m.group(1) + contenido + m.group(2), texto, flags=re.S)
    if not n:
      print(f'  AVISO: no encuentro <!-- {marca} --> en {PAGINA.name}')
  PAGINA.write_text(texto, encoding='utf-8')
  print(f'Cifras y tabla por oficio actualizadas en {PAGINA.name}')


class Oficios:
  """Pone a cada partida nueva el oficio de la partida más parecida de la base
  (palabras en común, pesando más las palabras raras)."""

  def __init__(self, base):
    self.base = [b for b in base if b.get('grupo') and b['grupo'] != 'MATERIALES']
    self.indice = defaultdict(list)
    df = Counter()
    for i, b in enumerate(self.base):
      ws = set(palabras(b['res'] + ' ' + (b.get('desc') or '')[:200]))
      for w in ws:
        self.indice[w].append(i)
      df.update(ws)
    total = len(self.base)
    self.peso = {w: math.log(total / c) for w, c in df.items()}

  def oficio(self, texto):
    puntos = defaultdict(float)
    for w in set(palabras(texto)):
      lista = self.indice.get(w)
      if not lista or len(lista) > 3000:
        continue
      p = self.peso[w]
      for i in lista:
        puntos[i] += p
    if not puntos:
      return 'INSTALACIONES'
    return self.base[max(puntos, key=puntos.get)]['grupo']


def partidas_nuevas(filas, base, por_codigo):
  textos_base = {(unidad(b['uni']), plano(b['res'])) for b in base}
  grupos = defaultdict(list)
  for r in filas:
    grupos[(unidad(r['uni']), plano(r['res']))].append(r)

  anteriores = {}
  if PARTIDAS.exists():
    for p in json.loads(PARTIDAS.read_text(encoding='utf-8')):
      anteriores[(unidad(p['uni']), plano(p['res']))] = p['cod']
  siguiente = max([int(c[len(PREFIJO):]) for c in anteriores.values()] + [0]) + 1

  oficios = Oficios(base)
  nuevas = []
  for (u, t), rs in grupos.items():
    cod = Counter(r['cod'] for r in rs).most_common(1)[0][0]
    if cod in por_codigo or (u, t) in textos_base:
      continue
    if u in ('pa', '') or 'alzad' in u or re.match(r'(partida alzada|pa )', t) or len(t) < 6:
      continue
    if re.match(r'(seguridad y salud|gestion de residuos|control de calidad|estudio de seguridad)', t):
      continue
    precio = round(statistics.median(r['precio'] for r in rs), 2)
    if precio > 200000:
      continue
    desc = max((r['desc'] for r in rs), key=len)
    if len(desc) > MAX_DESC:
      desc = desc[:MAX_DESC].rsplit(' ', 1)[0] + '…'
    codigo = anteriores.get((u, t))
    if not codigo:
      codigo = f'{PREFIJO}{siguiente:05d}'
      siguiente += 1
    p = {'cod': codigo, 'uni': rs[0]['uni'].strip(), 'res': rs[0]['res'], 'precio': precio,
         'grupo': oficios.oficio(rs[0]['res'] + ' ' + desc[:200])}
    if desc:
      p['desc'] = desc
    nuevas.append(p)
  nuevas.sort(key=lambda p: p['cod'])
  PARTIDAS.write_text(json.dumps(nuevas, ensure_ascii=False, separators=(',', ':')), encoding='utf-8')

  hojas = {}
  for p in nuevas:
    fila = [p['cod'], p['uni'], p['res'], p['precio']]
    if p.get('desc'):
      fila.append(p['desc'])
    hojas.setdefault(p['grupo'], []).append(fila)
  datos = json.dumps(hojas, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
  PARTIDAS_GZ.write_bytes(gzip.compress(datos, compresslevel=9))
  nuevos_codigos = sum(1 for p in nuevas if (unidad(p['uni']), plano(p['res'])) not in anteriores)
  print(f'{len(nuevas):,} partidas que no están en la base ({nuevos_codigos:,} nuevas desde la última vez) '
        f'-> {PARTIDAS.name} y {PARTIDAS_GZ.name} ({PARTIDAS_GZ.stat().st_size / 2**20:.1f} MB)')


def main():
  base = json.loads(BASE.read_text(encoding='utf-8'))
  por_codigo = {b['cod']: b for b in base}
  filas = leer_licitaciones()
  print(f'{len(filas):,} partidas leídas de {len({r["lic"] for r in filas})} licitaciones')
  pares, lics = comparativa(filas, por_codigo)
  reescribir_pagina(pares, lics)
  partidas_nuevas(filas, base, por_codigo)
  print('\nHecho. Si ha cambiado algo, sube CACHE ?v= en js/comparativa-licitaciones.js y en el gestor '
        '(partidas-licitaciones.json.gz?v=) para que se vea al momento.')


if __name__ == '__main__':
  main()
