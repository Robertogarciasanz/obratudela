    // ── SISTEMA DE DIÁLOGOS ──
    function _dlg(msg, hasInput, hasCancel, placeholder) {
        return new Promise(function(resolve) {
            document.getElementById('dlgMsg').textContent = msg;
            var inp = document.getElementById('dlgInp');
            var cancelBtn = document.getElementById('dlgCancel');
            inp.style.display = hasInput ? '' : 'none';
            cancelBtn.style.display = hasCancel ? '' : 'none';
            if (hasInput) { inp.value = ''; inp.placeholder = placeholder || ''; }
            document.getElementById('dlgOverlay').style.display = 'flex';
            if (hasInput) setTimeout(function() { inp.focus(); }, 50);

            function ok() {
                document.getElementById('dlgOverlay').style.display = 'none';
                resolve(hasInput ? (inp.value.trim() || null) : true);
            }
            function cancel() {
                document.getElementById('dlgOverlay').style.display = 'none';
                resolve(hasInput ? null : false);
            }
            document.getElementById('dlgOk').onclick = ok;
            cancelBtn.onclick = cancel;
            if (hasInput) {
                inp.onkeydown = function(e) {
                    if (e.key === 'Enter') ok();
                    if (e.key === 'Escape') cancel();
                };
            }
        });
    }
    var dlgAlert   = function(msg)            { return _dlg(msg, false, false, ''); };
    var dlgConfirm = function(msg)            { return _dlg(msg, false, true,  ''); };
    var dlgPrompt  = function(msg, hint)      { return _dlg(msg, true,  true,  hint || ''); };
    // Pregunta sí/no con el texto que se quiera en el botón de aceptar
    var dlgElegir  = function(msg, okTxt) {
        var ok = document.getElementById('dlgOk'), antes = ok.textContent;
        var ov = document.getElementById('dlgOverlay');
        ok.textContent = okTxt;
        ov.classList.add('dialog-tarjeta');
        return _dlg(msg, false, true, '').then(function(r) { ok.textContent = antes; ov.classList.remove('dialog-tarjeta'); return r; });
    };

    // ── MAPA ──
    var map = L.map('map', { maxZoom: 22 }).setView([40, -3], 5);
    L.tileLayer('https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}', { maxZoom: 22, maxNativeZoom: 20 }).addTo(map);
    // Si el hueco del mapa cambia de tamaño (en el móvil pasa al salir los textos de abajo), se vuelve a medir
    if (window.ResizeObserver) new ResizeObserver(function() { map.invalidateSize(); }).observe(document.getElementById('map'));

    // Capa opcional del Catastro (límites de parcela y referencias) para superponer al satélite
    var capaCatastro = L.tileLayer.wms('https://ovc.catastro.meh.es/Cartografia/WMS/ServidorWMS.aspx', {
        layers: 'Catastro', format: 'image/png', transparent: true, version: '1.1.1',
        maxZoom: 22, attribution: '© Dirección General del Catastro'
    });
    L.control.layers(null, { '🗺️ Catastro (parcelas)': capaCatastro }, { collapsed: true, position: 'topright' }).addTo(map);

    var marcadores = [], poligono = null;
    var seguirActivo = false, watchId = null;
    var marcadorGPS = null, circuloGPS = null, gpsCongelado = false;
    // Si el usuario mueve el mapa con el dedo, deja de recentrarse en el GPS
    // (para poder ir a una parcela lejana); el punto azul se sigue actualizando.
    var centrarEnGPS = true;

    // Botón flotante «Volver a mi posición» (solo visible si el mapa va libre)
    var ControlCentrar = L.Control.extend({
        options: { position: 'bottomright' },
        onAdd: function() {
            var b = L.DomUtil.create('button', 'btn-centrar');
            b.type = 'button';
            b.id = 'btnCentrar';
            b.innerHTML = '📍 Volver a mi posición';
            b.style.display = 'none';
            L.DomEvent.disableClickPropagation(b);
            L.DomEvent.on(b, 'click', recentrar);
            return b;
        }
    });
    map.addControl(new ControlCentrar());

    function actualizarBotones() {
        var libre = seguirActivo && !centrarEnGPS;
        var bc = document.getElementById('btnCentrar');
        if (bc) bc.style.display = libre ? 'block' : 'none';
        var bs = document.getElementById('btnSeguir');
        if (!bs) return;
        if (!seguirActivo) bs.innerText = '📍 DÓNDE ESTOY';
        else bs.innerText = libre ? '📍 VOLVER A MÍ' : '📍 UBICACIÓN ACTIVA';
    }

    // El usuario arrastra el mapa: modo libre
    map.on('dragstart', function() { pasarALibre(); });

    // Zoom a mano (pellizco con dos dedos, rueda del ratón, doble toque o botones +/−): también modo libre
    function pasarALibre() {
        if (seguirActivo && centrarEnGPS) {
            centrarEnGPS = false;
            actualizarBotones();
        }
    }
    var contMapa = map.getContainer();
    contMapa.addEventListener('touchstart', function(e) { if (e.touches.length > 1) pasarALibre(); }, { passive: true });
    contMapa.addEventListener('wheel', pasarALibre, { passive: true });
    contMapa.addEventListener('dblclick', pasarALibre);
    var zoomBtns = contMapa.querySelector('.leaflet-control-zoom');
    if (zoomBtns) zoomBtns.addEventListener('click', pasarALibre);

    function recentrar() {
        centrarEnGPS = true;
        actualizarBotones();
        if (marcadorGPS) map.setView(marcadorGPS.getLatLng(), Math.max(map.getZoom(), 19));
    }
    var modoCatastro = false, refCatastral = null, areaCatastral = null, fichaCat = null;

    // Olvida la parcela catastral cargada (al mover/añadir/borrar puntos o reiniciar)
    function olvidarCatastro() {
        refCatastral = null; areaCatastral = null; fichaCat = null;
        var f = document.getElementById('fichaCatastro');
        if (f) { f.style.display = 'none'; f.innerHTML = ''; }
    }

    // Aviso grande sobre el mapa (vacío = ocultar)
    function aviso(msg) {
        var el = document.getElementById('avisoMapa');
        el.innerText = msg || '';
        el.style.display = msg ? 'block' : 'none';
    }

    map.on('click', function(e) {
        if (modoCatastro) { buscarCatastro(e.latlng); return; }
        if (map.hasLayer(capaCatastro) && map.getZoom() >= 16) { consultarParcelaEnMapa(e.latlng); return; }
        nuevoMarcador(e.latlng.lat, e.latlng.lng, "Mapa");
    });

    // ── 4 ESQUINAS DE PARTIDA ──
    // Al acercarse a una zona sin puntos, se ponen 4 esquinas en cuadrado en el centro
    // del mapa para que la gente solo tenga que arrastrarlas hasta su parcela.
    var timerAvisoEsquinas = null;
    // Con "desde" (la posición GPS), esa es la esquina A y se añaden 3 más: 4 en total.
    var poniendoEsquinas = false;
    function ponerEsquinas(desde) {
        if (poniendoEsquinas || marcadores.length || modoCatastro || map.getZoom() < 16) return;
        // En el móvil el mapa cambia de tamaño al cargar: se mide de nuevo antes de dibujar
        poniendoEsquinas = true;
        map.invalidateSize({ pan: false });
        poniendoEsquinas = false;
        var c = map.getSize(), lado = Math.min(c.x, c.y) * 0.15;
        var cx = c.x / 2, cy = c.y / 2;
        var pasos = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
        if (desde && desde.lat !== undefined) {
            var a = map.latLngToContainerPoint(desde);
            cx = a.x + lado; cy = a.y + lado;
        }
        pasos.forEach(function(d) {
            var ll = map.containerPointToLatLng([cx + d[0] * lado, cy + d[1] * lado]);
            nuevoMarcador(ll.lat, ll.lng, 'Esquina', true);
        });
        if (desde && desde.lat !== undefined) {
            marcadores[0]._fuente = 'Tu posición';
            calcularTodo();
        }
        document.getElementById('status').innerText = 'Mueve las 4 esquinas hasta tu parcela. Pincha en un lado para añadir otra esquina.';
        aviso('✋ Mueve las 4 esquinas hasta tu parcela');
        clearTimeout(timerAvisoEsquinas);
        timerAvisoEsquinas = setTimeout(function() { aviso(''); }, 5000);
    }
    map.on('moveend', ponerEsquinas);

    // ¿Solo están las esquinas de partida, sin que nadie las haya movido?
    function soloEsquinasSinTocar() {
        return marcadores.every(function(m) { return (m._fuente === 'Esquina' || m._fuente === 'Tu posición') && !m._movido; });
    }

    // Lado del polígono más cercano a un punto (para meter ahí la esquina nueva)
    function ladoMasCercano(ll) {
        var q = map.latLngToLayerPoint(ll), mejor = marcadores.length, dMin = Infinity;
        for (var i = 0; i < marcadores.length; i++) {
            var a = map.latLngToLayerPoint(marcadores[i].getLatLng());
            var b = map.latLngToLayerPoint(marcadores[(i + 1) % marcadores.length].getLatLng());
            var d = L.LineUtil.pointToSegmentDistance(q, a, b);
            if (d < dMin) { dMin = d; mejor = i + 1; }
        }
        return mejor;
    }

    function toggleSeguir() {
        // Si el mapa va libre, el primer toque vuelve a centrar en vez de apagar el GPS
        if (seguirActivo && !centrarEnGPS) { recentrar(); return; }
        seguirActivo ? desactivarSeguir() : activarSeguir();
    }

    function activarSeguir() {
        if (!navigator.geolocation) {
            dlgAlert("Tu dispositivo no soporta geolocalización.");
            return;
        }
        seguirActivo = true;
        gpsCongelado = false;
        centrarEnGPS = true;
        document.getElementById('btnSeguir').classList.add('activo');
        actualizarBotones();
        document.getElementById('status').innerText = '📡 Buscando señal GPS…';

        watchId = navigator.geolocation.watchPosition(
            function(pos) {
                var lat = pos.coords.latitude, lon = pos.coords.longitude, acc = pos.coords.accuracy;
                if (!marcadorGPS) {
                    circuloGPS = L.circle([lat, lon], {
                        radius: acc, color: '#2980b9', fillColor: '#3498db',
                        fillOpacity: 0.12, weight: 1, interactive: false
                    }).addTo(map);
                    var iconGPS = L.divIcon({
                        className: '',
                        html: '<div title="Arrastra para ajustar" style="width:22px;height:22px;border-radius:50%;background:#3498db;border:3px solid white;box-shadow:0 0 10px rgba(52,152,219,0.9);cursor:grab;"></div>',
                        iconSize: [22, 22], iconAnchor: [11, 11]
                    });
                    marcadorGPS = L.marker([lat, lon], { icon: iconGPS, draggable: true, zIndexOffset: 1000 }).addTo(map);
                    marcadorGPS.on('click', function(e) { L.DomEvent.stopPropagation(e); });
                    marcadorGPS.on('dragstart', function() {
                        gpsCongelado = true;
                        document.getElementById('status').innerText = '✋ Ajustando posición…';
                    });
                    marcadorGPS.on('dragend', function() {
                        circuloGPS.setLatLng(marcadorGPS.getLatLng());
                        document.getElementById('status').innerText = '📌 Posición ajustada · Pulsa ➕ PUNTO para fijar el vértice';
                    });
                    // Si solo están las 4 esquinas sin tocar, se vuelven a poner alrededor de la ubicación
                    // (la posición cuenta como esquina A)
                    if (centrarEnGPS && soloEsquinasSinTocar()) {
                        marcadores.forEach(function(m) { map.removeLayer(m); });
                        marcadores = [];
                        map.off('moveend', ponerEsquinas); // que no ponga el cuadrado centrado antes
                        map.setView([lat, lon], Math.max(map.getZoom(), 19), { animate: false });
                        map.on('moveend', ponerEsquinas);
                        ponerEsquinas(L.latLng(lat, lon));
                    }
                } else if (!gpsCongelado) {
                    marcadorGPS.setLatLng([lat, lon]);
                    circuloGPS.setLatLng([lat, lon]);
                    circuloGPS.setRadius(acc);
                    // Mapa libre o eligiendo parcela del Catastro: no se recentra para poder moverse
                    if (centrarEnGPS && !modoCatastro) map.setView([lat, lon], Math.max(map.getZoom(), 19));
                }
                if (!gpsCongelado) {
                    document.getElementById('status').innerText = '📡 GPS activo · Precisión: ±' + Math.round(acc) + ' m · Arrastra el punto azul para ajustar';
                }
            },
            function(err) {
                // Solo se apaga si se deniega el permiso; un corte de señal
                // momentáneo (sin cobertura, tiempo agotado) no detiene el seguimiento
                if (err.code === 1) {
                    desactivarSeguir();
                    document.getElementById('status').innerText = '⚠️ GPS sin permiso: ' + err.message;
                } else {
                    document.getElementById('status').innerText = '⚠️ GPS sin señal, reintentando…';
                }
            },
            { enableHighAccuracy: true, maximumAge: 2000, timeout: 10000 }
        );
    }

    function desactivarSeguir() {
        seguirActivo = false; gpsCongelado = false;
        if (watchId !== null) { navigator.geolocation.clearWatch(watchId); watchId = null; }
        if (marcadorGPS) { map.removeLayer(marcadorGPS); marcadorGPS = null; }
        if (circuloGPS)  { map.removeLayer(circuloGPS);  circuloGPS  = null; }
        document.getElementById('btnSeguir').classList.remove('activo');
        centrarEnGPS = true;
        actualizarBotones();
        document.getElementById('status').innerText = 'Ubicación GPS desactivada.';
    }

    function manualPunto() {
        if (marcadorGPS) {
            var ll = marcadorGPS.getLatLng();
            nuevoMarcador(ll.lat, ll.lng, "GPS");
            gpsCongelado = false;
            return;
        }
        var centro = map.getCenter();
        nuevoMarcador(centro.lat, centro.lng, "Pantalla");
    }

    function nuevoMarcador(lat, lon, fuente, sinMover) {
        // Con 3 o más puntos, el que se pincha en el mapa va en el lado más cercano
        var idx = (fuente === 'Mapa' && marcadores.length > 2) ? ladoMasCercano(L.latLng(lat, lon)) : marcadores.length;
        var label = String.fromCharCode(65 + idx);
        var mkIcon = function(lbl) {
            return L.divIcon({
                className: '',
                html: '<div style="background:#e74c3c;color:#fff;font-weight:bold;font-size:12px;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)">' + lbl + '</div>',
                iconSize: [26, 26], iconAnchor: [13, 13]
            });
        };
        var m = L.marker([lat, lon], { draggable: true, icon: mkIcon(label), zIndexOffset: 2000 }).addTo(map);
        m._fuente = fuente;
        // Si se añade o mueve un punto a mano, deja de ser la parcela catastral exacta
        if (fuente !== 'Catastro') olvidarCatastro();
        m.on('dragstart', function() { aviso(''); });
        m.on('dragend', function() { m._movido = true; olvidarCatastro(); calcularTodo(); });
        m.on('click', function(e) {
            L.DomEvent.stopPropagation(e);
            (async function() {
                // La letra puede haber cambiado si se borró un punto anterior
                var letra = String.fromCharCode(65 + marcadores.indexOf(m));
                if (await dlgConfirm("¿Borrar punto " + letra + "?")) {
                    map.removeLayer(m);
                    olvidarCatastro();
                    marcadores = marcadores.filter(function(i) { return i !== m; });
                    reconstruirIconos();
                    calcularTodo();
                }
            })();
        });
        marcadores.splice(idx, 0, m);
        if (idx < marcadores.length - 1) reconstruirIconos();
        calcularTodo();
        if (sinMover) return;
        if (fuente !== 'Mapa') map.flyTo([lat, lon], 19);
        document.getElementById('status').innerText = 'Punto ' + String.fromCharCode(65 + idx) + ' añadido.';
    }

    function reconstruirIconos() {
        marcadores.forEach(function(m, idx) {
            var label = String.fromCharCode(65 + idx);
            m.setIcon(L.divIcon({
                className: '',
                html: '<div style="background:#e74c3c;color:#fff;font-weight:bold;font-size:12px;width:26px;height:26px;border-radius:50%;display:flex;align-items:center;justify-content:center;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)">' + label + '</div>',
                iconSize: [26, 26], iconAnchor: [13, 13]
            }));
        });
    }

    function calcularTodo() {
        // Si cambia el perímetro, las curvas recortadas dejan de valer
        if (capaCurvas) limpiarCurvas();
        var p =marcadores.map(function(m) { return m.getLatLng(); });
        var html = "";
        p.forEach(function(pt, i) {
            html += '<tr><td>' + String.fromCharCode(65+i) + '</td><td>' + pt.lat.toFixed(6) + '</td><td>' + pt.lng.toFixed(6) + '</td><td>' + (marcadores[i]._fuente || '—') + '</td><td class="cota">—</td></tr>';
        });
        document.getElementById('cuerpoTabla').innerHTML = html;
        if (poligono) map.removeLayer(poligono);
        if (p.length > 2) {
            poligono = L.polygon(p, { color: 'yellow', weight: 4, fillOpacity: 0.3 }).addTo(map);
            var area = 0, r = 6378137;
            for (var i = 0; i < p.length; i++) {
                var p1 = p[i], p2 = p[(i+1) % p.length];
                area += (p2.lng-p1.lng)*Math.PI/180 * (2 + Math.sin(p1.lat*Math.PI/180) + Math.sin(p2.lat*Math.PI/180));
            }
            var areaM2 = Math.abs(area * r * r / 2);
            document.getElementById('areaDisplay').innerText = areaM2.toLocaleString('es-ES', { maximumFractionDigits: 2 }) + ' m²  ·  ' + (areaM2/10000).toFixed(4) + ' ha';
        } else {
            document.getElementById('areaDisplay').innerText = '0.00 m²';
        }
    }

    // ── CATASTRO: carga la parcela catastral que se toque en el mapa (servicio INSPIRE de la Dirección General del Catastro) ──
    var WFS_CATASTRO = 'https://ovc.catastro.meh.es/INSPIRE/wfsCP.aspx';

    // Modo "elegir parcela": el mapa se queda quieto (el GPS deja de centrarlo), se ven las
    // lindes del Catastro y la persona se mueve libremente y pincha en la parcela que quiera.
    var catastroPuestoPorModo = false, timerAvisoCatastro = null;
    function toggleCatastro() {
        if (modoCatastro) {
            salirCatastro();
            document.getElementById('status').innerText = 'Catastro cancelado.';
            return;
        }
        var b = document.getElementById('btnCatastro');
        modoCatastro = true; b.classList.add('activo');
        b.innerText = '✕ CANCELAR';
        if (!map.hasLayer(capaCatastro)) { capaCatastro.addTo(map); catastroPuestoPorModo = true; }
        aviso(map.getZoom() >= 16 ? '👆 Pincha en la parcela que quieras' : '🔍 Acércate y pincha en la parcela que quieras');
        clearTimeout(timerAvisoCatastro);
        timerAvisoCatastro = setTimeout(function() { aviso(''); }, 3500);
        document.getElementById('status').innerText = '👆 Muévete por el mapa y pincha en la parcela que quieras (se ven las lindes del Catastro). Pulsa CANCELAR para salir.';
    }

    function salirCatastro() {
        modoCatastro = false;
        aviso('');
        clearTimeout(timerAvisoCatastro);
        var b = document.getElementById('btnCatastro');
        b.classList.remove('activo');
        b.innerText = '📍 CATASTRO';
        if (catastroPuestoPorModo) { map.removeLayer(capaCatastro); catastroPuestoPorModo = false; }
    }

    // Simplifica el contorno (Douglas-Peucker, en metros) para no pasar de 26 vértices (A-Z)
    function simplificarContorno(pts) {
        var latMed = pts[0].lat, kx = Math.cos(latMed * Math.PI / 180), MD = 111320;
        var xy = pts.map(function(q) { return [(q.lng - pts[0].lng) * kx * MD, (q.lat - pts[0].lat) * MD]; });
        function dp(i, j, tol, keep) {
            var ax = xy[i][0], ay = xy[i][1], bx = xy[j][0], by = xy[j][1], dx = bx - ax, dy = by - ay, l = Math.sqrt(dx*dx + dy*dy) || 1;
            var maxd = 0, idx = -1;
            for (var k = i + 1; k < j; k++) {
                var d = Math.abs(dy * xy[k][0] - dx * xy[k][1] + bx * ay - by * ax) / l;
                if (d > maxd) { maxd = d; idx = k; }
            }
            if (idx > -1 && maxd > tol) { dp(i, idx, tol, keep); keep[idx] = true; dp(idx, j, tol, keep); }
        }
        var tols = [0.1, 0.3, 0.6, 1, 2, 4, 8];
        for (var t = 0; t < tols.length; t++) {
            var keep = {}; keep[0] = true; keep[pts.length - 1] = true;
            dp(0, pts.length - 1, tols[t], keep);
            var res = pts.filter(function(q, i) { return keep[i]; });
            if (res.length <= 26) return res;
        }
        return pts.slice(0, 26);
    }

    // Devuelve (promesa) la parcela catastral que contiene el punto, o null si no hay ninguna
    function pedirParcelaCatastro(ll) {
        var d = 0.0003;
        var url = WFS_CATASTRO + '?service=wfs&version=2.0.0&request=GetFeature&typenames=CP.CadastralParcel&srsname=EPSG::4326' +
            '&bbox=' + (ll.lat - d) + ',' + (ll.lng - d) + ',' + (ll.lat + d) + ',' + (ll.lng + d) + ',urn:ogc:def:crs:EPSG::4326';
        var ctl = new AbortController();
        var t = setTimeout(function() { ctl.abort(); }, 20000);
        return fetch(url, { signal: ctl.signal }).then(function(r) {
            clearTimeout(t);
            if (!r.ok) throw new Error('El Catastro respondió ' + r.status);
            return r.text();
        }).then(function(txt) {
            var xml = new DOMParser().parseFromString(txt, 'text/xml');
            var parcelas = Array.prototype.slice.call(xml.getElementsByTagName('cp:CadastralParcel'));
            var elegida = null;
            parcelas.forEach(function(pc) {
                var pl = pc.getElementsByTagName('gml:posList')[0];
                if (!pl || elegida) return;
                var v = pl.textContent.trim().split(/\s+/).map(parseFloat), pts = [];
                for (var i = 0; i + 1 < v.length; i += 2) pts.push({ lat: v[i], lng: v[i + 1] });
                if (dentroPoligono(ll.lat, ll.lng, pts)) {
                    var ref = pc.getElementsByTagName('cp:nationalCadastralReference')[0], ar = pc.getElementsByTagName('cp:areaValue')[0];
                    elegida = { pts: pts.slice(0, -1), ref: ref ? ref.textContent : '', area: ar ? parseFloat(ar.textContent) : null };
                }
            });
            return elegida;
        });
    }

    // Con la capa del Catastro activa, al tocar una parcela sale una ventana con su ficha
    var contornoConsulta = null;
    function consultarParcelaEnMapa(ll) {
        var cont = document.createElement('div');
        cont.style.cssText = 'min-width:200px;max-width:260px;font-size:13px;line-height:1.5';
        cont.textContent = '⏳ Consultando el Catastro…';
        var popup = L.popup({ maxWidth: 280 }).setLatLng(ll).setContent(cont).openOn(map);
        function quitarContorno() { if (contornoConsulta) { map.removeLayer(contornoConsulta); contornoConsulta = null; } }
        quitarContorno();
        popup.on('remove', quitarContorno);
        pedirParcelaCatastro(ll).then(function(pc) {
            cont.textContent = '';
            if (!pc) { cont.textContent = 'No hay parcela catastral en ese punto.'; return; }
            contornoConsulta = L.polygon(pc.pts.map(function(q) { return [q.lat, q.lng]; }), { color: '#e69138', weight: 4, fillOpacity: 0.12, interactive: false }).addTo(map);
            var tit = document.createElement('strong'); tit.textContent = '📍 ' + pc.ref; cont.appendChild(tit);
            var datos = document.createElement('div'); datos.textContent = (pc.area ? pc.area.toLocaleString('es-ES') + ' m² · ' : '') + 'cargando ficha…'; cont.appendChild(datos);
            var btn = document.createElement('button');
            btn.textContent = '📐 Usar esta parcela';
            btn.style.cssText = 'margin-top:6px;width:100%;padding:8px;border:none;border-radius:6px;background:#ff6b00;color:#000;font-weight:bold;cursor:pointer';
            btn.addEventListener('click', function() { map.closePopup(); cargarParcelaCatastro(pc); });
            cont.appendChild(btn);
            consultarFicha(pc.ref).then(function(f) {
                var l = [];
                if (pc.area) l.push(pc.area.toLocaleString('es-ES') + ' m²');
                if (f) {
                    if (f.clase) l.push(f.clase + (f.uso ? ' · ' + f.uso : ''));
                    if (f.direccion) l.push(f.direccion);
                    if (f.sfc) l.push('Construido: ' + f.sfc.toLocaleString('es-ES') + ' m²' + (f.anio ? ' (' + f.anio + ')' : ''));
                }
                datos.innerHTML = '';
                l.forEach(function(x) { var r = document.createElement('div'); r.textContent = x; datos.appendChild(r); });
            }).catch(function() { datos.textContent = pc.area ? pc.area.toLocaleString('es-ES') + ' m²' : ''; });
        }).catch(function(err) {
            cont.textContent = '⚠️ No se pudo consultar el Catastro. Inténtalo de nuevo.';
        });
    }

    function buscarCatastro(ll) {
        if (map.getZoom() < 16) {
            dlgAlert("Acércate más al mapa y toca otra vez dentro de tu parcela.");
            return;
        }
        aviso('⏳ Consultando el Catastro…');
        document.getElementById('status').innerText = '⏳ Consultando el Catastro…';
        pedirParcelaCatastro(ll).then(function(elegida) {
            if (!elegida) {
                aviso('');
                document.getElementById('status').innerText = '⚠️ No hay parcela catastral en ese punto.';
                dlgAlert("No hay ninguna parcela del Catastro en ese punto. Toca dentro de la parcela, no en la calle.\n(El Catastro estatal no incluye Navarra ni el País Vasco.)");
                return;
            }
            // Se enseña la parcela y su referencia antes de tocar los puntos
            aviso('');
            var vista = L.polygon(elegida.pts, { color: '#ff8c00', weight: 3, dashArray: '6 6', fillOpacity: 0.15 }).addTo(map);
            var conTiempo = new Promise(function(r) { setTimeout(function() { r(null); }, 4000); });
            Promise.race([consultarFicha(elegida.ref).catch(function() { return null; }), conTiempo]).then(function(f) {
                var txt = 'Referencia catastral: ' + elegida.ref +
                    (elegida.area ? '\nSuperficie: ' + elegida.area.toLocaleString('es-ES') + ' m²' : '') +
                    (f && f.direccion ? '\n' + f.direccion : '') +
                    (marcadores.length && !soloEsquinasSinTocar() ? '\n\nSi la usas, se sustituyen los puntos que tienes ahora.' : '');
                return dlgElegir(txt, 'Usar esta parcela');
            }).then(function(usar) {
                map.removeLayer(vista);
                if (usar) { cargarParcelaCatastro(elegida, true); return; }
                document.getElementById('status').innerText = '👆 Pincha en otra parcela o pulsa CANCELAR para salir.';
            });
        }).catch(function(err) {
            aviso('');
            var msg = err.name === 'AbortError' ? 'El Catastro tarda demasiado en responder.' : err.message;
            document.getElementById('status').innerText = '⚠️ No se pudo consultar el Catastro.';
            dlgAlert(msg + '\nInténtalo de nuevo en unos minutos.');
        });
    }

    // Datos públicos de la ficha catastral (no incluye titulares, que no son públicos)
    var WS_CATASTRO_DNP = 'https://ovc.catastro.meh.es/ovcservweb/OVCSWLocalizacionRC/OVCCallejero.asmx/Consulta_DNPRC';

    function consultarFicha(ref) {
        var ctl = new AbortController();
        var t = setTimeout(function() { ctl.abort(); }, 15000);
        return fetch(WS_CATASTRO_DNP + '?Provincia=&Municipio=&RC=' + encodeURIComponent(ref), { signal: ctl.signal }).then(function(r) {
            clearTimeout(t);
            if (!r.ok) throw new Error('El Catastro respondió ' + r.status);
            return r.text();
        }).then(function(txt) {
            var xml = new DOMParser().parseFromString(txt, 'text/xml');
            function tag(nombre, ctx) { var e = (ctx || xml).getElementsByTagName(nombre)[0]; return e ? e.textContent.trim() : ''; }
            function lista(nombre) { return Array.prototype.slice.call(xml.getElementsByTagName(nombre)); }
            if (xml.getElementsByTagName('lerr')[0] || (!xml.getElementsByTagName('bico')[0] && !xml.getElementsByTagName('lrcdnp')[0])) return null;
            var clase = tag('cn');
            var f = {
                clase: clase === 'UR' ? 'Urbano' : (clase === 'RU' ? 'Rústico' : clase),
                direccion: tag('ldt'), uso: tag('luso'), sfc: parseFloat(tag('sfc')) || 0, anio: tag('ant'),
                inmuebles: lista('rcdnp').length, construcciones: [], cultivos: [], urlDirecta: ''
            };
            // Con la referencia larga (20 caracteres) la Sede abre la ficha directamente, sin lista intermedia
            var rc = xml.getElementsByTagName('bico')[0] ? tag('rc', xml.getElementsByTagName('bico')[0]) : '';
            if (rc) {
                var larga = tag('pc1') + tag('pc2') + tag('car') + tag('cc1') + tag('cc2');
                if (larga.length === 20 && tag('cp') && tag('cmc')) {
                    f.urlDirecta = 'https://www1.sedecatastro.gob.es/CYCBienInmueble/OVCConCiud.aspx?del=' + encodeURIComponent(tag('cp')) +
                        '&mun=' + encodeURIComponent(tag('cmc')) + '&UrbRus=&RefC=' + encodeURIComponent(larga) + '&ZV=NO';
                }
            }
            lista('cons').forEach(function(c) { f.construcciones.push({ uso: tag('lcd', c), sup: parseFloat(tag('stl', c)) || 0 }); });
            lista('spr').forEach(function(s) { f.cultivos.push({ cultivo: tag('dcc', s), sup: parseFloat(tag('ssp', s)) || 0 }); });
            return f;
        });
    }

    function capitalizar(s) { return s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s; }

    // Pares [clave, valor] de la ficha, usados en pantalla y en el PDF
    function datosFicha() {
        var d = [];
        if (areaCatastral) d.push(['Superficie de la parcela', areaCatastral.toLocaleString('es-ES') + ' m²']);
        if (fichaCat) {
            if (fichaCat.direccion) d.push(['Dirección', fichaCat.direccion]);
            if (fichaCat.clase) d.push(['Clase', fichaCat.clase + (fichaCat.uso ? ' · ' + fichaCat.uso : '')]);
            if (fichaCat.inmuebles > 1) d.push(['Inmuebles en la parcela', String(fichaCat.inmuebles)]);
            if (fichaCat.sfc) d.push(['Superficie construida', fichaCat.sfc.toLocaleString('es-ES') + ' m²']);
            if (fichaCat.anio) d.push(['Año de construcción', fichaCat.anio]);
            if (fichaCat.construcciones.length) {
                var cs = fichaCat.construcciones.slice(0, 6).map(function(c) { return capitalizar(c.uso) + ' ' + c.sup.toLocaleString('es-ES') + ' m²'; });
                if (fichaCat.construcciones.length > 6) cs.push('y ' + (fichaCat.construcciones.length - 6) + ' más');
                d.push(['Construcciones', cs.join(', ')]);
            }
            if (fichaCat.cultivos.length) {
                d.push(['Cultivos', fichaCat.cultivos.map(function(c) { return capitalizar(c.cultivo) + ' ' + c.sup.toLocaleString('es-ES') + ' m²'; }).join(', ')]);
            }
        }
        return d;
    }

    function pintarFicha() {
        var f = document.getElementById('fichaCatastro');
        if (!refCatastral) { f.style.display = 'none'; f.innerHTML = ''; return; }
        f.innerHTML = '';
        var tit = document.createElement('div');
        var s = document.createElement('strong'); s.textContent = '📍 Ficha catastral · ' + refCatastral;
        tit.appendChild(s); f.appendChild(tit);
        datosFicha().forEach(function(par) {
            var fila = document.createElement('div'); fila.className = 'ficha-fila';
            var k = document.createElement('span'); k.textContent = par[0] + ': ';
            fila.appendChild(k); fila.appendChild(document.createTextNode(par[1])); f.appendChild(fila);
        });
        var a = document.createElement('a');
        a.href = (fichaCat && fichaCat.urlDirecta) ||
            'https://www1.sedecatastro.gob.es/CYCBienInmueble/OVCListaBienes.aspx?rc1=' + encodeURIComponent(refCatastral.slice(0, 7)) + '&rc2=' + encodeURIComponent(refCatastral.slice(7, 14));
        a.target = '_blank'; a.rel = 'noopener'; a.textContent = 'Ver la ficha completa en la Sede del Catastro →';
        f.appendChild(a);
        f.style.display = 'block';
    }

    async function cargarParcelaCatastro(pc, yaConfirmado) {
        if (!yaConfirmado && marcadores.length && !soloEsquinasSinTocar() && !(await dlgConfirm("Se borrarán los puntos actuales y se cargará la parcela del Catastro. ¿Continuar?"))) {
            salirCatastro();
            return;
        }
        salirCatastro();
        if (seguirActivo) desactivarSeguir();
        marcadores.forEach(function(m) { map.removeLayer(m); });
        marcadores = [];
        var pts = simplificarContorno(pc.pts);
        pts.forEach(function(q) { nuevoMarcador(q.lat, q.lng, 'Catastro'); });
        refCatastral = pc.ref; areaCatastral = pc.area; fichaCat = null;
        pintarFicha();
        // La ficha completa llega después; si mientras tanto cambian la parcela, se descarta
        consultarFicha(pc.ref).then(function(f) {
            if (refCatastral !== pc.ref) return;
            fichaCat = f; pintarFicha();
        }).catch(function() {});
        map.fitBounds(L.featureGroup(marcadores).getBounds().pad(0.2), { animate: false });
        document.getElementById('status').innerText = '📍 Parcela catastral ' + pc.ref + (pc.area ? ' · ' + pc.area.toLocaleString('es-ES') + ' m² según el Catastro' : '') + ' · ' + marcadores.length + ' vértices';
    }

    // ── CURVAS DE NIVEL (MDT05 del IGN-CNIG, servicio WCS abierto) ──
    var WCS_MDT = 'https://servicios.idee.es/wcs-inspire/mdt';
    var capaCurvas = null, curvasInfo = null;

    // Descarga las alturas (rejilla de 5 m) del recuadro indicado, en formato ASCII grid
    function pedirMDT(sur, oeste, norte, este) {
        var url = WCS_MDT + '?service=WCS&version=2.0.1&request=GetCoverage&coverageId=Elevacion4258_5&format=application/asc' +
            '&subset=Lat(' + sur.toFixed(6) + ',' + norte.toFixed(6) + ')&subset=Long(' + oeste.toFixed(6) + ',' + este.toFixed(6) + ')';
        var ctl = new AbortController();
        var t = setTimeout(function() { ctl.abort(); }, 25000);
        return fetch(url, { signal: ctl.signal }).then(function(r) {
            clearTimeout(t);
            if (!r.ok) throw new Error('El servidor del IGN respondió ' + r.status);
            return r.text();
        }).then(parsearASC);
    }

    // La respuesta viene envuelta en multipart: se busca la cabecera ASCII grid dentro del texto
    function parsearASC(txt) {
        var ini = txt.indexOf('ncols');
        if (ini < 0) throw new Error('El IGN no devolvió alturas para esta zona.');
        var fin = txt.indexOf('--wcs', ini);
        var lineas = txt.slice(ini, fin < 0 ? undefined : fin).trim().split(/\r?\n/);
        var h = {}, i = 0;
        while (i < lineas.length && /^[a-z]/i.test(lineas[i].trim())) {
            var p = lineas[i].trim().split(/\s+/);
            h[p[0].toLowerCase()] = parseFloat(p[1]);
            i++;
        }
        var vals = lineas.slice(i).join(' ').trim().split(/\s+/).map(parseFloat);
        if (!h.ncols || !h.nrows || vals.length < h.ncols * h.nrows) throw new Error('Datos de altura incompletos.');
        return {
            nc: h.ncols, nr: h.nrows,
            dx: h.dx || h.cellsize, dy: h.dy || h.cellsize,
            xll: h.xllcorner, yll: h.yllcorner,
            // valores fuera de rango (sin dato) quedan como NaN
            z: vals.map(function(v) { return (v > -500 && v < 9000) ? v : NaN; })
        };
    }

    // Segmentos de la curva de cota "nivel" (marching squares). La fila 0 de la rejilla es el norte.
    function segmentosNivel(g, nivel) {
        var segs = [];
        function lon(cx) { return g.xll + (cx + 0.5) * g.dx; }
        function lat(ry) { return g.yll + (g.nr - ry - 0.5) * g.dy; }
        function s(a, b) { segs.push([lat(a[1]), lon(a[0]), lat(b[1]), lon(b[0])]); }
        for (var r = 0; r < g.nr - 1; r++) {
            for (var c = 0; c < g.nc - 1; c++) {
                var tl = g.z[r * g.nc + c], tr = g.z[r * g.nc + c + 1];
                var br = g.z[(r + 1) * g.nc + c + 1], bl = g.z[(r + 1) * g.nc + c];
                if (isNaN(tl) || isNaN(tr) || isNaN(br) || isNaN(bl)) continue;
                var idx = (tl >= nivel ? 8 : 0) | (tr >= nivel ? 4 : 0) | (br >= nivel ? 2 : 0) | (bl >= nivel ? 1 : 0);
                if (idx === 0 || idx === 15) continue;
                var top = [c + (nivel - tl) / (tr - tl), r], right = [c + 1, r + (nivel - tr) / (br - tr)];
                var bottom = [c + (nivel - bl) / (br - bl), r + 1], left = [c, r + (nivel - tl) / (bl - tl)];
                switch (idx) {
                    case 1: case 14: s(left, bottom); break;
                    case 2: case 13: s(bottom, right); break;
                    case 3: case 12: s(left, right); break;
                    case 4: case 11: s(top, right); break;
                    case 5: s(top, right); s(left, bottom); break;
                    case 6: case 9: s(top, bottom); break;
                    case 7: case 8: s(top, left); break;
                    case 10: s(top, left); s(bottom, right); break;
                }
            }
        }
        return segs;
    }

    function dentroPoligono(lat, lon, p) {
        var dentro = false;
        for (var i = 0, j = p.length - 1; i < p.length; j = i++) {
            if (((p[i].lat > lat) !== (p[j].lat > lat)) &&
                (lon < (p[j].lng - p[i].lng) * (lat - p[i].lat) / (p[j].lat - p[i].lat) + p[i].lng)) dentro = !dentro;
        }
        return dentro;
    }

    function limpiarCurvas() {
        if (capaCurvas) { map.removeLayer(capaCurvas); capaCurvas = null; }
        curvasInfo = null;
        var b = document.getElementById('btnCurvas');
        if (b) { b.classList.remove('activo'); b.innerText = '⛰️ TOPOGRAFÍA'; }
    }

    // Dibujo limpio (SVG) con perímetro, curvas, cotas, norte y escala. Sirve para la vista en pantalla y la descarga.
    function construirDibujoSVG() {
        var p = marcadores.map(function(m) { return m.getLatLng(); });
        var latMed = p.reduce(function(a, q) { return a + q.lat; }, 0) / p.length;
        var kx = Math.cos(latMed * Math.PI / 180), MD = 111320;
        var lons = p.map(function(q) { return q.lng; }), lats = p.map(function(q) { return q.lat; });
        var lon0 = Math.min.apply(null, lons), lat1 = Math.max.apply(null, lats);
        var anchoM = (Math.max.apply(null, lons) - lon0) * kx * MD;
        var altoM  = (lat1 - Math.min.apply(null, lats)) * MD;

        var W = 1000, mg = 70, pie = 110;
        var esc = Math.min((W - 2 * mg) / anchoM, 700 / altoM); // px por metro
        var H = Math.round(altoM * esc + 2 * mg + pie);
        function X(lng) { return (mg + (lng - lon0) * kx * MD * esc).toFixed(1); }
        function Y(lat) { return (mg + (lat1 - lat) * MD * esc).toFixed(1); }
        var halo = 'paint-order="stroke" stroke="#fff" stroke-width="4" stroke-linejoin="round"';
        var t = [];
        t.push('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + W + ' ' + H + '" width="' + W + '" height="' + H + '" font-family="Helvetica,Arial,sans-serif">');
        t.push('<rect width="' + W + '" height="' + H + '" fill="#fff"/>');
        t.push('<rect x="8" y="8" width="' + (W - 16) + '" height="' + (H - 16) + '" fill="none" stroke="#d0d0d0" stroke-width="1"/>');

        // Curvas: finas las normales, gruesas las principales
        curvasInfo.niveles.forEach(function(n) {
            var d = n.segs.map(function(sg) { return 'M' + X(sg[1]) + ' ' + Y(sg[0]) + 'L' + X(sg[3]) + ' ' + Y(sg[2]); }).join('');
            t.push('<path d="' + d + '" fill="none" stroke="' + (n.principal ? '#7a4a1c' : '#c19a6b') + '" stroke-width="' + (n.principal ? 2 : 1) + '" stroke-linecap="round"/>');
        });
        curvasInfo.niveles.forEach(function(n) {
            if (!n.principal) return;
            t.push('<text x="' + X(n.etiqueta[1]) + '" y="' + Y(n.etiqueta[0]) + '" text-anchor="middle" dominant-baseline="middle" font-size="13" font-weight="bold" fill="#5a3410" ' + halo + '>' + n.z + ' m</text>');
        });

        // Perímetro
        t.push('<polygon points="' + p.map(function(q) { return X(q.lng) + ',' + Y(q.lat); }).join(' ') + '" fill="none" stroke="#c0392b" stroke-width="3" stroke-linejoin="round"/>');

        // Distancias de cada lado, giradas según el lado y hacia fuera de la parcela
        var cx = p.reduce(function(a, q) { return a + parseFloat(X(q.lng)); }, 0) / p.length;
        var cy = p.reduce(function(a, q) { return a + parseFloat(Y(q.lat)); }, 0) / p.length;
        for (var i = 0; i < p.length; i++) {
            var j = (i + 1) % p.length;
            var x1 = parseFloat(X(p[i].lng)), y1 = parseFloat(Y(p[i].lat)), x2 = parseFloat(X(p[j].lng)), y2 = parseFloat(Y(p[j].lat));
            var dxm = (p[j].lng - p[i].lng) * kx * MD, dym = (p[j].lat - p[i].lat) * MD;
            var mx = (x1 + x2) / 2, my = (y1 + y2) / 2, len = Math.sqrt((x2-x1)*(x2-x1) + (y2-y1)*(y2-y1)) || 1;
            var nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
            if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; }
            var ang = Math.atan2(y2 - y1, x2 - x1) * 180 / Math.PI;
            if (ang > 90 || ang < -90) ang += 180;
            var tx = mx + nx * 14, ty = my + ny * 14;
            t.push('<text transform="translate(' + tx.toFixed(1) + ' ' + ty.toFixed(1) + ') rotate(' + ang.toFixed(1) + ')" text-anchor="middle" dominant-baseline="middle" font-size="14" fill="#2c3e50" ' + halo + '>' + Math.sqrt(dxm*dxm + dym*dym).toFixed(1) + ' m</text>');
        }

        // Punto más alto y más bajo de la parcela
        [[curvasInfo.posMax, curvasInfo.zmax, 'Máx', '#c0392b', -1], [curvasInfo.posMin, curvasInfo.zmin, 'Mín', '#2471a3', 1]].forEach(function(e) {
            var ex = X(e[0][1]), ey = Y(e[0][0]), s = e[4]; // s=-1: triángulo hacia arriba, 1: hacia abajo
            t.push('<polygon points="' + ex + ',' + (parseFloat(ey) + s * 9) + ' ' + (parseFloat(ex) - 9) + ',' + (parseFloat(ey) - s * 7) + ' ' + (parseFloat(ex) + 9) + ',' + (parseFloat(ey) - s * 7) + '" fill="' + e[3] + '" stroke="#fff" stroke-width="2"/>');
            t.push('<text x="' + ex + '" y="' + (parseFloat(ey) + (s < 0 ? -18 : 28)) + '" text-anchor="middle" font-size="15" font-weight="bold" fill="' + e[3] + '" ' + halo + '>' + e[2] + ' ' + e[1].toFixed(1) + ' m</text>');
        });

        // Vértices
        p.forEach(function(q, i) {
            t.push('<circle cx="' + X(q.lng) + '" cy="' + Y(q.lat) + '" r="12" fill="#e74c3c" stroke="#fff" stroke-width="2.5"/>');
            t.push('<text x="' + X(q.lng) + '" y="' + Y(q.lat) + '" text-anchor="middle" dominant-baseline="central" font-size="13" font-weight="bold" fill="#fff">' + String.fromCharCode(65 + i) + '</text>');
            var cv = curvasInfo.cotasVertices[i];
            if (!isNaN(cv)) t.push('<text x="' + X(q.lng) + '" y="' + (parseFloat(Y(q.lat)) + 28) + '" text-anchor="middle" font-size="13" font-weight="bold" fill="#2c3e50" ' + halo + '>' + cv.toFixed(1) + ' m</text>');
        });

        // Pie: datos, norte y escala
        var py = H - pie + 30;
        t.push('<line x1="' + mg + '" y1="' + (H - pie + 8) + '" x2="' + (W - mg) + '" y2="' + (H - pie + 8) + '" stroke="#d0d0d0"/>');
        t.push('<g font-size="15" fill="#2c3e50">');
        t.push('<text x="' + mg + '" y="' + py + '" font-weight="bold">Superficie: ' + document.getElementById('areaDisplay').innerText.replace(/&/g, '&amp;') + '</text>');
        t.push('<text x="' + mg + '" y="' + (py + 22) + '">Curvas de nivel cada ' + curvasInfo.eq + ' m · cotas de ' + curvasInfo.zmin.toFixed(1) + ' a ' + curvasInfo.zmax.toFixed(1) + ' m · desnivel ' + (curvasInfo.zmax - curvasInfo.zmin).toFixed(1) + ' m</text>');
        t.push('</g><text x="' + mg + '" y="' + (py + 42) + '" font-size="11" fill="#888">Aproximado: MDT05 (rejilla de 5 m) del IGN-CNIG, CC BY 4.0. No sustituye a un levantamiento topográfico.</text>');
        var largo = [5, 10, 20, 50, 100, 200, 500].filter(function(l) { return l * esc <= 200; }).pop() || 5;
        var sx = W - mg - largo * esc - 130, sy = py + 12;
        t.push('<g stroke="#2c3e50" stroke-width="2"><line x1="' + sx + '" y1="' + sy + '" x2="' + (sx + largo * esc) + '" y2="' + sy + '"/><line x1="' + sx + '" y1="' + (sy - 5) + '" x2="' + sx + '" y2="' + (sy + 5) + '"/><line x1="' + (sx + largo * esc) + '" y1="' + (sy - 5) + '" x2="' + (sx + largo * esc) + '" y2="' + (sy + 5) + '"/></g>');
        t.push('<text x="' + sx + '" y="' + (sy + 22) + '" font-size="13" fill="#2c3e50">' + largo + ' m</text>');
        // Rosa de los vientos: el norte (N) arriba, destacado; S abajo, E a la derecha y O a la izquierda
        var rx = W - mg - 34, ry = py + 26, R = 24;
        t.push('<g stroke="#2c3e50" stroke-width="1.5" fill="none"><line x1="' + rx + '" y1="' + (ry - R) + '" x2="' + rx + '" y2="' + (ry + R) + '"/><line x1="' + (rx - R) + '" y1="' + ry + '" x2="' + (rx + R) + '" y2="' + ry + '"/>' +
            '<polygon points="' + rx + ',' + (ry + R) + ' ' + (rx - 6) + ',' + ry + ' ' + (rx + 6) + ',' + ry + '"/>' +
            '<polygon points="' + (rx + R) + ',' + ry + ' ' + rx + ',' + (ry - 6) + ' ' + rx + ',' + (ry + 6) + '"/>' +
            '<polygon points="' + (rx - R) + ',' + ry + ' ' + rx + ',' + (ry - 6) + ' ' + rx + ',' + (ry + 6) + '"/></g>');
        t.push('<polygon points="' + rx + ',' + (ry - R) + ' ' + (rx - 6) + ',' + ry + ' ' + (rx + 6) + ',' + ry + '" fill="#2c3e50"/>');
        t.push('<g font-size="13" fill="#2c3e50" text-anchor="middle" font-weight="bold"><text x="' + rx + '" y="' + (ry - R - 6) + '" font-size="16">N</text><text x="' + rx + '" y="' + (ry + R + 16) + '">S</text><text x="' + (rx + R + 12) + '" y="' + (ry + 5) + '">E</text><text x="' + (rx - R - 12) + '" y="' + (ry + 5) + '">O</text></g>');
        t.push('</svg>');
        return t.join('');
    }

    function abrirDibujo() {
        if (!curvasInfo) return;
        document.getElementById('dibujoSvg').innerHTML = construirDibujoSVG();
        document.getElementById('dibujoOverlay').style.display = 'flex';
    }

    function cerrarDibujo() {
        document.getElementById('dibujoOverlay').style.display = 'none';
    }

    // PDF de una sola hoja A4 (apaisada) con el dibujo limpio, en vectorial para imprimir con nitidez
    function descargarDibujoPDF() {
        if (!curvasInfo) return;
        function crear() {
            var doc = new window.jspdf.jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
            _paginaTopografica(doc, 297, 210, 8);
            doc.deletePage(1); // _paginaTopografica añade su propia hoja; se quita la primera, vacía
            var nombre = 'topografia_' + new Date().toISOString().slice(0, 10) + '.pdf';
            // Igual que PLANO: abre el PDF en una pestaña nueva, desde donde se imprime
            // o se guarda y se manda a cualquier aplicación. Si el navegador lo bloquea, se descarga.
            var url = URL.createObjectURL(doc.output('blob'));
            var win = window.open(url, '_blank');
            if (!win) { var a = document.createElement('a'); a.href = url; a.download = nombre; a.click(); }
            setTimeout(function() { URL.revokeObjectURL(url); }, 60000);
        }
        if (typeof window.jspdf !== 'undefined') { crear(); return; }
        var s = document.createElement('script');
        s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
        s.onload = crear;
        s.onerror = function() { dlgAlert('Error cargando jsPDF. Comprueba la conexión.'); };
        document.head.appendChild(s);
    }

    function toggleCurvas() {
        // Con las curvas ya calculadas, el botón solo vuelve a abrir el dibujo
        if (capaCurvas) { abrirDibujo(); return; }
        if (marcadores.length < 3) {
            dlgAlert("Marca al menos 3 puntos para delimitar la parcela y calcular sus curvas de nivel.");
            return;
        }
        var p = marcadores.map(function(m) { return m.getLatLng(); });
        var lats = p.map(function(q) { return q.lat; }), lngs = p.map(function(q) { return q.lng; });
        var pad = 0.0003; // ~30 m de margen para que la rejilla cubra todo el polígono
        var sur = Math.min.apply(null, lats) - pad, norte = Math.max.apply(null, lats) + pad;
        var oeste = Math.min.apply(null, lngs) - pad, este = Math.max.apply(null, lngs) + pad;
        if (norte - sur > 0.02 || este - oeste > 0.03) {
            dlgAlert("La parcela es demasiado grande para calcular las curvas de nivel (máximo unos 2 km).");
            return;
        }
        aviso('⏳ Descargando alturas del IGN…');
        document.getElementById('status').innerText = '⏳ Descargando alturas del IGN…';
        pedirMDT(sur, oeste, norte, este).then(function(g) {
            dibujarCurvas(g, p);
        }).catch(function(err) {
            aviso('');
            var msg = err.name === 'AbortError' ? 'El servidor del IGN tarda demasiado en responder.' : err.message;
            document.getElementById('status').innerText = '⚠️ No se pudieron calcular las curvas de nivel.';
            dlgAlert(msg + '\nInténtalo de nuevo en unos minutos.');
        });
    }

    // Interpola y suaviza la rejilla de 5 m (bicúbica Catmull-Rom tras un suavizado leve) para
    // que las curvas salgan limpias y sin escalones. Devuelve otra rejilla con celdas f veces menores.
    function suavizarMDT(g) {
        var f = Math.max(1, Math.min(4, Math.floor(Math.sqrt(1500000 / (g.nc * g.nr)))));
        if (f === 1) return g;
        var nc = g.nc, nr = g.nr, z = g.z, base = new Array(nc * nr);
        // Suavizado 3x3 [1 2 1] solo donde todos los vecinos tienen dato
        for (var r = 0; r < nr; r++) {
            for (var c = 0; c < nc; c++) {
                var s = 0, w = 0, ok = true;
                for (var i = -1; i <= 1 && ok; i++) {
                    for (var j = -1; j <= 1; j++) {
                        var rr = Math.min(nr - 1, Math.max(0, r + i)), cc = Math.min(nc - 1, Math.max(0, c + j));
                        var v = z[rr * nc + cc];
                        if (isNaN(v)) { ok = false; break; }
                        var k = (i === 0 ? 2 : 1) * (j === 0 ? 2 : 1);
                        s += v * k; w += k;
                    }
                }
                base[r * nc + c] = ok ? s / w : z[r * nc + c];
            }
        }
        function cr(a, b, c, d, t) { // Catmull-Rom entre b y c
            return b + 0.5 * t * (c - a + t * (2 * a - 5 * b + 4 * c - d + t * (3 * (b - c) + d - a)));
        }
        function val(r, c) { return base[Math.min(nr - 1, Math.max(0, r)) * nc + Math.min(nc - 1, Math.max(0, c))]; }
        var nc2 = nc * f, nr2 = nr * f, z2 = new Array(nc2 * nr2);
        for (var r2 = 0; r2 < nr2; r2++) {
            var u = (r2 + 0.5) / f - 0.5, r0 = Math.floor(u), tv = u - r0;
            for (var c2 = 0; c2 < nc2; c2++) {
                var x = (c2 + 0.5) / f - 0.5, c0 = Math.floor(x), th = x - c0;
                var centro = base[Math.min(nr - 1, Math.max(0, Math.round(u))) * nc + Math.min(nc - 1, Math.max(0, Math.round(x)))];
                if (isNaN(centro)) { z2[r2 * nc2 + c2] = NaN; continue; }
                var fila = [];
                for (var i = -1; i <= 2; i++) {
                    var q = [];
                    for (var j = -1; j <= 2; j++) { var v = val(r0 + i, c0 + j); q.push(isNaN(v) ? centro : v); }
                    fila.push(cr(q[0], q[1], q[2], q[3], th));
                }
                z2[r2 * nc2 + c2] = cr(fila[0], fila[1], fila[2], fila[3], tv);
            }
        }
        return { nc: nc2, nr: nr2, dx: g.dx / f, dy: g.dy / f, xll: g.xll, yll: g.yll, z: z2 };
    }

    // Altura en un punto (interpolación bilineal de la rejilla original)
    function cotaEn(g, lat, lon) {
        var x = (lon - g.xll) / g.dx - 0.5, y = g.nr - (lat - g.yll) / g.dy - 0.5;
        var c0 = Math.max(0, Math.min(g.nc - 2, Math.floor(x))), r0 = Math.max(0, Math.min(g.nr - 2, Math.floor(y)));
        var tx = Math.min(1, Math.max(0, x - c0)), ty = Math.min(1, Math.max(0, y - r0));
        var a = g.z[r0 * g.nc + c0], b = g.z[r0 * g.nc + c0 + 1], c = g.z[(r0 + 1) * g.nc + c0], d = g.z[(r0 + 1) * g.nc + c0 + 1];
        if ([a, b, c, d].some(isNaN)) return NaN;
        return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
    }

    function dibujarCurvas(g, p) {
        aviso('');
        // Cotas mínima y máxima dentro de la parcela
        var zmin = Infinity, zmax = -Infinity, posMin = null, posMax = null;
        for (var r = 0; r < g.nr; r++) {
            for (var c = 0; c < g.nc; c++) {
                var z = g.z[r * g.nc + c];
                if (isNaN(z)) continue;
                var latC = g.yll + (g.nr - r - 0.5) * g.dy, lonC = g.xll + (c + 0.5) * g.dx;
                if (!dentroPoligono(latC, lonC, p)) continue;
                if (z < zmin) { zmin = z; posMin = [latC, lonC]; }
                if (z > zmax) { zmax = z; posMax = [latC, lonC]; }
            }
        }
        if (zmin === Infinity) {
            document.getElementById('status').innerText = '⚠️ Sin datos de altura en esta parcela.';
            dlgAlert("El modelo del IGN no tiene datos de altura en esta parcela (¿está en España?).");
            return;
        }
        var rango = zmax - zmin;
        if (rango < 0.5) {
            document.getElementById('status').innerText = 'Terreno prácticamente plano (desnivel ' + rango.toFixed(2) + ' m).';
            dlgAlert("El terreno es prácticamente plano: desnivel de " + rango.toFixed(2) + " m según el modelo de 5 m.");
            return;
        }
        // Equidistancia: la menor que deje como mucho ~40 curvas
        var eq = [0.5, 1, 2, 5, 10, 20, 50].filter(function(s) { return rango / s <= 40; })[0] || 100;
        var gs = suavizarMDT(g); // rejilla fina y suave solo para trazar las curvas

        capaCurvas = L.layerGroup().addTo(map);
        var niveles = [];
        for (var k = Math.ceil(zmin / eq); k * eq <= zmax; k++) {
            var nivel = k * eq;
            var segs = segmentosNivel(gs, nivel).filter(function(sg) {
                return dentroPoligono((sg[0] + sg[2]) / 2, (sg[1] + sg[3]) / 2, p);
            });
            if (!segs.length) continue;
            var principal = (k % 5 === 0);
            L.polyline(segs.map(function(sg) { return [[sg[0], sg[1]], [sg[2], sg[3]]]; }), {
                color: principal ? '#ffffff' : '#bfe9ff', weight: principal ? 2.5 : 1.2, opacity: 0.95, interactive: false
            }).addTo(capaCurvas);
            var mid = segs[Math.floor(segs.length / 2)];
            var etiqueta = [(mid[0] + mid[2]) / 2, (mid[1] + mid[3]) / 2];
            if (principal) {
                L.marker(etiqueta, {
                    interactive: false,
                    icon: L.divIcon({
                        className: '',
                        html: '<div style="color:#fff;font:bold 11px sans-serif;text-shadow:0 0 3px #000,0 0 3px #000;transform:translate(-50%,-50%);white-space:nowrap">' + nivel + ' m</div>',
                        iconSize: [0, 0]
                    })
                }).addTo(capaCurvas);
            }
            niveles.push({ z: nivel, principal: principal, segs: segs, etiqueta: etiqueta });
        }
        var cotasVertices = p.map(function(q) { return cotaEn(g, q.lat, q.lng); });
        curvasInfo = { eq: eq, zmin: zmin, zmax: zmax, posMin: posMin, posMax: posMax, niveles: niveles, cotasVertices: cotasVertices };
        // Marcas en el mapa del punto más alto y del más bajo
        [[posMax, zmax, '▲ Máx', '#c0392b'], [posMin, zmin, '▼ Mín', '#2471a3']].forEach(function(e) {
            L.marker(e[0], {
                interactive: false,
                icon: L.divIcon({
                    className: '',
                    html: '<div style="transform:translate(-50%,-50%);white-space:nowrap;background:' + e[3] + ';color:#fff;font:bold 11px sans-serif;padding:2px 6px;border-radius:10px;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.5)">' + e[2] + ' ' + e[1].toFixed(1) + ' m</div>',
                    iconSize: [0, 0]
                })
            }).addTo(capaCurvas);
        });
        var b = document.getElementById('btnCurvas');
        // Cota de cada punto en la tabla de coordenadas
        var celdasCota = document.querySelectorAll('#cuerpoTabla td.cota');
        cotasVertices.forEach(function(cv, i) { if (celdasCota[i]) celdasCota[i].innerText = isNaN(cv) ? '—' : cv.toFixed(1) + ' m'; });
        b.classList.add('activo'); b.innerText = '⛰️ VER TOPOGRAFÍA';
        document.getElementById('status').innerText = '⛰️ Curvas de nivel cada ' + eq + ' m · cotas de ' + zmin.toFixed(1) + ' a ' + zmax.toFixed(1) + ' m (MDT05 IGN, aproximado)';
        abrirDibujo();
    }

    function generarPlanoJPG() {
        if (marcadores.length < 2) {
            dlgAlert("Añade al menos 2 puntos para generar el plano.");
            return;
        }
        document.getElementById('status').innerText = '⏳ Cargando jsPDF…';
        if (typeof window.jspdf === 'undefined') {
            var s = document.createElement('script');
            s.src = 'https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js';
            s.onload = function() { _generarPDF(); };
            s.onerror = function() {
                document.getElementById('status').innerText = '⚠️ No se pudo cargar jsPDF.';
                dlgAlert('Error cargando jsPDF. Comprueba la conexión.');
            };
            document.head.appendChild(s);
        } else {
            _generarPDF();
        }
    }

    function _generarPDF() {
        document.getElementById('status').innerText = '⏳ Encuadrando parcela…';
        var group = L.featureGroup(marcadores);
        map.fitBounds(group.getBounds().pad(0.25));

        setTimeout(function() {
            var bounds = group.getBounds();
            var zoom = Math.min(map.getBoundsZoom(bounds.pad(0.08)), 20);

            function ll2tile(lat, lng, z) {
                var n = Math.pow(2, z);
                return { x: Math.floor((lng+180)/360*n), y: Math.floor((1-Math.log(Math.tan(lat*Math.PI/180)+1/Math.cos(lat*Math.PI/180))/Math.PI)/2*n) };
            }
            var nw = bounds.getNorthWest(), se = bounds.getSouthEast();
            var tNW = ll2tile(nw.lat, nw.lng, zoom), tSE = ll2tile(se.lat, se.lng, zoom);
            tNW.x -= 1; tNW.y -= 1; tSE.x += 1; tSE.y += 1;

            var TILE = 256, tilesX = tSE.x-tNW.x+1, tilesY = tSE.y-tNW.y+1;
            var mc = document.createElement('canvas');
            mc.width = tilesX*TILE; mc.height = tilesY*TILE;
            var mCtx = mc.getContext('2d');
            mCtx.fillStyle = '#ccc'; mCtx.fillRect(0, 0, mc.width, mc.height);

            function ll2px(lat, lng) {
                var n = Math.pow(2, zoom);
                var tx = (lng+180)/360*n;
                var ty = (1-Math.log(Math.tan(lat*Math.PI/180)+1/Math.cos(lat*Math.PI/180))/Math.PI)/2*n;
                return { x: (tx-tNW.x)*TILE, y: (ty-tNW.y)*TILE };
            }

            var total = tilesX*tilesY, cargados = 0;
            for (var tx = tNW.x; tx <= tSE.x; tx++) {
                for (var ty2 = tNW.y; ty2 <= tSE.y; ty2++) {
                    (function(tx2, ty3) {
                        var img = new Image();
                        img.crossOrigin = 'anonymous';
                        img.onload = function() {
                            mCtx.drawImage(img, (tx2-tNW.x)*TILE, (ty3-tNW.y)*TILE);
                            if (++cargados === total) dibujarYExportar();
                            else document.getElementById('status').innerText = '⏳ Tiles ' + cargados + '/' + total + '…';
                        };
                        img.onerror = function() { if (++cargados === total) dibujarYExportar(); };
                        img.src = 'https://mt1.google.com/vt/lyrs=s&x='+tx2+'&y='+ty3+'&z='+zoom;
                    })(tx, ty2);
                }
            }

            function dibujarYExportar() {
                document.getElementById('status').innerText = '✏️ Dibujando polígono…';
                var p = marcadores.map(function(m) { return m.getLatLng(); });

                if (curvasInfo) {
                    mCtx.lineCap = 'round';
                    curvasInfo.niveles.forEach(function(n) {
                        mCtx.beginPath();
                        n.segs.forEach(function(sg) {
                            var a = ll2px(sg[0], sg[1]), b = ll2px(sg[2], sg[3]);
                            mCtx.moveTo(a.x, a.y); mCtx.lineTo(b.x, b.y);
                        });
                        mCtx.strokeStyle = n.principal ? 'rgba(255,255,255,0.95)' : 'rgba(191,233,255,0.85)';
                        mCtx.lineWidth = n.principal ? 4 : 2;
                        mCtx.stroke();
                    });
                    mCtx.font = 'bold 18px sans-serif';
                    mCtx.textAlign = 'center'; mCtx.textBaseline = 'middle';
                    curvasInfo.niveles.forEach(function(n) {
                        if (!n.principal) return;
                        var e = ll2px(n.etiqueta[0], n.etiqueta[1]);
                        mCtx.strokeStyle = 'rgba(0,0,0,0.85)'; mCtx.lineWidth = 4;
                        mCtx.strokeText(n.z + ' m', e.x, e.y);
                        mCtx.fillStyle = '#fff'; mCtx.fillText(n.z + ' m', e.x, e.y);
                    });
                }

                if (p.length > 2) {
                    var pts = p.map(function(ll) { return ll2px(ll.lat, ll.lng); });
                    mCtx.beginPath(); mCtx.moveTo(pts[0].x, pts[0].y);
                    for (var i=1; i<pts.length; i++) mCtx.lineTo(pts[i].x, pts[i].y);
                    mCtx.closePath();
                    mCtx.strokeStyle = '#f1c40f'; mCtx.lineWidth = 6; mCtx.stroke();
                    mCtx.fillStyle = 'rgba(241,196,15,0.18)'; mCtx.fill();
                } else if (p.length === 2) {
                    var pts = p.map(function(ll) { return ll2px(ll.lat, ll.lng); });
                    mCtx.beginPath(); mCtx.moveTo(pts[0].x, pts[0].y); mCtx.lineTo(pts[1].x, pts[1].y);
                    mCtx.strokeStyle = '#f1c40f'; mCtx.lineWidth = 6; mCtx.stroke();
                }

                mCtx.font = 'bold 20px sans-serif';
                mCtx.textAlign = 'center';
                mCtx.textBaseline = 'alphabetic';
                for (var i=0; i<p.length; i++) {
                    var j = (i+1)%p.length;
                    if (p.length < 3 && j === 0) continue;
                    var pt1 = ll2px(p[i].lat, p[i].lng), pt2 = ll2px(p[j].lat, p[j].lng);
                    var mx = (pt1.x+pt2.x)/2, my = (pt1.y+pt2.y)/2;
                    var R=6371000, dLat=(p[j].lat-p[i].lat)*Math.PI/180, dLon=(p[j].lng-p[i].lng)*Math.PI/180;
                    var a = Math.sin(dLat/2)*Math.sin(dLat/2) + Math.cos(p[i].lat*Math.PI/180)*Math.cos(p[j].lat*Math.PI/180)*Math.sin(dLon/2)*Math.sin(dLon/2);
                    var dist = R*2*Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
                    mCtx.strokeStyle = 'rgba(255,255,255,1)'; mCtx.lineWidth = 5;
                    mCtx.strokeText(dist.toFixed(1)+' m', mx, my-10);
                    mCtx.fillStyle = '#1a252f'; mCtx.fillText(dist.toFixed(1)+' m', mx, my-10);
                }

                mCtx.font = 'bold 18px sans-serif';
                mCtx.textAlign = 'center'; mCtx.textBaseline = 'middle';
                p.forEach(function(ll, i) {
                    var pt = ll2px(ll.lat, ll.lng), lbl = String.fromCharCode(65+i);
                    mCtx.beginPath(); mCtx.arc(pt.x, pt.y, 18, 0, Math.PI*2);
                    mCtx.fillStyle = '#e74c3c'; mCtx.fill();
                    mCtx.strokeStyle = '#fff'; mCtx.lineWidth = 3; mCtx.stroke();
                    mCtx.fillStyle = '#fff'; mCtx.fillText(lbl, pt.x, pt.y);
                });

                mCtx.font = 'bold 24px sans-serif';
                mCtx.textAlign = 'left'; mCtx.textBaseline = 'top';
                mCtx.strokeStyle = 'rgba(0,0,0,0.7)'; mCtx.lineWidth = 5;
                mCtx.strokeText('N ↑', 18, 18); mCtx.fillStyle = '#fff'; mCtx.fillText('N ↑', 18, 18);

                document.getElementById('status').innerText = '📄 Generando PDF…';
                var jsPDF = window.jspdf.jsPDF;
                var doc = new jsPDF({ orientation: 'landscape', unit: 'mm', format: 'a4' });
                var PW = 297, PH = 210, M = 8;

                doc.setFillColor(44,62,80); doc.rect(0,0,PW,16,'F');
                doc.setTextColor(255,255,255);
                doc.setFontSize(13); doc.setFont('helvetica','bold'); doc.text('Topografía Pro v2.1 — ObraTudela', M, 10.5);
                doc.setFontSize(10); doc.setFont('helvetica','normal'); doc.text('www.obratudela.com · 607 444 903', 120, 10.5);
                doc.text(new Date().toLocaleDateString('es-ES'), PW-M, 10.5, {align:'right'});

                var mapaY = 18, mapaH = PH-mapaY-M, tablaW = 80;
                var mapaW = PW-M*2-tablaW-4;
                var pxNW = ll2px(nw.lat, nw.lng), pxSE = ll2px(se.lat, se.lng);
                // Margen pequeño alrededor de la parcela (6 % de su tamaño, mínimo 24 px) para que ocupe casi toda la hoja
                var pad = Math.max(24, Math.round(Math.max(pxSE.x - pxNW.x, pxSE.y - pxNW.y) * 0.06));
                var cx = Math.max(0, pxNW.x-pad), cy = Math.max(0, pxNW.y-pad);
                var cw = Math.min(mc.width, pxSE.x+pad)-cx, ch = Math.min(mc.height, pxSE.y+pad)-cy;
                var crop = document.createElement('canvas');
                crop.width = cw; crop.height = ch;
                crop.getContext('2d').drawImage(mc, cx, cy, cw, ch, 0, 0, cw, ch);
                var escH = (ch/cw)*mapaW, mapaWfinal, mapaHfinal;
                if (escH <= mapaH) { mapaWfinal = mapaW; mapaHfinal = escH; }
                else { mapaHfinal = mapaH; mapaWfinal = (cw/ch)*mapaH; }

                doc.addImage(crop.toDataURL('image/jpeg', 0.95), 'JPEG', M, mapaY, mapaWfinal, mapaHfinal);
                doc.setDrawColor(80,80,80); doc.setLineWidth(0.3); doc.rect(M, mapaY, mapaWfinal, mapaHfinal);

                var tx0 = M+mapaWfinal+4, ty = mapaY;
                var areaText = document.getElementById('areaDisplay').innerText;
                doc.setFontSize(10); doc.setFont('helvetica','bold'); doc.setTextColor(44,62,80);
                doc.text('Superficie:', tx0, ty+5); ty += 7;
                doc.setFontSize(9); doc.setTextColor(39,174,96); doc.text(areaText, tx0, ty+4); ty += 7;
                if (refCatastral) {
                    doc.setFontSize(8); doc.setFont('helvetica','normal'); doc.setTextColor(60,60,60);
                    doc.setFont('helvetica','bold'); doc.text('Ref. catastral: ' + refCatastral, tx0, ty+3); ty += 4;
                    doc.setFont('helvetica','normal'); doc.setFontSize(7.5);
                    datosFicha().forEach(function(par) {
                        doc.splitTextToSize(par[0] + ': ' + par[1], tablaW).forEach(function(l) { doc.text(l, tx0, ty+3); ty += 3.4; });
                    });
                    ty += 1;
                    doc.setFontSize(6.5); doc.setTextColor(120,120,120);
                    doc.text('Fuente: Dirección General del Catastro', tx0, ty+3); ty += 5;
                }
                if (curvasInfo) {
                    doc.setFontSize(8); doc.setFont('helvetica','normal'); doc.setTextColor(60,60,60);
                    doc.text('Curvas de nivel cada ' + curvasInfo.eq + ' m', tx0, ty+3); ty += 4;
                    doc.text('Cotas: ' + curvasInfo.zmin.toFixed(1) + ' a ' + curvasInfo.zmax.toFixed(1) + ' m (aprox.)', tx0, ty+3); ty += 4;
                    doc.setFontSize(6.5); doc.setTextColor(120,120,120);
                    doc.text('Fuente: MDT05, IGN-CNIG (CC BY 4.0)', tx0, ty+3); ty += 5;
                }
                ty += 2;
                doc.setFillColor(44,62,80); doc.rect(tx0, ty, tablaW, 7, 'F');
                doc.setTextColor(255,255,255); doc.setFontSize(8); doc.setFont('helvetica','bold');
                var conCota = !!curvasInfo;
                var colX = conCota ? [tx0+1, tx0+7, tx0+27, tx0+47, tx0+62] : [tx0+1, tx0+8, tx0+33, tx0+58];
                (conCota ? ['Vért.','Latitud','Longitud','Cota','Fuente'] : ['Vért.','Latitud','Longitud','Fuente']).forEach(function(h,i){ doc.text(h, colX[i], ty+5); });
                ty += 7;
                doc.setFont('helvetica','normal'); doc.setFontSize(8);
                marcadores.forEach(function(m, i) {
                    var ll = m.getLatLng(), lbl = String.fromCharCode(65+i);
                    if (i%2===0) { doc.setFillColor(245,245,245); doc.rect(tx0, ty, tablaW, 6, 'F'); }
                    doc.setTextColor(50,50,50);
                    var cotaV = conCota ? curvasInfo.cotasVertices[i] : NaN;
                    var celdas = [lbl, ll.lat.toFixed(6), ll.lng.toFixed(6)];
                    if (conCota) celdas.push(isNaN(cotaV) ? '—' : cotaV.toFixed(1) + ' m');
                    celdas.push(m._fuente||'—');
                    celdas.forEach(function(v,c){ doc.text(v, colX[c], ty+4.5); });
                    ty += 6;
                });
                doc.setFontSize(7); doc.setTextColor(150,150,150);
                doc.text('ObraTudela · www.obratudela.com · 607 444 903', PW/2, PH-3, {align:'center'});

                if (curvasInfo) _paginaTopografica(doc, PW, PH, M);

                var pdfBlob = doc.output('blob');
                var fileName = 'parcela_'+new Date().toISOString().slice(0,10)+'.pdf';

                var waLineas = marcadores.map(function(m, i) {
                    var ll = m.getLatLng();
                    return String.fromCharCode(65+i) + ': ' + ll.lat.toFixed(6) + ', ' + ll.lng.toFixed(6);
                }).join('\n');
                var waMsg = encodeURIComponent(
                    '📐 NUEVA MEDICIÓN DE PARCELA\n' +
                    '📅 ' + new Date().toLocaleDateString('es-ES') + '\n' +
                    '📊 Superficie: ' + areaText + '\n' +
                    '📍 Vértices:\n' + waLineas
                );

                var pdfFile = null;
                try { pdfFile = new File([pdfBlob], fileName, { type: 'application/pdf' }); } catch(_) {}

                if (pdfFile && navigator.canShare && navigator.canShare({ files: [pdfFile] })) {
                    document.getElementById('status').innerText = '📤 Abriendo panel para compartir…';
                    navigator.share({
                        files: [pdfFile],
                        title: 'Plano de parcela — ObraTudela',
                        text: '📐 Medición de parcela · Superficie: ' + areaText
                    }).then(function() {
                        document.getElementById('status').innerText = '✅ Plano compartido.';
                    }).catch(function(err) {
                        if (err && err.name === 'AbortError') {
                            document.getElementById('status').innerText = '✅ PDF generado correctamente.';
                        } else {
                            document.getElementById('status').innerText = '⚠️ No se pudo compartir: ' + (err && err.message || 'error desconocido');
                        }
                    });
                } else {
                    var url = URL.createObjectURL(pdfBlob);
                    var win = window.open(url, '_blank');
                    if (!win) {
                        var a = document.createElement('a');
                        a.href = url; a.download = fileName; a.click();
                    }
                    setTimeout(function() { URL.revokeObjectURL(url); }, 30000);
                    document.getElementById('status').innerText = '✅ PDF generado correctamente.';
                    setTimeout(function() {
                        window.open('https://wa.me/34607444903?text=' + waMsg, '_blank');
                    }, 1000);
                }
            }
        }, 900);
    }

    // Página 2 del PDF: dibujo topográfico limpio (sin satélite) con curvas de nivel, en vectorial
    function _paginaTopografica(doc, PW, PH, M) {
        var p = marcadores.map(function(m) { return m.getLatLng(); });
        doc.addPage();
        doc.setFillColor(44,62,80); doc.rect(0,0,PW,16,'F');
        doc.setTextColor(255,255,255);
        doc.setFontSize(13); doc.setFont('helvetica','bold'); doc.text('Plano topográfico — curvas de nivel', M, 10.5);
        doc.setFontSize(10); doc.setFont('helvetica','normal');
        doc.text(new Date().toLocaleDateString('es-ES'), PW-M, 10.5, {align:'right'});

        // Proyección local en metros (equirectangular, válida para una parcela)
        var latMed = p.reduce(function(a, q) { return a + q.lat; }, 0) / p.length;
        var kx = Math.cos(latMed * Math.PI / 180), MD = 111320;
        var lons = p.map(function(q) { return q.lng; }), lats = p.map(function(q) { return q.lat; });
        var lon0 = Math.min.apply(null, lons), lat1 = Math.max.apply(null, lats);
        var anchoM = (Math.max.apply(null, lons) - lon0) * kx * MD;
        var altoM  = (lat1 - Math.min.apply(null, lats)) * MD;

        var areaX = M + 8, areaY = 28, areaW = PW - M * 2 - 70 - 16, areaH = PH - areaY - M - 8;
        // Escala estándar (la mayor que cabe en la hoja): impreso al 100 %, 1 mm de la hoja = N mm del terreno
        var escalasStd = [100, 125, 150, 200, 250, 300, 400, 500, 600, 750, 800, 1000, 1250, 1500, 2000, 2500, 3000, 4000, 5000,
            6000, 7500, 10000, 12500, 15000, 20000, 25000, 30000, 40000, 50000];
        var minN = Math.max(anchoM * 1000 / areaW, altoM * 1000 / areaH);
        var escalaN = escalasStd.filter(function(n) { return n >= minN; })[0] || Math.ceil(minN / 1000) * 1000;
        var esc = 1000 / escalaN; // mm de hoja por metro de terreno
        var ox = areaX + (areaW - anchoM * esc) / 2, oy = areaY + (areaH - altoM * esc) / 2;
        function X(lng) { return ox + (lng - lon0) * kx * MD * esc; }
        function Y(lat) { return oy + (lat1 - lat) * MD * esc; }

        doc.setDrawColor(200,200,200); doc.setLineWidth(0.3);
        doc.rect(M, 20, PW - M * 2 - 70, PH - 20 - M);

        // Curvas de nivel (marrón: finas las normales, gruesas las principales)
        doc.setLineCap('round'); doc.setLineJoin('round');
        doc.setDrawColor(150,100,50);
        curvasInfo.niveles.forEach(function(n) {
            doc.setLineWidth(n.principal ? 0.35 : 0.15);
            n.segs.forEach(function(sg) { doc.line(X(sg[1]), Y(sg[0]), X(sg[3]), Y(sg[2])); });
        });
        doc.setFontSize(7); doc.setFont('helvetica','bold'); doc.setTextColor(110,70,30);
        curvasInfo.niveles.forEach(function(n) {
            if (n.principal) doc.text(String(n.z), X(n.etiqueta[1]), Y(n.etiqueta[0]), {align:'center'});
        });

        // Punto más alto y más bajo
        [[curvasInfo.posMax, curvasInfo.zmax, 'Máx', [192,57,43], -1], [curvasInfo.posMin, curvasInfo.zmin, 'Mín', [36,113,163], 1]].forEach(function(e) {
            var ex = X(e[0][1]), ey = Y(e[0][0]), s = e[4];
            doc.setFillColor(e[3][0], e[3][1], e[3][2]); doc.setDrawColor(255,255,255); doc.setLineWidth(0.3);
            doc.triangle(ex, ey + s * 2.4, ex - 2.4, ey - s * 1.8, ex + 2.4, ey - s * 1.8, 'FD');
            doc.setFontSize(8); doc.setFont('helvetica','bold'); doc.setTextColor(e[3][0], e[3][1], e[3][2]);
            doc.text(e[2] + ' ' + e[1].toFixed(1) + ' m', ex, ey + (s < 0 ? -3.5 : 6), {align:'center'});
        });

        // Perímetro, distancias y vértices
        doc.setDrawColor(200,30,30); doc.setLineWidth(0.7);
        for (var i = 0; i < p.length; i++) {
            var j = (i + 1) % p.length;
            doc.line(X(p[i].lng), Y(p[i].lat), X(p[j].lng), Y(p[j].lat));
            var dx = (p[j].lng - p[i].lng) * kx * MD, dy = (p[j].lat - p[i].lat) * MD;
            doc.setFontSize(7.5); doc.setFont('helvetica','normal'); doc.setTextColor(40,40,40);
            // Distancia fuera de la parcela y girada a lo largo del lado, para que la línea no la tape
            var sx1 = X(p[i].lng), sy1 = Y(p[i].lat), sx2 = X(p[j].lng), sy2 = Y(p[j].lat);
            var lado = Math.sqrt((sx2-sx1)*(sx2-sx1) + (sy2-sy1)*(sy2-sy1)) || 1;
            var nx = -(sy2 - sy1) / lado, ny = (sx2 - sx1) / lado;
            var cxm = p.reduce(function(a, q) { return a + X(q.lng); }, 0) / p.length, cym = p.reduce(function(a, q) { return a + Y(q.lat); }, 0) / p.length;
            var mxm = (sx1 + sx2) / 2, mym = (sy1 + sy2) / 2;
            if ((mxm - cxm) * nx + (mym - cym) * ny < 0) { nx = -nx; ny = -ny; }
            var ang = Math.atan2(sy2 - sy1, sx2 - sx1) * 180 / Math.PI;
            if (ang > 90 || ang < -90) ang += 180;
            var off = 3, dist = Math.sqrt(dx*dx + dy*dy).toFixed(1) + ' m';
            // el texto se alinea por su base: se recoloca para que quede centrado sobre el punto
            var rad = ang * Math.PI / 180, mitad = doc.getTextWidth(dist) / 2;
            doc.text(dist, mxm + nx * off - Math.cos(rad) * mitad, mym + ny * off - Math.sin(rad) * mitad + 1, {angle: -ang});
        }
        p.forEach(function(q, i) {
            doc.setFillColor(231,76,60); doc.setDrawColor(255,255,255); doc.setLineWidth(0.4);
            doc.circle(X(q.lng), Y(q.lat), 2.6, 'FD');
            doc.setTextColor(255,255,255); doc.setFontSize(8); doc.setFont('helvetica','bold');
            doc.text(String.fromCharCode(65 + i), X(q.lng), Y(q.lat) + 1, {align:'center'});
        });

        // Panel derecho: datos, norte y escala
        var px = PW - M - 66, py = 24;
        doc.setTextColor(44,62,80); doc.setFont('helvetica','bold'); doc.setFontSize(10);
        doc.text('Superficie', px, py); py += 5;
        doc.setFont('helvetica','normal'); doc.setFontSize(9); doc.setTextColor(39,174,96);
        doc.text(document.getElementById('areaDisplay').innerText, px, py); py += 8;
        doc.setTextColor(60,60,60); doc.setFontSize(9);
        doc.text('Equidistancia: ' + curvasInfo.eq + ' m', px, py); py += 5;
        doc.text('Cota mínima: ' + curvasInfo.zmin.toFixed(1) + ' m', px, py); py += 5;
        doc.text('Cota máxima: ' + curvasInfo.zmax.toFixed(1) + ' m', px, py); py += 5;
        doc.text('Desnivel: ' + (curvasInfo.zmax - curvasInfo.zmin).toFixed(1) + ' m', px, py); py += 7;

        // Vértices con su cota
        doc.setFont('helvetica','bold'); doc.setFontSize(8); doc.setTextColor(44,62,80);
        if (p.length <= 10) {
            doc.text('Vért.   Latitud        Longitud        Cota', px, py); py += 1.5;
            doc.setDrawColor(200,200,200); doc.setLineWidth(0.2); doc.line(px, py, px + 66, py); py += 3.5;
            doc.setFont('helvetica','normal'); doc.setFontSize(7.5); doc.setTextColor(50,50,50);
            p.forEach(function(q, i) {
                var cota = curvasInfo.cotasVertices[i];
                doc.text(String.fromCharCode(65 + i), px + 1, py);
                doc.text(q.lat.toFixed(6), px + 9, py);
                doc.text(q.lng.toFixed(6), px + 29, py);
                doc.text(isNaN(cota) ? '—' : cota.toFixed(1) + ' m', px + 66, py, {align:'right'});
                py += 4;
            });
        } else {
            // Muchos vértices: tabla compacta de 3 columnas (vértice y cota), para que quepa en la hoja.
            // Las coordenadas completas están en la tabla de la página 1 del plano.
            doc.text('Vértice · cota', px, py); py += 1.5;
            doc.setDrawColor(200,200,200); doc.setLineWidth(0.2); doc.line(px, py, px + 66, py); py += 3.5;
            doc.setFont('helvetica','normal'); doc.setFontSize(7.5); doc.setTextColor(50,50,50);
            var filas = Math.ceil(p.length / 3);
            p.forEach(function(q, i) {
                var cota = curvasInfo.cotasVertices[i];
                var col = Math.floor(i / filas), fila = i % filas;
                doc.text(String.fromCharCode(65 + i) + '  ' + (isNaN(cota) ? '—' : cota.toFixed(1) + ' m'), px + 1 + col * 22, py + fila * 3.6);
            });
            py += filas * 3.6;
        }
        py += 4;
        doc.setFontSize(7); doc.setTextColor(120,120,120);
        doc.text('Curvas de nivel aproximadas a partir del MDT05', px, py); py += 3.5;
        doc.text('(rejilla de 5 m) del IGN-CNIG, CC BY 4.0.', px, py); py += 3.5;
        doc.text('No sustituye a un levantamiento topográfico.', px, py); py += 12;

        doc.setDrawColor(44,62,80); doc.setFillColor(44,62,80); doc.setLineWidth(0.5);
        // Rosa de los vientos: norte (N) arriba, destacado; S abajo, E a la derecha y O a la izquierda
        var rcx = px + 18, rcy = py + 12, rr = 10;
        doc.line(rcx, rcy - rr, rcx, rcy + rr); doc.line(rcx - rr, rcy, rcx + rr, rcy);
        doc.setLineWidth(0.3);
        doc.triangle(rcx, rcy + rr, rcx - 2.5, rcy, rcx + 2.5, rcy, 'S');
        doc.triangle(rcx + rr, rcy, rcx, rcy - 2.5, rcx, rcy + 2.5, 'S');
        doc.triangle(rcx - rr, rcy, rcx, rcy - 2.5, rcx, rcy + 2.5, 'S');
        doc.triangle(rcx, rcy - rr, rcx - 2.5, rcy, rcx + 2.5, rcy, 'F');
        doc.setTextColor(44,62,80); doc.setFont('helvetica','bold');
        doc.setFontSize(11); doc.text('N', rcx, rcy - rr - 1.5, {align:'center'});
        doc.setFontSize(9);
        doc.text('S', rcx, rcy + rr + 4, {align:'center'});
        doc.text('E', rcx + rr + 3, rcy + 1.2, {align:'center'});
        doc.text('O', rcx - rr - 3, rcy + 1.2, {align:'center'});
        py += 32;
        // Escala numérica y regla graduada (para medir con regla o compás)
        doc.setFont('helvetica','bold'); doc.setFontSize(11); doc.setTextColor(44,62,80);
        doc.text('Escala 1:' + escalaN.toLocaleString('es-ES'), px, py); py += 4;
        doc.setFont('helvetica','normal'); doc.setFontSize(7); doc.setTextColor(120,120,120);
        doc.text('Imprimir al 100 % (tamaño real, sin ajustar a la página)', px, py); py += 6;
        var largo = [5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000].filter(function(l) { return l * esc <= 60; }).pop() || 5;
        var tramos = 5, wT = largo * esc / tramos;
        doc.setDrawColor(44,62,80); doc.setLineWidth(0.25);
        for (var k = 0; k < tramos; k++) {
            if (k % 2 === 0) doc.setFillColor(44,62,80); else doc.setFillColor(255,255,255);
            doc.rect(px + k * wT, py, wT, 2, 'FD');
        }
        doc.setFont('helvetica','normal'); doc.setFontSize(7.5); doc.setTextColor(60,60,60);
        for (var k2 = 0; k2 <= tramos; k2++) {
            var v = largo * k2 / tramos;
            doc.text(String(Math.round(v * 10) / 10) + (k2 === tramos ? ' m' : ''), px + k2 * wT, py + 5.5, {align:'center'});
        }
        py += 9;
        doc.setFontSize(7); doc.setTextColor(120,120,120);
        doc.text('1 cm en la hoja = ' + (escalaN / 100).toLocaleString('es-ES') + ' m en el terreno', px, py);

        doc.setFontSize(7); doc.setTextColor(150,150,150);
        doc.text('ObraTudela · www.obratudela.com · 607 444 903', PW/2, PH-3, {align:'center'});
    }

    function cerrarIntro() {
        document.getElementById('introOverlay').style.display = 'none';
        try { localStorage.setItem('topo_intro', '1'); } catch(_) {}
        if (!seguirActivo) activarSeguir();
    }

    try {
        if (localStorage.getItem('topo_intro')) {
            document.getElementById('introOverlay').style.display = 'none';
            activarSeguir();
        }
    } catch(_) {}

    async function borrarTodo() {
        if (await dlgConfirm("¿Borrar todos los puntos?")) {
            marcadores.forEach(function(m) { map.removeLayer(m); });
            marcadores = [];
            olvidarCatastro(); salirCatastro();
            if (poligono) { map.removeLayer(poligono); poligono = null; }
            if (seguirActivo) desactivarSeguir();
            calcularTodo();
            map.setView([40, -3], 5);
            document.getElementById('status').innerText = 'Borrado.';
        }
    }

    document.addEventListener("DOMContentLoaded", () => {
        const btnCerrarIntro = document.getElementById('btnCerrarIntro');
        if (btnCerrarIntro) btnCerrarIntro.addEventListener('click', cerrarIntro);

        const btnSeguir = document.getElementById('btnSeguir');
        if (btnSeguir) btnSeguir.addEventListener('click', toggleSeguir);

        const btnManualPunto = document.querySelector('.btn-add');
        if (btnManualPunto) btnManualPunto.addEventListener('click', manualPunto);

        const btnCatastro = document.getElementById('btnCatastro');
        if (btnCatastro) btnCatastro.addEventListener('click', toggleCatastro);

        const btnCurvas = document.getElementById('btnCurvas');
        if (btnCurvas) btnCurvas.addEventListener('click', toggleCurvas);
        document.getElementById('btnDibujoCerrar').addEventListener('click', cerrarDibujo);
        document.getElementById('btnDibujoPDF').addEventListener('click', descargarDibujoPDF);
        document.addEventListener('keydown', function(e) { if (e.key === 'Escape') cerrarDibujo(); });

        const btnGenerarPlano = document.querySelector('.btn-print');
        if (btnGenerarPlano) btnGenerarPlano.addEventListener('click', generarPlanoJPG);

        const btnBorrarTodo = document.querySelector('.btn-borrar');
        if (btnBorrarTodo) btnBorrarTodo.addEventListener('click', borrarTodo);
    });
