# -*- coding: utf-8 -*-
"""
Saca la provincia de una licitacion a partir de su organismo y su titulo.

La Plataforma de Contratacion no siempre indica el lugar (a veces pone "Extra-Regio"),
pero casi siempre se deduce:
  1. "Ayuntamiento de Arucas", "Concello de Lugo"... -> el municipio, buscado en la lista
     oficial del INE (data/municipios-ine.json) -> su provincia.
  2. "Diputacion Provincial de Cordoba", "Cabildo de Gran Canaria"... o el nombre de una
     provincia, isla o capital en el titulo ("... en Grijota (Palencia)") o en el organismo.
Si no sale nada, devuelve ('', '') y la licitacion queda como "sin provincia".

Uso: from provincias import provincia_de; provincia_de(organismo, titulo) -> ('Palencia', 'Castilla y León')
"""
import json
import os
import re
import unicodedata

# codigo INE de provincia -> (nombre, comunidad autonoma)
PROVINCIAS = {
  '01': ('Álava', 'País Vasco'), '02': ('Albacete', 'Castilla-La Mancha'), '03': ('Alicante', 'Comunitat Valenciana'),
  '04': ('Almería', 'Andalucía'), '05': ('Ávila', 'Castilla y León'), '06': ('Badajoz', 'Extremadura'),
  '07': ('Illes Balears', 'Illes Balears'), '08': ('Barcelona', 'Cataluña'), '09': ('Burgos', 'Castilla y León'),
  '10': ('Cáceres', 'Extremadura'), '11': ('Cádiz', 'Andalucía'), '12': ('Castellón', 'Comunitat Valenciana'),
  '13': ('Ciudad Real', 'Castilla-La Mancha'), '14': ('Córdoba', 'Andalucía'), '15': ('A Coruña', 'Galicia'),
  '16': ('Cuenca', 'Castilla-La Mancha'), '17': ('Girona', 'Cataluña'), '18': ('Granada', 'Andalucía'),
  '19': ('Guadalajara', 'Castilla-La Mancha'), '20': ('Gipuzkoa', 'País Vasco'), '21': ('Huelva', 'Andalucía'),
  '22': ('Huesca', 'Aragón'), '23': ('Jaén', 'Andalucía'), '24': ('León', 'Castilla y León'),
  '25': ('Lleida', 'Cataluña'), '26': ('La Rioja', 'La Rioja'), '27': ('Lugo', 'Galicia'),
  '28': ('Madrid', 'Comunidad de Madrid'), '29': ('Málaga', 'Andalucía'), '30': ('Murcia', 'Región de Murcia'),
  '31': ('Navarra', 'Navarra'), '32': ('Ourense', 'Galicia'), '33': ('Asturias', 'Asturias'),
  '34': ('Palencia', 'Castilla y León'), '35': ('Las Palmas', 'Canarias'), '36': ('Pontevedra', 'Galicia'),
  '37': ('Salamanca', 'Castilla y León'), '38': ('Santa Cruz de Tenerife', 'Canarias'), '39': ('Cantabria', 'Cantabria'),
  '40': ('Segovia', 'Castilla y León'), '41': ('Sevilla', 'Andalucía'), '42': ('Soria', 'Castilla y León'),
  '43': ('Tarragona', 'Cataluña'), '44': ('Teruel', 'Aragón'), '45': ('Toledo', 'Castilla-La Mancha'),
  '46': ('Valencia', 'Comunitat Valenciana'), '47': ('Valladolid', 'Castilla y León'), '48': ('Bizkaia', 'País Vasco'),
  '49': ('Zamora', 'Castilla y León'), '50': ('Zaragoza', 'Aragón'), '51': ('Ceuta', 'Ceuta'), '52': ('Melilla', 'Melilla'),
}

# otras formas de nombrar cada provincia: nombre en otra lengua, islas, capitales que no se llaman como la provincia
OTROS_NOMBRES = {
  '01': ['alava', 'araba', 'vitoria', 'gasteiz'], '03': ['alacant'], '07': ['baleares', 'balears', 'mallorca', 'menorca',
  'ibiza', 'eivissa', 'formentera', 'palma de mallorca'], '12': ['castello'], '15': ['coruna', 'la coruna',
  'santiago de compostela', 'ferrol'], '17': ['gerona'], '20': ['guipuzcoa', 'donostia'], '25': ['lerida'],
  '26': ['rioja', 'logrono'], '31': ['pamplona', 'iruna'], '32': ['orense'], '33': ['oviedo', 'gijon', 'aviles'],
  '35': ['gran canaria', 'lanzarote', 'fuerteventura', 'las palmas de gran canaria'],
  '38': ['tenerife', 'la palma', 'la gomera', 'el hierro'], '39': ['santander'], '46': ['valencia'],
  '48': ['vizcaya', 'bilbao'], '36': ['vigo'], '30': ['cartagena'],
}

# lo que va delante del nombre del municipio en el organismo
MUNICIPIO = re.compile(r'\b(?:ayuntamiento|ajuntament|concello|ayto|udala|mancomunidad|comarca|entidad local menor)'
                       r'\.?\s+(?:del\s+|de\s*|d\')?(?:(?:la\s+)?villa\s+de\s+)?(.+)$')   # "de\s*": hay "Ayuntamiento deCampanet"


def normal(s):
  s = unicodedata.normalize('NFKD', s).encode('ascii', 'ignore').decode().lower()
  return re.sub(r'\s+', ' ', re.sub(r'[^a-z0-9\' ]', ' ', s.replace('-', ' '))).strip()


_municipios = None
_patrones = None


def _cargar():
  global _municipios, _patrones
  if _municipios is None:
    ruta = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'data', 'municipios-ine.json')
    _municipios = json.load(open(ruta, encoding='utf-8'))['municipios']
    _patrones = []
    for cod, (nombre, _) in PROVINCIAS.items():
      for n in {normal(nombre)} | set(OTROS_NOMBRES.get(cod, [])):
        _patrones.append((re.compile(r'\b' + re.escape(n) + r'\b'), cod))
    # los nombres largos primero: "las palmas de gran canaria" antes que "gran canaria", "palma de mallorca" antes que "la palma"
    _patrones.sort(key=lambda p: -len(p[0].pattern))


def _municipio(texto):
  """Codigo de provincia del municipio que nombra el texto ("arucas", "burgo de osma"...), o ''."""
  palabras = texto.split()
  # "Ayuntamiento de Burgo de Osma" -> se prueban "burgo de osma", "burgo de", "burgo"... y con articulo delante
  for n in range(len(palabras), 0, -1):
    trozo = ' '.join(palabras[:n])
    for nombre in (trozo, 'el ' + trozo, 'la ' + trozo, 'los ' + trozo, 'las ' + trozo, "l'" + trozo):
      cods = _municipios.get(nombre)
      if cods and len(cods) == 1:
        return cods[0]
      if cods:
        return ''   # el mismo nombre en varias provincias: mejor no adivinar
    # nombres compuestos del INE ("el burgo de osma ciudad de osma"): basta con que empiecen igual
    if n == len(palabras) and n >= 2:
      cods = {c for k, v in _municipios.items() if re.match(r'(?:(?:el|la|los|las) )?' + re.escape(trozo) + r'\b', k)
              for c in v}
      if len(cods) == 1:
        return cods.pop()
  return ''


def _provincia_en(texto):
  for patron, cod in _patrones:
    if patron.search(texto):
      return cod
  return ''


def provincia_de(organismo, titulo):
  """('Palencia', 'Castilla y León'), o ('', '') si no se sabe."""
  _cargar()
  org, tit = normal(organismo), normal(titulo)
  cod = ''
  m = MUNICIPIO.search(org)
  if m:
    cod = _municipio(m.group(1))
  # "Diputacion Provincial de Cordoba", "Cabildo de Gran Canaria", "... en Grijota (Palencia)"
  cod = cod or _provincia_en(org) or _provincia_en(tit)
  return PROVINCIAS[cod] if cod else ('', '')
