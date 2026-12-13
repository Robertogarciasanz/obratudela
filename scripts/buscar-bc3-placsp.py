#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Busca licitaciones publicas en la Plataforma de Contratacion del Sector
Publico (PLACSP) que lleven adjunto un banco de precios en formato BC3
(FIEBDC-3) -- p.ej. el "cuadro de precios" o "presupuesto" de un proyecto
de obra civil -- y los descarga.

PLACSP es la plataforma unica de contratacion de la Administracion General
del Estado y, via "perfiles de contratante" o el mecanismo de agregacion,
de la practica totalidad de comunidades autonomas, diputaciones y
ayuntamientos de Espana (hay unas pocas CCAA -p.ej. Catalunya, Euskadi- con
plataforma propia e independiente que NO se agrega aqui; si hace falta
cubrirlas tambien, son conectores aparte, no vale este mismo feed).

Fuente de datos, de mas reciente a mas antigua:
  - Feed ATOM en vivo (licitacionesPerfilesContratanteCompleto v3), publico
    y sin autenticacion: lo mas reciente, paginado.
  - ZIP mensual (licitacionesPerfilesContratanteCompleto3_AAAAMM.zip): el
    mes en curso y los ya cerrados del propio anio.
  - ZIP anual (licitacionesPerfilesContratanteCompleto3_AAAA.zip): anios ya
    cerrados completos. [sin confirmar en vivo -- ver aviso en --anio]
No es una API de busqueda por palabra clave: se recorren las licitaciones
una a una y se mira si alguno de sus documentos adjuntos es un BC3 (por
extension del nombre o por su tipo de documento declarado).

Uso:
  python scripts/buscar-bc3-placsp.py                        # ultimos 30 dias, feed en vivo
  python scripts/buscar-bc3-placsp.py --verbose
  python scripts/buscar-bc3-placsp.py --dias 15 --max-expedientes 50 --verbose
  python scripts/buscar-bc3-placsp.py --mes 2026-01           # un mes concreto (archivo mensual)
  python scripts/buscar-bc3-placsp.py --anio 2022             # un anio cerrado (archivo anual)
  python scripts/buscar-bc3-placsp.py --todos                 # barrido historico completo (tarda)
  python scripts/buscar-bc3-placsp.py --desde-ultima           # desde donde se quedo la ultima vez
  python scripts/buscar-bc3-placsp.py --pendientes             # reintenta los BC3 que la Plataforma rechazo
  python scripts/buscar-bc3-placsp.py --continuar              # sigue el feed en la pagina donde se corto

Para no enfadar a la Plataforma (tiene un cortafuegos que corta a quien pide
demasiado rapido): hay una pausa entre peticiones (--pausa, 3 s por defecto);
si rechaza una peticion se espera 5, 10 y 20 minutos antes de rendirse; los BC3
que no se pudieron bajar quedan en pendientes.json y la pagina del feed donde se
corto en continuar.json, para seguir otro dia sin repetir nada. Con
--desde-ultima, los meses ya cerrados se leen del ZIP mensual (una sola descarga)
en vez de pagina a pagina.

Los BC3 encontrados se guardan en datos-licitaciones/descargas/ (dentro de
la carpeta de la web, pero no versionado ni publicado) junto con un resumen
en datos-licitaciones/descargas/resumen*.json (uno por busqueda en vivo,
uno por mes, uno por anio). Luego se ordenan con
scripts/generar-licitaciones.py, que lee todos los resumen*.json.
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
import zipfile
from datetime import datetime, timedelta, timezone

FEED_ROOT = (
    'https://contrataciondelestado.es/sindicacion/sindicacion_643/'
    'licitacionesPerfilesContratanteCompleto3.atom'
)
RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # carpeta de la web
SALIDA_DEFECTO = os.path.join(RAIZ, 'datos-licitaciones', 'descargas')
OUT_DIR = SALIDA_DEFECTO
MAX_PAGINAS = 400  # tope de seguridad para no recorrer el feed indefinidamente
PRIMER_ANIO_HISTORICO = 2016  # primeros archivos publicados por la Plataforma
USER_AGENT = 'Mozilla/5.0 (compatible; ObraTudela-BuscadorBC3/1.0)'

NS = {
    'atom': 'http://www.w3.org/2005/Atom',
    'cbc': 'urn:dgpe:names:draft:codice:schema:xsd:CommonBasicComponents-2',
    'cac': 'urn:dgpe:names:draft:codice:schema:xsd:CommonAggregateComponents-2',
}


class ZipNoDisponible(Exception):
    """El ZIP mensual/anual no existe todavia o la Plataforma no lo ha servido."""


def log(msg, verbose, force=False):
    if verbose or force:
        print(msg)


PAUSA = 3.0            # segundos minimos entre dos peticiones a la Plataforma (--pausa)
ESPERAS_BLOQUEO = (5, 10, 20)   # minutos de espera si la Plataforma rechaza una peticion
_ultima_peticion = 0.0


class Bloqueado(Exception):
    """La Plataforma sigue rechazando las peticiones tras todas las esperas."""


def rechazado(data):
    """La Plataforma, cuando frena, devuelve una pagina HTML de su cortafuegos en vez del archivo."""
    cabeza = (data or b'')[:2000]
    return (b'Request Rejected' in cabeza or b'Web Application Firewall' in cabeza
            or b'violation of policy' in cabeza)


def fetch(url, timeout=30):
    """Una peticion, respetando la pausa minima con la anterior."""
    global _ultima_peticion
    espera = _ultima_peticion + PAUSA - time.monotonic()
    if espera > 0:
        time.sleep(espera)
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()
    finally:
        _ultima_peticion = time.monotonic()


def fetch_paciente(url, timeout=30):
    """Como fetch, pero si la Plataforma rechaza o corta la conexion espera 5, 10 y 20 minutos
    antes de volver a pedir. Si sigue sin dejar, lanza Bloqueado (no se insiste mas)."""
    for intento, minutos in enumerate((0,) + ESPERAS_BLOQUEO):
        if minutos:
            print(f'  La Plataforma no deja pasar; se espera {minutos} min antes de reintentar '
                  f'({intento} de {len(ESPERAS_BLOQUEO)}).')
            time.sleep(minutos * 60)
        try:
            data = fetch(url, timeout)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as err:
            print(f'  Fallo de conexion: {err}')
            continue
        if not rechazado(data):
            return data
    raise Bloqueado(url)


def es_bc3(data):
    """Un BC3 de verdad empieza por un registro "~"; la Plataforma a veces devuelve una pagina de error."""
    return data.lstrip(b'\xef\xbb\xbf \t\r\n').startswith(b'~')


def descargar_bc3(url):
    """Descarga el BC3 con paciencia. None si la Plataforma devuelve otra cosa que no es un BC3."""
    data = fetch_paciente(url, timeout=60)
    return data if es_bc3(data) else None


def _ruta_pendientes():
    return os.path.join(OUT_DIR, 'pendientes.json')


def leer_pendientes():
    try:
        with open(_ruta_pendientes(), encoding='utf-8') as f:
            return json.load(f)
    except (OSError, ValueError):
        return []


def guardar_pendientes(lista):
    os.makedirs(OUT_DIR, exist_ok=True)
    if not lista:
        if os.path.exists(_ruta_pendientes()):
            os.remove(_ruta_pendientes())
        return
    with open(_ruta_pendientes(), 'w', encoding='utf-8') as f:
        json.dump(lista, f, ensure_ascii=False, indent=2)


def anotar_pendiente(destino, url, expediente):
    lista = [p for p in leer_pendientes() if p['destino'] != destino]
    lista.append({'destino': destino, 'url': url, 'expediente': expediente})
    guardar_pendientes(lista)


def reintentar_pendientes():
    """--pendientes: vuelve a pedir los BC3 que la Plataforma rechazo en busquedas anteriores."""
    lista = leer_pendientes()
    print(f'BC3 pendientes: {len(lista)}')
    quedan = []
    for i, p in enumerate(lista):
        if os.path.exists(p['destino']):
            continue
        try:
            data = descargar_bc3(p['url'])
        except Bloqueado:
            print('La Plataforma sigue bloqueando. Se deja para otro dia.')
            quedan.extend(lista[i:])
            break
        if data is None:
            print(f'  {p["expediente"]}: no es un BC3, se descarta')
            continue
        with open(p['destino'], 'wb') as f:
            f.write(data)
        print(f'  descargado: {p["destino"]} ({len(data)/1024:.0f} KB)')
    guardar_pendientes(quedan)
    print(f'Quedan pendientes: {len(quedan)}')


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


def documentos_bc3_de(entry):
    """Busca, en cualquier profundidad del entry y bajo cualquier *DocumentReference
    (AdditionalDocumentReference, TechnicalDocumentReference, LegalDocumentReference,
    o cualquier otra que use la Plataforma), los documentos que sean un BC3: por
    extension del nombre declarado o, si no la tiene, por su tipo de documento."""
    ns = NS
    bc3_docs = []
    vistos_url = set()
    for doc_ref in entry.iter():
        tag_local = doc_ref.tag.rsplit('}', 1)[-1]
        if not tag_local.endswith('DocumentReference'):
            continue
        doc_id = doc_ref.findtext('cbc:ID', default='', namespaces=ns)
        tipo = (doc_ref.findtext('cbc:DocumentType', default='', namespaces=ns)
                or doc_ref.findtext('cbc:DocumentTypeCode', default='', namespaces=ns) or '')
        if not (doc_id.lower().endswith('.bc3') or 'bc3' in tipo.lower()):
            continue
        uri = doc_ref.findtext(
            'cac:Attachment/cac:ExternalReference/cbc:URI', default='', namespaces=ns
        )
        if uri and uri not in vistos_url:
            vistos_url.add(uri)
            bc3_docs.append({'nombre': doc_id or tipo or 'documento.bc3', 'url': uri})
    return bc3_docs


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

    bc3_docs = documentos_bc3_de(entry)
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
            except Bloqueado:
                anotar_pendiente(destino, doc['url'], expediente)
                log(f'     PENDIENTE {doc["nombre"]}: la Plataforma bloquea; queda en pendientes.json',
                    verbose, force=True)
                continue
            if data is None:
                log(f'     RECHAZADO {doc["nombre"]}: la Plataforma no devolvio un BC3; no se guarda', verbose, force=True)
                continue
            with open(destino, 'wb') as f:
                f.write(data)
            archivos_guardados.append(destino)
            log(f'     descargado: {destino} ({len(data)/1024:.0f} KB)', verbose, force=True)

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


def _ruta_continuar():
    return os.path.join(OUT_DIR, 'continuar.json')


def buscar_en_vivo(cutoff, hasta, tope, max_paginas, args, url_inicial=None):
    """Recorre el feed en vivo (paginado) desde hoy hacia atras hasta `cutoff`,
    devolviendo las licitaciones con BC3 adjunto. Para cuando llega a `cutoff`,
    al llenar `tope`, o cuando la Plataforma deja de responder."""
    encontrados = []
    url = url_inicial or FEED_ROOT
    pagina = 0
    entradas_vistas = 0
    ultima_fecha = None
    completo = False

    while url and pagina < max_paginas and len(encontrados) < tope:
        pagina += 1
        log(f'[pagina {pagina}] llegado hasta {ultima_fecha.date() if ultima_fecha else "hoy"}',
            args.verbose, force=(pagina % 20 == 0))
        try:
            raw = fetch_paciente(url)
        except Bloqueado:
            # Se apunta donde se quedo para seguir otro dia con --continuar
            os.makedirs(OUT_DIR, exist_ok=True)
            with open(_ruta_continuar(), 'w', encoding='utf-8') as f:
                json.dump({'url': url, 'desde': cutoff.isoformat(),
                           'hasta': hasta.isoformat() if hasta else None}, f)
            print(f'La Plataforma sigue bloqueando en la pagina {pagina}. Se para aqui; '
                  f'otro dia sigue con --continuar.')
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

    return encontrados, entradas_vistas, pagina, completo, ultima_fecha


def url_mes(mes):
    """ZIP mensual de la Plataforma: licitacionesPerfilesContratanteCompleto3_AAAAMM.zip"""
    return FEED_ROOT.replace('.atom', f'_{mes}.zip')


def url_anio(anio):
    """ZIP anual de la Plataforma (anios ya cerrados): licitacionesPerfilesContratanteCompleto3_AAAA.zip.
    Mismo patron que el ZIP mensual, un nivel mas arriba -- no confirmado en vivo, ver --anio."""
    return FEED_ROOT.replace('.atom', f'_{anio}.zip')


def _descargar_zip(url, ruta_zip):
    """Descarga un ZIP de la Plataforma a ruta_zip si no hay ya uno valido en disco."""
    if os.path.exists(ruta_zip) and zipfile.is_zipfile(ruta_zip):
        return
    os.makedirs(os.path.dirname(ruta_zip), exist_ok=True)
    print(f'Descargando {os.path.basename(ruta_zip)} de la Plataforma (puede tardar)...')
    time.sleep(PAUSA)
    req = urllib.request.Request(url, headers={'User-Agent': USER_AGENT})
    temporal = ruta_zip + '.part'
    try:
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
    except (urllib.error.URLError, TimeoutError) as err:
        if os.path.exists(temporal):
            os.remove(temporal)
        raise ZipNoDisponible(f'no se pudo descargar ({err})') from err
    if not zipfile.is_zipfile(temporal):
        os.remove(temporal)
        raise ZipNoDisponible('la Plataforma no ha devuelto un ZIP (quiza aun no esta publicado)')
    os.replace(temporal, ruta_zip)


def _procesar_zip(ruta_zip, etiqueta, args):
    """Recorre todos los .atom dentro de un ZIP (mensual o anual) y devuelve lo encontrado."""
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
                # Una licitacion sale varias veces en el periodo (cada vez que se actualiza)
                clave = entry.findtext('atom:id', default='', namespaces=NS)
                if clave in vistos:
                    continue
                antes = len(encontrados)
                procesar_entrada(entry, antiguo, encontrados, 100000, args.verbose,
                                  downloads_ok=not args.no_descargar)
                if len(encontrados) > antes:
                    vistos.add(clave)
            if i % 20 == 0:
                print(f'  {i} de {len(nombres)} partes de {etiqueta} revisadas, {len(encontrados)} con BC3')
    return encontrados, entradas


def buscar_mes(mes, args):
    """Busca un mes entero (p. ej. 202601) en el ZIP mensual de la Plataforma.

    El listado en directo (.atom) solo llega a lo reciente; los meses anteriores
    del propio anio la Plataforma los publica en un ZIP por mes con todos sus
    .atom. El resumen del mes queda en resumen-AAAAMM.json (generar-licitaciones.py
    lee todos los resumen*.json). Lanza ZipNoDisponible si el mes aun no esta publicado.
    """
    carpeta_zip = os.path.join(OUT_DIR, 'placsp-meses')
    ruta_zip = os.path.join(carpeta_zip, f'{mes}.zip')
    _descargar_zip(url_mes(mes), ruta_zip)
    print(f'Archivo del mes: {ruta_zip} ({os.path.getsize(ruta_zip) // 2**20} MB)')
    encontrados, entradas = _procesar_zip(ruta_zip, f'mes {mes}', args)
    with open(os.path.join(OUT_DIR, f'resumen-{mes}.json'), 'w', encoding='utf-8') as f:
        json.dump(encontrados, f, ensure_ascii=False, indent=2)
    print(f'Mes {mes}: {entradas} anuncios revisados, {len(encontrados)} licitaciones con BC3.')
    print(f'Resumen del mes: {os.path.join(OUT_DIR, f"resumen-{mes}.json")}')
    return encontrados


def buscar_anio(anio, args):
    """Busca un anio completo YA CERRADO en el ZIP anual de la Plataforma.

    AVISO: a diferencia de buscar_mes (comprobado en vivo), esta funcion asume
    que el ZIP anual sigue el mismo patron de nombre que el mensual un nivel
    mas arriba (_AAAA.zip en vez de _AAAAMM.zip). No se ha podido confirmar
    contra el sitio real. Si la Plataforma no lo publica asi, lanza
    ZipNoDisponible y el barrido completo (--todos) sigue con el siguiente
    periodo sin detenerse -- no se pierde nada, solo faltaria ese anio.
    """
    carpeta_zip = os.path.join(OUT_DIR, 'placsp-anios')
    ruta_zip = os.path.join(carpeta_zip, f'{anio}.zip')
    _descargar_zip(url_anio(anio), ruta_zip)
    print(f'Archivo del anio: {ruta_zip} ({os.path.getsize(ruta_zip) // 2**20} MB)')
    encontrados, entradas = _procesar_zip(ruta_zip, f'anio {anio}', args)
    with open(os.path.join(OUT_DIR, f'resumen-{anio}.json'), 'w', encoding='utf-8') as f:
        json.dump(encontrados, f, ensure_ascii=False, indent=2)
    print(f'Anio {anio}: {entradas} anuncios revisados, {len(encontrados)} licitaciones con BC3.')
    print(f'Resumen del anio: {os.path.join(OUT_DIR, f"resumen-{anio}.json")}')
    return encontrados


def barrido_completo(args):
    """--todos: recorre toda la historia publicada por la Plataforma -- anios
    cerrados (archivo anual) desde --desde-anio, luego mes a mes el anio en
    curso (archivo mensual), y por ultimo el feed en vivo para lo que aun no
    este en ningun archivo. Si falta algun periodo (no publicado, error de
    red...) lo avisa y sigue con el siguiente -- no se detiene a mitad de un
    barrido de anios por un solo fallo."""
    hoy = datetime.now()
    fallos = []
    total = 0

    for anio in range(args.desde_anio, hoy.year):
        print(f'\n=== Anio {anio} ===')
        try:
            total += len(buscar_anio(str(anio), args))
        except ZipNoDisponible as err:
            print(f'  AVISO: anio {anio} no disponible ({err}). Se sigue con el siguiente periodo.')
            fallos.append(str(anio))

    for mes_num in range(1, hoy.month + 1):
        mes = f'{hoy.year}{mes_num:02d}'
        print(f'\n=== Mes {mes} ===')
        try:
            total += len(buscar_mes(mes, args))
        except ZipNoDisponible as err:
            print(f'  AVISO: mes {mes} no disponible ({err}). Se sigue con el siguiente periodo.')
            fallos.append(mes)

    print('\n=== Ultimos dias (feed en vivo, lo que aun no esta en ningun archivo mensual) ===')
    cutoff = datetime(hoy.year, hoy.month, 1, tzinfo=timezone.utc)
    encontrados_vivo, _, _, _, _ = buscar_en_vivo(cutoff, None, 100000, 3000, args)
    total += len(encontrados_vivo)

    print(f'\nBarrido completo: {total} licitaciones con BC3 encontradas en total '
          f'(repartidas en resumen-AAAA.json / resumen-AAAAMM.json / resumen.json dentro de {OUT_DIR}).')
    if fallos:
        print(f'No se pudieron comprobar estos periodos (puede que aun no esten publicados '
              f'o que el ZIP anual no siga el mismo patron): {", ".join(fallos)}.')
        print('Reintentalos mas tarde con --anio AAAA o --mes AAAAMM.')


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
    ap.add_argument('--mes', help='Busca un mes entero en el archivo mensual de la Plataforma, p. ej. 2026-01 '
                                  '(sirve para meses pasados del anio en curso, que ya no estan en el feed en vivo).')
    ap.add_argument('--anio', help='Busca un anio completo YA CERRADO en el archivo anual de la Plataforma, '
                                    'p. ej. 2022. Sin confirmar en vivo -- ver docstring de buscar_anio().')
    ap.add_argument('--todos', action='store_true',
                     help='Barrido historico COMPLETO: todos los anios cerrados desde --desde-anio + todos los '
                          'meses del anio en curso + el feed en vivo. Tarda mucho y descarga muchos megas; '
                          'pensado para dejarlo correr una vez y a partir de ahi usar --desde-ultima.')
    ap.add_argument('--desde-anio', type=int, default=PRIMER_ANIO_HISTORICO,
                     help=f'Primer anio del barrido con --todos (por defecto {PRIMER_ANIO_HISTORICO}).')
    ap.add_argument('--verbose', action='store_true', help='Muestra el progreso pagina a pagina.')
    ap.add_argument('--no-descargar', action='store_true',
                     help='Solo lista lo encontrado, sin descargar los archivos .bc3.')
    ap.add_argument('--pausa', type=float, default=3.0,
                     help='Segundos minimos entre peticiones a la Plataforma (por defecto 3).')
    ap.add_argument('--pendientes', action='store_true',
                     help='Solo reintenta los BC3 que quedaron en pendientes.json.')
    ap.add_argument('--continuar', action='store_true',
                     help='Sigue el feed en la pagina donde se corto la ultima vez (continuar.json).')
    ap.add_argument('--salida', default=SALIDA_DEFECTO,
                     help='Carpeta donde se guardan los BC3 y resumen.json (por defecto datos-licitaciones/descargas).')
    args = ap.parse_args()
    global OUT_DIR, PAUSA
    OUT_DIR = args.salida
    PAUSA = max(1.0, args.pausa)
    print(f'Las licitaciones se guardan en: {os.path.abspath(OUT_DIR)}')

    if args.pendientes:
        reintentar_pendientes()
        return

    if args.todos:
        barrido_completo(args)
        return

    if args.anio:
        anio = re.sub(r'[^0-9]', '', args.anio)
        if len(anio) != 4:
            sys.exit('Escribe el anio asi: 2022')
        try:
            buscar_anio(anio, args)
        except ZipNoDisponible as err:
            sys.exit(f'Anio {anio}: {err}')
        return

    if args.mes:
        mes = re.sub(r'[^0-9]', '', args.mes)
        if len(mes) != 6:
            sys.exit('Escribe el mes asi: 2026-01')
        try:
            buscar_mes(mes, args)
        except ZipNoDisponible as err:
            sys.exit(f'Mes {mes}: {err}')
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

    url_inicial = None
    if args.continuar and os.path.exists(_ruta_continuar()):
        with open(_ruta_continuar(), encoding='utf-8') as f:
            estado = json.load(f)
        url_inicial = estado['url']
        cutoff = datetime.fromisoformat(estado['desde'])
        print(f'Se sigue donde se corto la ultima vez (hasta el {cutoff.date()}).')
    elif args.desde_ultima and not hasta:
        # Meses ya cerrados: un solo ZIP por mes en vez de cientos de paginas del feed
        hoy = datetime.now()
        inicio_mes = datetime(hoy.year, hoy.month, 1).astimezone()
        if cutoff < inicio_mes:
            m = datetime(cutoff.year, cutoff.month, 1)
            while m < datetime(hoy.year, hoy.month, 1):
                mes = f'{m.year}{m.month:02d}'
                print(f'\n=== Mes {mes} (archivo mensual) ===')
                try:
                    buscar_mes(mes, args)
                except ZipNoDisponible as err:
                    print(f'  Mes {mes} no disponible ({err}); se busca en el feed en vivo.')
                    break
                m = datetime(m.year + (m.month == 12), m.month % 12 + 1, 1)
            else:
                cutoff = inicio_mes

    encontrados, entradas_vistas, pagina, completo, ultima_fecha = buscar_en_vivo(
        cutoff, hasta, tope, max_paginas, args, url_inicial)
    if completo and os.path.exists(_ruta_continuar()):
        os.remove(_ruta_continuar())

    print()
    if not completo:
        print('AVISO: la busqueda no llego a la fecha inicial'
              + (f' (se quedo en el {ultima_fecha.date()})' if ultima_fecha else '') + '.')
    print(f'Paginas recorridas: {pagina} | Licitaciones vistas: {entradas_vistas} | '
          f'Con BC3: {len(encontrados)}')

    # Solo se anota si se llego a la fecha inicial: si la busqueda se corto (red, bloqueo de la
    # Plataforma), la siguiente vuelve a empezar desde el mismo dia y no se pierde nada.
    if completo and not hasta and not url_inicial:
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
