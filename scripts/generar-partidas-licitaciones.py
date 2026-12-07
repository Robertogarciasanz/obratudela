#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Prepara las partidas sacadas de licitaciones públicas para el gestor.

data/partidas-licitaciones.json tiene las partidas de licitaciones 2026 que
NO están en data/base-precios.json (código LIC26xxxxx, precio = mediana de
las licitaciones en que aparecen). Van aparte para que el gestor no pese el
doble: solo se descargan si el usuario pulsa «Incluir partidas de
licitaciones 2026».

Este script genera data/partidas-licitaciones.json.gz con el mismo formato
que el bloque DATA_B64 del gestor: {grupo: [[cod, uni, res, precio, desc]]}.

Uso:
  python scripts/generar-partidas-licitaciones.py
"""
import gzip
import json
from pathlib import Path

RAIZ = Path(__file__).resolve().parent.parent
ORIGEN = RAIZ / 'data' / 'partidas-licitaciones.json'
DESTINO = RAIZ / 'data' / 'partidas-licitaciones.json.gz'


def main():
    partidas = json.loads(ORIGEN.read_text(encoding='utf-8'))
    hojas = {}
    for p in partidas:
        fila = [p['cod'], p.get('uni', ''), p.get('res', ''), p.get('precio', 0)]
        if p.get('desc'):
            fila.append(p['desc'])
        hojas.setdefault(p.get('grupo', 'MATERIALES'), []).append(fila)
    datos = json.dumps(hojas, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    DESTINO.write_bytes(gzip.compress(datos, compresslevel=9))
    print(f'{len(partidas):,} partidas -> {DESTINO.relative_to(RAIZ)} '
          f'({DESTINO.stat().st_size / 1024 / 1024:.1f} MB)')


if __name__ == '__main__':
    main()
