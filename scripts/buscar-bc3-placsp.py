#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Busca licitaciones publicas en la Plataforma de Contratacion del Sector
Publico (PLACSP) que lleven adjunto un banco de precios en formato BC3
(FIEBDC-3) -- p.ej. el "cuadro de precios" o "presupuesto" de un proyecto
de obra civil -- y los descarga.

Fuente de datos: el feed ATOM oficial de sindicacion de PLACSP
(licitacionesPerfilesContratanteCompleto v3), publico y sin necesidad de
autenticacion. No es una API de busqueda por palabra clave: se recorren
las licitaciones mas recientes pagina a pagina y se mira, licitacion a
licitacion, si alguno de sus documentos adjuntos termina en ".bc3".

Uso:
  python scripts/buscar-bc3-placsp.py
  python scripts/buscar-bc3-placsp.py --verbose
  python scripts/buscar-bc3-placsp.py --dias 15 --max-expedientes 50 --verbose

Los BC3 encontrados se guardan en datos-licitaciones/descargas/ (dentro de
la carpeta de la web, pero no versionado ni publicado) junto con un resumen
en datos-licitaciones/descargas/resumen.json. Luego se ordenan con
scripts/generar-licitaciones.py.
"""

import argparse
import json
import os
import re
import sys
import time
import unicodedata
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone

FEED_ROOT = (
    'https://contrataciondelestado.es/sindicacion/sindicacion_643/'
    'licitacionesPerfilesContratanteCompleto3.atom'
)
RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # carpeta de la web
SALIDA_DEFECTO = os.path.join(RAIZ, 'datos-licitaciones', 'descargas')
OUT_DIR = SALIDA_DEFECTO
MAX_PAGINAS = 400  # tope de seguridad para no recorrer el feed indefinidamente
USER_AGENT = 'Mozilla/5.0 (compatible; ObraTudela-BuscadorBC3/1.0)'

NS = {
    'atom': 'http://www.w3.org/2005/Atom',
    'cbc': 'urn:dgpe:names:draft:codice:schema:xsd:CommonBasicComponents-2',
    'cac': 'urn:dgpe:names:draft:codice:schema:xsd:CommonAggregateComponents-2',
}

DOC_REF_TAGS = [
    'AdditionalDocumentReference',
    'TechnicalDocumentReference',
    'LegalDocumentReference',
]


def log(msg, verbose, force=False):
    if verbose or force:
        print(msg)


def fetch(url, timeout=30):
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read()


def es_bc3(data):
    """Un BC3 de verdad empieza por un registro "~"; la Plataforma a veces devuelve una pagina de error."""
    return data.lstrip(b'\xef\xbb\xbf \t\r\n').startswith(b'~')


def descargar_bc3(url, espera=5):
    """Descarga el BC3; si no lo es (peticion rechazada...), espera y lo intenta una vez mas. None si falla."""
    for intento in (1, 2):
        data = fetch(url)
        if es_bc3(data):
            return data
        if intento == 1:
            time.sleep(espera)
    return None


def sanitizar(nombre, max_len=60):
    nombre = unicodedata.normalize('NFKD', nombre)
    nombre = nombre.encode('ascii', 'ignore').decode('ascii')
    nombre = re.sub(r'[^a-zA-Z0-9._-]+', '_', nombre).strip('_')
    return nombre[:max_len] or 'sin_nombre'


def parsear_resumen(summary_text):
    """El <summary> viene como 'Id licitacion: X; Organo de Contratacion:
    Y; Importe: Z EUR; Estado: W'. Lo partimos en un dict best-effort."""
    campos = {}
    for parte in (summary_text or '').split(';'):
        if ':' not in parte:
            continue
        clave, _, valor = parte.partition(':')
        campos[clave.strip()] = valor.strip()
    return campos


def leer_fecha(txt):
    """Fecha escrita como 01/11/2026, 1-11-2026 o 2026-11-01."""
    for formato in ('%d/%m/%Y', '%d-%m-%Y', '%Y-%m-%d', '%d/%m/%y'):
        try:
            return datetime.strptime(txt.strip(), formato).date()
        except ValueError:
            pass
    sys.exit(f'No entiendo la fecha "{txt}". Escribela asi: 01/11/2026')


def procesar_entrada(entry, cutoff, encontrados, max_expedientes, verbose, downloads_ok, hasta=None):
    ns = NS
    updated_txt = entry.findtext('atom:updated', default='', namespaces=ns)
    fecha = None
    if updated_txt:
        try:
            fecha = datetime.fromisoformat(updated_txt.replace('Z', '+00:00'))
        except ValueError:
            fecha = None

    if fecha and fecha < cutoff:
        return 'fuera_de_rango', fecha
    if fecha and hasta and fecha.date() > hasta:
        return 'posterior', fecha

    titulo = entry.findtext('atom:title', default='(sin titulo)', namespaces=ns)
    summary = entry.findtext('atom:summary', default='', namespaces=ns)
    campos = parsear_resumen(summary)
    expediente = campos.get('Id licitación') or campos.get('Id licitacion') or '(sin id)'
    organo = campos.get('Órgano de Contratación') or campos.get('Organo de Contratacion') or ''
    importe = campos.get('Importe', '')

    bc3_docs = []
    # Buscamos los DocumentReference en cualquier profundidad del entry,
    # sea cual sea el contenedor (LegalDocumentReference, etc.), sin
    # depender de la jerarquia exacta de ContractFolderStatus.
    for tag in DOC_REF_TAGS:
        for doc_ref in entry.iter('{%s}%s' % (ns['cac'], tag)):
            doc_id = doc_ref.findtext('cbc:ID', default='', namespaces=ns)
            if not doc_id.lower().endswith('.bc3'):
                continue
            uri = doc_ref.findtext(
                'cac:Attachment/cac:ExternalReference/cbc:URI', default='', namespaces=ns
            )
            if uri:
                bc3_docs.append({'nombre': doc_id, 'url': uri})

    if not bc3_docs:
        return 'sin_bc3', fecha

    if len(encontrados) >= max_expedientes:
        return 'limite_alcanzado', fecha

    log(f'  -> BC3 encontrado: {expediente} | {organo} | {titulo[:60]}', verbose, force=True)

    archivos_guardados = []
    if downloads_ok:
        os.makedirs(OUT_DIR, exist_ok=True)
        for doc in bc3_docs:
            nombre_archivo = f'{sanitizar(expediente)}_{sanitizar(doc["nombre"])}'
            if not nombre_archivo.lower().endswith('.bc3'):
                nombre_archivo += '.bc3'
            destino = os.path.join(OUT_DIR, nombre_archivo)
            # Si ya se descargo en una busqueda anterior, no se vuelve a pedir a la Plataforma
            if os.path.exists(destino) and es_bc3(open(destino, 'rb').read(64)):
                archivos_guardados.append(destino)
                log(f'     ya estaba: {destino}', verbose, force=True)
                continue
            try:
                data = descargar_bc3(doc['url'])
                if data is None:
                    log(f'     RECHAZADO {doc["nombre"]}: la Plataforma no devolvio un BC3; no se guarda', verbose, force=True)
                    continue
                with open(destino, 'wb') as f:
                    f.write(data)
                archivos_guardados.append(destino)
                log(f'     descargado: {destino} ({len(data)/1024:.0f} KB)', verbose, force=True)
            except (urllib.error.URLError, TimeoutError) as err:
                log(f'     ERROR descargando {doc["nombre"]}: {err}', verbose, force=True)

    encontrados.append({
        'expediente': expediente,
        'organo': organo,
        'importe': importe,
        'titulo': titulo,
        'fecha': updated_txt,
        'documentos_bc3': bc3_docs,
        'archivos_guardados': archivos_guardados,
    })
    guardar_resumen(encontrados)
    return 'encontrado', fecha


def url_mes(mes):
    """ZIP mensual de la Plataforma: licitacionesPerfilesContratanteCompleto3_AAAAMM.zip"""
    return FEED_ROOT.replace('.atom', f'_{mes}.zip')


def buscar_mes(mes, args):
    """Busca un mes entero (p. ej. 202601) en el ZIP mensual de la Plataforma.

    El listado en directo (.atom) solo llega a lo reciente; los meses anteriores
    la Plataforma los publica en un ZIP por mes con todos sus .atom. Se descarga
    el ZIP a la carpeta de salida (placsp-meses/), se recorren sus .atom y se
    guardan los BC3 igual que en la busqueda normal. El resumen del mes queda en
    resumen-AAAAMM.json (generar-licitaciones.py lee todos los resumen*.json).
    """
    import zipfile
    carpeta_zip = os.path.join(OUT_DIR, 'placsp-meses')
    os.makedirs(carpeta_zip, exist_ok=True)
    ruta_zip = os.path.join(carpeta_zip, f'{mes}.zip')
    if not (os.path.exists(ruta_zip) and zipfile.is_zipfile(ruta_zip)):
        print(f'Descargando el archivo del mes {mes} de la Plataforma (puede tardar)...')
        req = urllib.request.Request(url_mes(mes), headers={'User-Agent': USER_AGENT})
        temporal = ruta_zip + '.part'
        with urllib.request.urlopen(req, timeout=120) as resp, open(temporal, 'wb') as f:
            leidos = 0
            while True:
                bloque = resp.read(1024 * 1024)
                if not bloque:
                    break
                f.write(bloque)
                leidos += len(bloque)
                if leidos % (50 * 1024 * 1024) < 1024 * 1024:
                    print(f'  {leidos // 2**20} MB...')
        if not zipfile.is_zipfile(temporal):
            os.remove(temporal)
            sys.exit(f'La Plataforma no ha devuelto un ZIP para {mes} (quiza aun no esta publicado).')
        os.replace(temporal, ruta_zip)
    print(f'Archivo del mes: {ruta_zip} ({os.path.getsize(ruta_zip) // 2**20} MB)')

    antiguo = datetime(1900, 1, 1, tzinfo=timezone.utc)
    encontrados, vistos, entradas = [], set(), 0
    with zipfile.ZipFile(ruta_zip) as z:
        nombres = sorted(n for n in z.namelist() if n.lower().endswith('.atom'))
        for i, nombre in enumerate(nombres, 1):
            try:
                root = ET.fromstring(z.read(nombre))
            except ET.ParseError as err:
                print(f'  {nombre}: no se pudo leer ({err}), se salta')
                continue
            for entry in root.findall('atom:entry', NS):
                entradas += 1
                # Una licitacion sale varias veces en el mes (cada vez que se actualiza)
                clave = entry.findtext('atom:id', default='', namespaces=NS)
                if clave in vistos:
                    continue
                antes = len(encontrados)
                procesar_entrada(entry, antiguo, encontrados, 100000, args.verbose,
                                 downloads_ok=not args.no_descargar)
                if len(encontrados) > antes:
                    vistos.add(clave)
            if i % 20 == 0:
                print(f'  {i} de {len(nombres)} partes del mes revisadas, {len(encontrados)} con BC3')
    # resumen propio del mes; procesar_entrada tambien ha ido dejando resumen.json
    with open(os.path.join(OUT_DIR, f'resumen-{mes}.json'), 'w', encoding='utf-8') as f:
        json.dump(encontrados, f, ensure_ascii=False, indent=2)
    print(f'Mes {mes}: {entradas} anuncios revisados, {len(encontrados)} licitaciones con BC3.')
    print(f'Resumen del mes: {os.path.join(OUT_DIR, f"resumen-{mes}.json")}')


def guardar_resumen(encontrados):
    """Se guarda tras cada licitacion encontrada: si la busqueda se corta, no se pierden las fichas."""
    os.makedirs(OUT_DIR, exist_ok=True)
    temporal = os.path.join(OUT_DIR, 'resumen.json.tmp')
    with open(temporal, 'w', encoding='utf-8') as f:
        json.dump(encontrados, f, ensure_ascii=False, indent=2)
    os.replace(temporal, os.path.join(OUT_DIR, 'resumen.json'))


def main():
    ap = argparse.ArgumentParser(
        description='Busca y descarga bancos de precios BC3 adjuntos en licitaciones de PLACSP.'
    )
    ap.add_argument('--dias', type=int, default=30,
                     help='Solo licitaciones actualizadas en los ultimos N dias (por defecto 30).')
    ap.add_argument('--max-expedientes', type=int, default=None,
                     help='Maximo de licitaciones con BC3 a recoger (por defecto 20; sin tope si se dan fechas).')
    ap.add_argument('--desde', help='Fecha inicial, p. ej. 01/11/2026 (en lugar de --dias).')
    ap.add_argument('--hasta', help='Fecha final, p. ej. 15/11/2026 (por defecto hoy).')
    ap.add_argument('--rango', help='Las dos juntas: "01/11/2026 15/11/2026". Vacio o un numero = ultimos dias.')
    ap.add_argument('--desde-ultima', action='store_true',
                     help='Empieza donde termino la ultima busqueda completa (anotada en ultima-busqueda.txt '
                          'de la carpeta de salida). Si no hay ninguna anotada, busca los ultimos --dias.')
    ap.add_argument('--verbose', action='store_true', help='Muestra el progreso pagina a pagina.')
    ap.add_argument('--no-descargar', action='store_true',
                     help='Solo lista lo encontrado, sin descargar los archivos .bc3.')
    ap.add_argument('--salida', default=SALIDA_DEFECTO,
                     help='Carpeta donde se guardan los BC3 y resumen.json (por defecto datos-licitaciones/descargas).')
    ap.add_argument('--mes', help='Busca un mes entero en el archivo mensual de la Plataforma, p. ej. 2026-01 '
                                  '(sirve para meses pasados, que ya no estan en el listado en directo).')
    args = ap.parse_args()
    global OUT_DIR
    OUT_DIR = args.salida
    print(f'Las licitaciones se guardan en: {os.path.abspath(OUT_DIR)}')

    if args.mes:
        mes = re.sub(r'[^0-9]', '', args.mes)
        if len(mes) != 6:
            sys.exit('Escribe el mes asi: 2026-01')
        buscar_mes(mes, args)
        return

    marca_ultima = os.path.join(OUT_DIR, 'ultima-busqueda.txt')
    if args.desde_ultima and not args.desde and os.path.exists(marca_ultima):
        args.desde = open(marca_ultima, encoding='utf-8').read().strip()
        print(f'Ultima busqueda completa: {args.desde}. Se busca desde ese dia.')

    if args.rango:
        partes = re.findall(r'[0-9][0-9/-]*', args.rango)
        if len(partes) == 1 and partes[0].isdigit():
            args.dias = int(partes[0])
        elif partes:
            args.desde = partes[0]
            args.hasta = partes[1] if len(partes) > 1 else args.hasta
    desde = leer_fecha(args.desde) if args.desde else None
    hasta = leer_fecha(args.hasta) if args.hasta else None
    if desde and hasta and desde > hasta:
        desde, hasta = hasta, desde
    if desde:
        cutoff = datetime(desde.year, desde.month, desde.day).astimezone()
    else:
        cutoff = datetime.now(timezone.utc) - timedelta(days=args.dias)
        if hasta:
            cutoff = datetime(hasta.year, hasta.month, hasta.day).astimezone() - timedelta(days=args.dias)
    por_fechas = bool(desde or hasta)
    tope = args.max_expedientes or (100000 if por_fechas else 20)
    max_paginas = 3000 if por_fechas else MAX_PAGINAS
    print(f'Buscando licitaciones con BC3 del {cutoff.date()} al {hasta or "dia de hoy"}'
          + ('' if tope >= 100000 else f', hasta {tope} expedientes') + '...')

    encontrados = []
    url = FEED_ROOT
    pagina = 0
    entradas_vistas = 0

    ultima_fecha = None
    completo = False
    while url and pagina < max_paginas and len(encontrados) < tope:
        pagina += 1
        log(f'[pagina {pagina}] llegado hasta {ultima_fecha.date() if ultima_fecha else "hoy"}', args.verbose,
            force=por_fechas and pagina % 20 == 0)
        raw = None
        for intento in range(1, 5):
            try:
                raw = fetch(url)
            except (urllib.error.URLError, TimeoutError) as err:
                print(f'Fallo de red en la pagina {pagina} ({err}); intento {intento} de 4.')
                raw = None
            # Si la Plataforma nos frena devuelve una pagina "Request Rejected" en vez del XML
            if raw and b'Request Rejected' not in raw[:400]:
                break
            if raw:
                print(f'La Plataforma ha rechazado la pagina {pagina}; intento {intento} de 4.')
            raw = None
            if intento < 4:
                time.sleep(60 * intento)
        if raw is None:
            print(f'No se pudo leer la pagina {pagina}. Se detiene la busqueda aqui.')
            break

        try:
            root = ET.fromstring(raw)
        except ET.ParseError as err:
            print(f'ERROR: no se pudo parsear XML en la pagina {pagina}: {err}')
            break

        entries = root.findall('atom:entry', NS)
        if not entries:
            log('  (pagina sin entradas, fin del feed)', args.verbose)
            break

        parar = False
        for entry in entries:
            entradas_vistas += 1
            estado, fecha = procesar_entrada(
                entry, cutoff, encontrados, tope, args.verbose,
                downloads_ok=not args.no_descargar, hasta=hasta,
            )
            ultima_fecha = fecha or ultima_fecha
            if estado == 'fuera_de_rango':
                completo = True
                parar = True
                break
            if estado == 'limite_alcanzado':
                parar = True
                break

        if parar:
            break

        next_link = None
        for link in root.findall('atom:link', NS):
            if link.get('rel') == 'next':
                next_link = link.get('href')
                break
        url = next_link
        time.sleep(0.2)  # cortesia con el servidor

    print()
    if not completo:
        print('AVISO: la busqueda no llego a la fecha inicial'
              + (f' (se quedo en el {ultima_fecha.date()})' if ultima_fecha else '') + '.')
    print(f'Paginas recorridas: {pagina} | Licitaciones vistas: {entradas_vistas} | '
          f'Con BC3: {len(encontrados)}')

    # Solo se anota si se llego a la fecha inicial: si la busqueda se corto (red, bloqueo de la
    # Plataforma), la siguiente vuelve a empezar desde el mismo dia y no se pierde nada.
    if completo and not hasta:
        os.makedirs(OUT_DIR, exist_ok=True)
        with open(marca_ultima, 'w', encoding='utf-8') as f:
            f.write(datetime.now().strftime('%d/%m/%Y'))

    if encontrados:
        guardar_resumen(encontrados)
        print(f'Resumen guardado en: {os.path.join(OUT_DIR, "resumen.json")}')
        print()
        print(f'{"Expediente":<20} {"Importe":>14}  Órgano / Título')
        print('-' * 90)
        for item in encontrados:
            print(f'{item["expediente"]:<20} {item["importe"]:>14}  '
                  f'{item["organo"][:35]} / {item["titulo"][:40]}')
    else:
        print('No se ha encontrado ninguna licitación con BC3 adjunto en ese rango. '
              'Prueba a aumentar --dias.')


if __name__ == '__main__':
    sys.exit(main())
