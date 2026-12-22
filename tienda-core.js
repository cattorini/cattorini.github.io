/* tienda-core.js — lógica compartida por las páginas públicas de Cattorini
 * (index.html, tienda.html, producto.html, seguimiento*.html).
 *
 * Antes este código estaba duplicado en tienda.html y producto.html y las dos
 * copias divergían. Acá vive UNA sola versión de:
 *  - escape/normalización de datos que vienen de productos.json, Firestore o
 *    del usuario (XSS),
 *  - generación de códigos (pedido / solicitud / trámite) con
 *    crypto.getRandomValues,
 *  - el checkout atómico (pedido + descuento de stock + movimientos en UNA
 *    transacción, idempotente por código),
 *  - la validación del perfil mayorista contra mayoristas_activos/{sha256}
 *    (fail-closed),
 *  - la espera de ubicaciones.js (carga con `defer` y puede llegar tarde).
 *
 * Modelo de datos y reglas: ver tests/rules/reference/firestore.rules.objetivo.
 */
(function () {
  'use strict';

  /* ================= Escape / sanitización ================= */

  function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  }

  /* Nombre de archivo de imagen de productos.json → ruta segura dentro de
     ./img/. Cualquier cosa que no sea un nombre de archivo simple (comillas,
     paréntesis, "../", "javascript:", etc.) se descarta. */
  function imgSrc(nombre) {
    const n = String(nombre || '');
    if (!/^[A-Za-z0-9][A-Za-z0-9._ -]{0,150}$/.test(n) || n.includes('..')) return '';
    return './img/' + encodeURIComponent(n);
  }

  /* Igual que imgSrc pero listo para style.backgroundImage */
  function cssUrl(nombre) {
    const src = imgSrc(nombre);
    return src ? 'url("' + src + '")' : '';
  }

  /* Número de WhatsApp: solo dígitos (evita inyectar rutas/params en wa.me) */
  function waNum(s) {
    return String(s || '').replace(/[^0-9]/g, '').slice(0, 20);
  }

  function waLink(numero, texto) {
    const n = waNum(numero);
    if (!n) return '';
    return 'https://wa.me/' + n + (texto ? '?text=' + encodeURIComponent(texto) : '');
  }

  function sanitizeInput(s, max) {
    if (!s) return '';
    return String(s).slice(0, max || 200).replace(/[<>]/g, '').trim();
  }

  /* ================= Códigos ================= */

  /* Sin caracteres ambiguos: ni 0/O, ni 1/I/L. 31 símbolos. */
  const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const LARGO_CODIGO = 10;

  function genCodigo(largo) {
    const n = largo || LARGO_CODIGO;
    const out = [];
    /* Rechazo de bytes >= 248 (31*8) para que la distribución sea uniforme */
    while (out.length < n) {
      const buf = new Uint8Array(n * 2);
      crypto.getRandomValues(buf);
      for (let i = 0; i < buf.length && out.length < n; i++) {
        if (buf[i] < 248) out.push(ALFABETO[buf[i] % ALFABETO.length]);
      }
    }
    return out.join('');
  }

  /* Lo que escribe el cliente → como está guardado (mayúsculas, sin espacios,
     sin '#', guiones normalizados). */
  function normalizarCodigo(s) {
    return String(s || '').toUpperCase().replace(/[\s#]/g, '').replace(/[‐-―−]/g, '-');
  }

  const RE_CODIGO_PEDIDO = /^[A-Z0-9]{10,20}$/;
  const RE_CODIGO_SOLICITUD = /^MAY-[A-Z0-9]{10,20}$/;

  /* ================= SHA-256 ================= */

  async function sha256(str) {
    const buf = new TextEncoder().encode(str);
    const hash = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(hash)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  /* ================= Perfil mayorista ================= */

  const LS_PERFIL = 'catt_perfil';
  const LS_HASH = 'catt_codigo_valido_hash';
  const LS_MAY_DATA = 'catt_mayorista_data';

  /* Revalida el perfil mayorista guardado en este dispositivo contra
     mayoristas_activos/{hash}. FAIL-CLOSED: si el doc no existe, si no hay
     Firestore o si la lectura falla, NO se mantiene el perfil.
     Devuelve { ok, motivo } con motivo: 'no-mayorista' | 'sin-codigo' |
     'revocado' | 'error'. */
  async function validarMayoristaPersistido(db) {
    if (localStorage.getItem(LS_PERFIL) !== 'mayorista') return { ok: true, motivo: 'no-mayorista' };
    const hash = localStorage.getItem(LS_HASH) || '';
    if (!/^[0-9a-f]{64}$/.test(hash)) return { ok: false, motivo: 'sin-codigo' };
    if (!db) return { ok: false, motivo: 'error' };
    try {
      const doc = await db.collection('mayoristas_activos').doc(hash).get();
      if (!doc.exists) return { ok: false, motivo: 'revocado' };
      const data = doc.data() || {};
      localStorage.setItem(LS_MAY_DATA, JSON.stringify(data));
      return { ok: true, motivo: 'ok', data };
    } catch (e) {
      console.warn('No se pudo verificar el código mayorista:', e && e.message);
      return { ok: false, motivo: 'error' };
    }
  }

  /* Busca un código ingresado por el mayorista. Devuelve
     { ok:true, hash, data } | { ok:false, motivo:'invalido'|'error' }.
     No hay más código "maestro": solo códigos individuales. */
  async function verificarCodigoMayorista(db, codigoIngresado) {
    const crudo = String(codigoIngresado || '').trim();
    if (!crudo) return { ok: false, motivo: 'invalido' };
    if (!db) return { ok: false, motivo: 'error' };
    const candidatos = [crudo];
    const norm = crudo.toUpperCase().replace(/\s+/g, '');
    if (norm !== crudo) candidatos.push(norm);
    try {
      for (const c of candidatos) {
        const hash = await sha256(c);
        const doc = await db.collection('mayoristas_activos').doc(hash).get();
        if (doc.exists) return { ok: true, hash, data: doc.data() || {} };
      }
      return { ok: false, motivo: 'invalido' };
    } catch (e) {
      console.warn('No se pudo consultar mayoristas_activos:', e && e.message);
      return { ok: false, motivo: 'error' };
    }
  }

  const MSG_NO_VERIFICADO = 'No pudimos verificar tu código, probá de nuevo.';

  /* ================= Checkout atómico ================= */

  /* Tope por producto y por pedido: cantidad de combinaciones talle/color
     distintas que se descuentan de un mismo stock/{id}. Tiene que coincidir
     con el tope de `descuento` en firestore.rules (Firestore corta en 1000
     expresiones evaluadas por documento; con 12 entra holgado).
     TEMPORAL: cuando el stock lo descuente el Worker de pagos se levanta.
     Pedidos que lo superan se arman por WhatsApp (pedidoPorWhatsApp). */
  const MAX_VARIANTES_POR_PRODUCTO = 12;
  /* firestore.rules: movimientos.delta >= -100 */
  const MAX_UNIDADES_POR_VARIANTE = 100;
  /* firestore.rules: pedidos.items.size() <= 100 */
  const MAX_ITEMS_POR_PEDIDO = 100;

  class ErrorCheckout extends Error {
    constructor(msg, extra) {
      super(msg); this.name = 'ErrorCheckout'; this.paraCliente = true;
      /* requiereWhatsApp: el pedido no se puede enviar online, se arma por WhatsApp */
      if (extra) Object.assign(this, extra);
    }
  }

  /* Agrupa los items con color (= bajo control de stock) por producto y por
     variante talle/color. Items sin color (productos sin stock cargado) no
     tocan stock (compatibilidad con el catálogo viejo). */
  function agruparVariantes(cart) {
    const porProducto = new Map();
    for (const i of cart) {
      if (!i || !i.color) continue;
      const id = String(i.id);
      if (!porProducto.has(id)) porProducto.set(id, { nombre: i.nombre, vars: new Map() });
      const g = porProducto.get(id);
      const k = String(i.talle) + '\u0000' + String(i.color);
      const prev = g.vars.get(k);
      g.vars.set(k, { talle: String(i.talle), color: String(i.color), qty: (prev ? prev.qty : 0) + i.qty });
    }
    return porProducto;
  }

  /* Validaciones previas (sin red). Tira ErrorCheckout con mensaje claro. */
  function validarCarrito(cart) {
    if (!Array.isArray(cart) || !cart.length) throw new ErrorCheckout('Tu pedido está vacío.');
    if (cart.length > MAX_ITEMS_POR_PEDIDO) {
      throw new ErrorCheckout(`Un pedido puede tener hasta ${MAX_ITEMS_POR_PEDIDO} renglones. Dividilo en dos pedidos.`);
    }
    for (const i of cart) {
      if (!Number.isInteger(i.qty) || i.qty < 1 || i.qty > 9999) {
        throw new ErrorCheckout('Hay una cantidad inválida en el carrito. Revisala y probá de nuevo.');
      }
    }
    const grupos = agruparVariantes(cart);
    for (const g of grupos.values()) {
      if (g.vars.size > MAX_VARIANTES_POR_PRODUCTO) {
        throw new ErrorCheckout(
          `Tu pedido tiene ${g.vars.size} combinaciones de talle y color de "${g.nombre}". ` +
          `Los pedidos de más de ${MAX_VARIANTES_POR_PRODUCTO} combinaciones de una misma prenda los armamos ` +
          'por WhatsApp: te dejamos el pedido completo listo para enviar y lo cargamos nosotros.',
          { requiereWhatsApp: true, producto: g.nombre, combinaciones: g.vars.size });
      }
      for (const v of g.vars.values()) {
        if (v.qty > MAX_UNIDADES_POR_VARIANTE) {
          throw new ErrorCheckout(
            `Para más de ${MAX_UNIDADES_POR_VARIANTE} unidades de "${g.nombre}" talle ${v.talle} ${v.color} ` +
            'en un solo pedido, escribinos por WhatsApp y lo cargamos nosotros.');
        }
      }
    }
    return grupos;
  }

  /* Crea pedidos/{codigo} + descuenta stock + registra movimientos en UNA
     transacción. Si cualquier cosa falla, no queda nada a medias.
     Idempotente: si pedidos/{codigo} ya existe (reintento después de un
     error de red con el MISMO código), no crea nada nuevo y devuelve
     { yaExistia: true }.
     Devuelve { codigo, yaExistia, resultantes } donde resultantes[id][talle\0color]
     es la cantidad que quedó. */
  async function crearPedidoAtomico(db, FieldValue, codigo, payload, cart) {
    if (!RE_CODIGO_PEDIDO.test(codigo)) throw new Error('código de pedido inválido');
    const grupos = validarCarrito(cart);
    const pedidoRef = db.collection('pedidos').doc(codigo);
    const ids = [...grupos.keys()];
    const stockRefs = ids.map(id => db.collection('stock').doc(id));

    return db.runTransaction(async (tx) => {
      const pedidoSnap = await tx.get(pedidoRef);
      if (pedidoSnap.exists) return { codigo, yaExistia: true, resultantes: {} };

      const snaps = await Promise.all(stockRefs.map(r => tx.get(r)));
      const resultantes = {};
      const updates = [];

      ids.forEach((id, idx) => {
        const g = grupos.get(id);
        const snap = snaps[idx];
        const actuales = (snap.exists && snap.data() && snap.data().variantes) || {};
        /* Copia profunda: solo se modifican las cantidades declaradas. */
        const variantes = JSON.parse(JSON.stringify(actuales));
        const descuento = [];
        resultantes[id] = {};
        for (const v of g.vars.values()) {
          const porTalle = variantes[v.talle];
          const entrada = porTalle && typeof porTalle === 'object' ? porTalle[v.color] : null;
          const cantidad = entrada && typeof entrada.cantidad === 'number' ? entrada.cantidad : 0;
          if (!entrada || cantidad < v.qty) {
            throw new ErrorCheckout(
              `Sin stock suficiente de "${g.nombre}" (talle ${v.talle}, ${v.color}): quedan ${Math.max(0, cantidad)}. ` +
              'Ajustá la cantidad en el carrito.');
          }
          entrada.cantidad = cantidad - v.qty;
          descuento.push({ talle: v.talle, color: v.color });
          resultantes[id][v.talle + '\u0000' + v.color] = entrada.cantidad;
        }
        updates.push({ ref: stockRefs[idx], variantes, descuento, grupo: g, id });
      });

      tx.set(pedidoRef, payload);

      const fecha = new Date().toISOString().split('T')[0];
      updates.forEach(u => {
        tx.update(u.ref, {
          variantes: u.variantes,
          actualizadoEn: FieldValue.serverTimestamp(),
          ultimoPedido: codigo,
          descuento: u.descuento
        });
        for (const v of u.grupo.vars.values()) {
          tx.set(u.ref.collection('movimientos').doc(), {
            talle: v.talle,
            color: v.color,
            delta: -v.qty,
            cantidadResultante: resultantes[u.id][v.talle + '\u0000' + v.color],
            motivo: 'Venta #' + codigo,
            fecha,
            ts: FieldValue.serverTimestamp()
          });
        }
      });

      return { codigo, yaExistia: false, resultantes };
    });
  }

  /* Mensaje para el cliente a partir de un error del checkout */
  function mensajeErrorCheckout(e) {
    if (e && e.paraCliente) return e.message;
    const code = e && e.code;
    if (code === 'permission-denied') {
      return 'No pudimos registrar tu pedido (el stock o el pedido no pasaron la validación). Recargá la página y probá de nuevo; si sigue, escribinos por WhatsApp.';
    }
    if (code === 'unavailable' || code === 'deadline-exceeded' || (e && /network|offline/i.test(e.message || ''))) {
      return 'Sin conexión: tu pedido no se envió. Probá de nuevo en unos segundos (no se va a duplicar).';
    }
    return 'No pudimos enviar tu pedido. Probá de nuevo en unos segundos (no se va a duplicar).';
  }

  /* ================= Pedido por WhatsApp (fallback) ================= */

  const fmtPesos = n => '$' + Number(n || 0).toLocaleString('es-AR');

  /* Texto del pedido completo para mandar por WhatsApp. `datos` es lo que el
     cliente ya cargó en el checkout (nombre, perfil, entrega, dirección...). */
  function textoPedidoWhatsApp(cart, datos) {
    const d = datos || {};
    const lineas = ['Hola! Quiero hacer este pedido por WhatsApp (tiene más de ' + MAX_VARIANTES_POR_PRODUCTO +
      ' combinaciones de talle y color de una misma prenda):', ''];
    let subtotal = 0;
    for (const i of cart) {
      const sub = (Number(i.precio) || 0) * (Number(i.qty) || 0);
      subtotal += sub;
      lineas.push('• ' + i.nombre + ' · Talle ' + i.talle + (i.color ? ' · ' + i.color : '') + ' · x' + i.qty + ' · ' + fmtPesos(sub));
    }
    lineas.push('', (d.perfil === 'mayorista' ? 'Subtotal sin IVA: ' : 'Subtotal: ') + fmtPesos(subtotal));
    if (d.perfil) lineas.push('Perfil: ' + (d.perfil === 'mayorista' ? 'Mayorista' : 'Minorista'));
    if (d.nombre) lineas.push('Nombre: ' + d.nombre);
    if (d.negocio) lineas.push('Negocio: ' + d.negocio);
    if (d.entrega === 'envio') {
      lineas.push('Entrega: Envío a domicilio');
      const dir = [d.direccion, d.localidad, d.provincia, d.cp && ('CP ' + d.cp)].filter(Boolean).join(', ');
      if (dir) lineas.push('Dirección: ' + dir);
    } else if (d.entrega) {
      const pctRetiro = d.perfil === 'minorista' ? descuentoRetiro(d.config) : 0;
      lineas.push('Entrega: Retiro en el local' + (pctRetiro > 0 ? ' (' + pctRetiro + '% de descuento por retiro)' : ''));
    }
    if (d.nota) lineas.push('Nota: ' + d.nota);
    return lineas.join('\n');
  }

  /* Muestra un diálogo con el mensaje explicativo y un botón que abre el
     WhatsApp del negocio con el pedido completo prellenado. Se arma con
     createElement/textContent (nada de innerHTML con datos del carrito). */
  function mostrarPedidoPorWhatsApp(numero, mensaje, texto) {
    let back = document.getElementById('wa-pedido-modal');
    if (back) back.remove();
    back = document.createElement('div');
    back.id = 'wa-pedido-modal';
    back.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.7);z-index:90;display:flex;align-items:center;justify-content:center;padding:16px;';
    const box = document.createElement('div');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.setAttribute('aria-labelledby', 'wa-pedido-title');
    box.style.cssText = 'background:#FFF;max-width:460px;width:100%;padding:28px 24px;max-height:90vh;overflow-y:auto;';
    const h = document.createElement('h2');
    h.id = 'wa-pedido-title';
    h.textContent = 'Este pedido lo armamos por WhatsApp';
    h.style.cssText = "font-family:'Cormorant Garamond',serif;font-size:1.6rem;margin:0 0 10px;line-height:1.2;";
    const p = document.createElement('p');
    p.id = 'wa-pedido-msg';
    p.textContent = mensaje;
    p.style.cssText = 'color:#333;font-size:0.9rem;line-height:1.6;margin:0 0 18px;';
    const a = document.createElement('a');
    a.id = 'wa-pedido-btn';
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = 'Enviar el pedido por WhatsApp';
    a.style.cssText = 'display:block;text-align:center;background:#0A0A0A;color:#FFF;padding:14px;text-decoration:none;font-size:0.8rem;letter-spacing:0.12em;text-transform:uppercase;font-weight:500;';
    const href = waLink(numero, texto);
    if (href) a.href = href;
    else { a.removeAttribute('href'); a.textContent = 'Escribinos por WhatsApp desde la página de contacto'; }
    const cerrar = document.createElement('button');
    cerrar.type = 'button';
    cerrar.textContent = 'Volver al carrito';
    cerrar.style.cssText = 'display:block;width:100%;margin-top:8px;padding:10px;background:none;border:none;color:#666;cursor:pointer;font:inherit;font-size:0.78rem;letter-spacing:0.08em;text-transform:uppercase;';
    const close = () => { back.remove(); devolverFoco(back); };
    cerrar.onclick = close;
    back.addEventListener('click', (e) => { if (e.target === back) close(); });
    box.append(h, p, a, cerrar);
    back.appendChild(box);
    document.body.appendChild(back);
    atraparFoco(box, close);
    focoEnModal(back, a);
    return back;
  }

  /* ================= Precios, recargos y medios de pago ================= */

  const num = (v, porDefecto) => (typeof v === 'number' && isFinite(v) ? v : porDefecto);
  const conPct = (monto, pct) => Math.round(monto * (1 + pct / 100));

  /* Recargo de un talle según los rangos de SU guía (camisas, pantalones y
     jeans tienen rangos distintos). Sin rangos cargados, no hay recargo. */
  function recargoTalle(data, producto, categoria, talle) {
    const tipoTalle = producto && producto.tipo_talle !== undefined
      ? producto.tipo_talle : (categoria && categoria.tipo_talle);
    const guia = data && data.guia_talles && data.guia_talles[tipoTalle];
    const rangos = guia && guia.rangos;
    const cfg = (data && data.config && data.config.talles) || {};
    const n = Number(talle);
    const dentro = (r) => r && !isNaN(n) && n >= r.desde && n <= r.hasta;
    if (rangos && dentro(rangos.especial)) {
      return { tipo: 'especial', etiqueta: 'especial', pct: num(cfg.recargo_especial, 0) };
    }
    if (rangos && dentro(rangos.super)) {
      return { tipo: 'super', etiqueta: 'superespecial', pct: num(cfg.recargo_super, 0) };
    }
    return { tipo: 'comun', etiqueta: 'común', pct: 0 };
  }

  /* Carritos armados antes del recargo por talle: se les aplica una sola vez. */
  function actualizarRecargosCarrito(cart, data) {
    let cambio = false;
    for (const item of cart) {
      if (item.recargoTalle !== undefined) continue;
      for (const cat of (data.categorias || [])) {
        const p = (cat.productos || []).find(x => String(x.id) === String(item.id));
        if (!p) continue;
        const { pct } = recargoTalle(data, p, cat, item.talle);
        item.precio = conPct(item.precio, pct);
        item.recargoTalle = pct;
        cambio = true;
        break;
      }
    }
    return cambio;
  }

  const descuentoContado = (config) => num(config && config.pago && config.pago.descuento_contado, 0);
  const ivaMayorista = (config) => num(config && config.mayoristas && config.mayoristas.iva_pct, 21);
  /* Descuento por retirar en la sucursal (solo minoristas). Se acumula: va
     DESPUÉS del de forma de pago, sobre lo que queda. Mismo cálculo en el
     Worker de pagos (lfs-pagos, tenants/cattorini.js) y tope en firestore.rules. */
  const descuentoRetiro = (config) => num(config && config.minoristas && config.minoristas.descuento_retiro, 0);

  /* Medios de pago que puede elegir un minorista según la entrega. */
  function mediosDePago(entrega, config) {
    const pct = descuentoContado(config);
    const off = pct > 0 ? `${pct}% de descuento. ` : '';
    const medios = [];
    if (entrega === 'retiro') {
      medios.push({ id: 'local', domId: 'tog-pago-local', titulo: 'Efectivo o transferencia en el local', detalle: off + 'Pagás cuando retirás el pedido.' });
    }
    medios.push({ id: 'qr', domId: 'tog-pago-qr', titulo: 'QR / Transferencia', detalle: off + 'Pagás apenas confirmás el pedido.' });
    if (config && config.pago && config.pago.mercadopago_activo) {
      medios.push({
        id: 'mercadopago', domId: 'tog-pago-mp', titulo: 'MercadoPago',
        detalle: 'Tarjeta en cuotas, débito o dinero en cuenta, sin descuento. ' + TEXTO_FINANCIACION
      });
    }
    return medios;
  }

  const TEXTO_FINANCIACION = 'Los planes de financiación dependen de MercadoPago o MODO.';

  /* Un método guardado puede dejar de valer al cambiar la entrega. */
  function metodoValido(metodo, entrega, config, perfil) {
    if (perfil === 'mayorista') return 'convenir';
    const medios = mediosDePago(entrega, config);
    return medios.some(m => m.id === metodo) ? metodo : medios[0].id;
  }

  /* Dibuja el selector de pago del carrito (nada de innerHTML con datos). */
  function renderMediosDePago(cont, { entrega, perfil, metodo, config, alElegir }) {
    cont.textContent = '';
    const titulo = document.createElement('div');
    titulo.style.cssText = 'font-size:0.78rem;font-weight:500;margin-bottom:4px;';
    titulo.textContent = perfil === 'mayorista' ? 'Forma de pago' : '¿Cómo vas a pagar?';
    cont.appendChild(titulo);
    if (perfil === 'mayorista') {
      const p = document.createElement('p');
      p.id = 'pago-convenir';
      p.style.cssText = 'font-size:0.82rem;color:#333;line-height:1.5;margin:0;';
      p.textContent = 'Forma de pago a convenir con Cattorini. El pedido queda pendiente de pago hasta que lo acordemos.';
      cont.appendChild(p);
      return;
    }
    mediosDePago(entrega, config).forEach((m) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.id = m.domId;
      b.setAttribute('aria-pressed', String(m.id === metodo));
      b.style.cssText = 'display:block;width:100%;text-align:left;padding:10px 12px;margin-bottom:6px;background:' +
        (m.id === metodo ? '#0A0A0A;color:#FFF;' : '#FFF;color:#0A0A0A;') +
        'border:1px solid #0A0A0A;cursor:pointer;font:inherit;line-height:1.4;';
      const t = document.createElement('div');
      t.style.cssText = 'font-size:0.82rem;font-weight:500;';
      t.textContent = m.titulo;
      const d = document.createElement('div');
      d.style.cssText = 'font-size:0.74rem;opacity:0.8;margin-top:2px;';
      d.textContent = m.detalle;
      b.append(t, d);
      b.onclick = () => alElegir(m.id);
      cont.appendChild(b);
    });
  }

  /* Totales del pedido. Minorista: el precio de lista es el de MercadoPago y
     pagando en efectivo, QR o transferencia tiene descuento. Mayorista: precios
     sin IVA, sin descuento y con el flete a coordinar. */
  function calcularTotales({ cart, perfil, entrega, metodoPago, config }) {
    const subtotal = cart.reduce((s, i) => s + (i.precio * i.qty), 0);
    const env = (config && config.envio) || {};
    if (perfil === 'mayorista') {
      const ivaPct = ivaMayorista(config);
      const iva = Math.round(subtotal * ivaPct / 100);
      return { subtotal, descuentoPct: 0, descuentoPago: 0, descuentoRetiroPct: 0, descuentoRetiro: 0, ivaPct, iva, envio: 0, total: subtotal + iva };
    }
    const descuentoPct = (metodoPago === 'local' || metodoPago === 'qr') ? descuentoContado(config) : 0;
    const descuentoPago = Math.round(subtotal * descuentoPct / 100);
    /* En cadena: cada descuento se aplica sobre lo que dejó el anterior. */
    const descuentoRetiroPct = entrega === 'retiro' ? descuentoRetiro(config) : 0;
    const descuentoRetiroMonto = Math.round((subtotal - descuentoPago) * descuentoRetiroPct / 100);
    const envio = entrega === 'envio' ? (subtotal >= env.gratis_desde ? 0 : env.costo_estandar) : 0;
    return {
      subtotal, descuentoPct, descuentoPago,
      descuentoRetiroPct, descuentoRetiro: descuentoRetiroMonto,
      ivaPct: 0, iva: 0, envio,
      total: subtotal - descuentoPago - descuentoRetiroMonto + envio
    };
  }

  /* Filas de totales, iguales en la tienda y en la página de producto. */
  function renderTotales(box, t, { perfil, entrega, transportista }) {
    box.textContent = '';
    const fila = (cls, izq, der, muted) => {
      const r = document.createElement('div');
      r.className = cls;
      const l = document.createElement('span');
      if (muted) l.className = 'muted';
      l.textContent = izq;
      const d = document.createElement('span');
      d.textContent = der;
      r.append(l, d);
      box.appendChild(r);
    };
    if (perfil === 'mayorista') {
      fila('totals-row', 'Subtotal sin IVA', fmtPesos(t.subtotal), true);
      fila('totals-row', `IVA (${t.ivaPct}%)`, fmtPesos(t.iva), true);
      if (entrega === 'envio') fila('totals-row', `Flete (${transportista})`, 'A coordinar', true);
      fila('totals-row total', 'Total con IVA', fmtPesos(t.total), false);
      return;
    }
    fila('totals-row', 'Subtotal', fmtPesos(t.subtotal), true);
    if (t.descuentoPago > 0) fila('totals-row', `Descuento por forma de pago (${t.descuentoPct}%)`, '−' + fmtPesos(t.descuentoPago), true);
    if (t.descuentoRetiro > 0) fila('totals-row', `Descuento por retiro en sucursal (${t.descuentoRetiroPct}%)`, '−' + fmtPesos(t.descuentoRetiro), true);
    if (entrega === 'envio') {
      if (t.envio === 0) fila('totals-row', 'Envío', 'Gratis', true);
      else fila('totals-row', `Envío (${transportista})`, fmtPesos(t.envio), true);
    }
    fila('totals-row total', 'Total', fmtPesos(t.total), false);
  }

  /* ================= Pago online y aviso de venta (Worker) ================= */

  const WORKER_URL = 'https://lfs-pagos.juliancarroccio.workers.dev';

  async function llamarWorker(ruta, codigo, opciones) {
    return fetch(`${WORKER_URL}/v1/cattorini/${ruta}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ codigo }),
      ...opciones
    });
  }

  /* Pide el link de pago del pedido. El navegador solo manda el código: el
     monto lo calcula el Worker. Tira ErrorCheckout con un mensaje para mostrar. */
  async function linkDePago(codigo) {
    let res;
    try {
      res = await llamarWorker('checkout', codigo);
    } catch (e) {
      throw new ErrorCheckout('No pudimos abrir MercadoPago. Revisá tu conexión y probá de nuevo: tu pedido ya quedó guardado.');
    }
    const datos = await res.json().catch(() => ({}));
    if (res.ok && /^https:\/\/([a-z0-9-]+\.)*mercadopago\.com(\.ar)?\//.test(String(datos.init_point || ''))) {
      return datos.init_point;
    }
    if (datos.error === 'PRECIO_CAMBIO') {
      throw new ErrorCheckout('Los precios cambiaron desde que armaste el pedido. Escribinos por WhatsApp y lo resolvemos.');
    }
    throw new ErrorCheckout('No pudimos abrir MercadoPago. Probá de nuevo en unos minutos: tu pedido ya quedó guardado.');
  }

  /* Avisa al negocio de la venta. No frena la compra si falla: el Worker
     vuelve a revisar los pedidos sin avisar. */
  function avisarVenta(codigo, config) {
    if (!(config && config.pago && config.pago.avisos_activos)) return;
    llamarWorker('notificar', codigo, { keepalive: true }).catch(() => {});
  }

  /* ================= Teléfono del comprador ================= */

  /* Celular argentino como lo escribe la gente (con o sin 0, 15, +54, 9,
     espacios o guiones) -> 549 + código de área + número (13 dígitos), que
     es lo que usa wa.me. null si no se puede interpretar. */
  function normalizarCelular(texto) {
    let d = String(texto || '').replace(/[^0-9]/g, '');
    if (d.startsWith('549')) d = d.slice(3);
    else if (d.startsWith('54')) d = d.slice(2);
    if (d.startsWith('0')) d = d.slice(1);
    /* "2244 15 123456": el 15 va después del código de área (2 a 4 cifras) */
    if (d.length === 12) {
      for (const largoArea of [2, 3, 4]) {
        if (d.slice(largoArea, largoArea + 2) === '15') { d = d.slice(0, largoArea) + d.slice(largoArea + 2); break; }
      }
    }
    return /^[1-9][0-9]{9}$/.test(d) ? '549' + d : null;
  }
  /* 5492244123456 -> "2244 12-3456" aprox.; para mostrar en el panel. */
  function mostrarCelular(e164) {
    const d = String(e164 || '').replace(/^549/, '');
    return d.length === 10 ? `${d.slice(0, 4)} ${d.slice(4, 6)}-${d.slice(6)}` : String(e164 || '');
  }

  /* ================= Código de artículo ================= */

  /* AR{artículo}-{código de color} {talle}, ej. "AR1101-01 48". El artículo
     es un campo editable del producto y el código de color sale del ABM de
     colores (data.colores). El id interno del producto no cambia: de él
     dependen el stock, los pedidos, los links y las estadísticas. */
  const normColor = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/\s+/g, ' ').trim();
  function colorDelCatalogo(data, nombre) {
    return ((data && data.colores) || []).find(c => normColor(c.nombre) === normColor(nombre)) || null;
  }
  function productoPorId(data, id) {
    for (const cat of ((data && data.categorias) || [])) {
      const p = (cat.productos || []).find(x => String(x.id) === String(id));
      if (p) return p;
    }
    return null;
  }
  function codigoArticulo(data, producto, colorNombre, talle) {
    if (!producto || !producto.articulo) return '';
    const color = colorNombre ? colorDelCatalogo(data, colorNombre) : null;
    return 'AR' + producto.articulo + (color ? '-' + color.codigo : '') + (talle ? ' ' + talle : '');
  }

  /* ================= Stock visible al cliente ================= */

  /* Lo que se carga con stock 0 queda guardado para cuando se repone, pero el
     cliente no lo ve. Un producto sin stock cargado todavía (sin variantes)
     se sigue mostrando como siempre. */
  function tieneStockCargado(variantes) {
    return !!variantes && Object.values(variantes).some(t => t && Object.keys(t).length);
  }
  function tallesConStock(variantes) {
    return Object.keys(variantes || {}).filter(t =>
      Object.values(variantes[t] || {}).some(v => v && Number(v.cantidad) > 0));
  }
  /* null = sin stock cargado (no se filtra); si no, los talles con stock. */
  function tallesVisibles(variantes) {
    return tieneStockCargado(variantes) ? tallesConStock(variantes) : null;
  }

  /* Stock de todas las prendas en una lectura. Si falla, se muestra todo:
     mejor ver una prenda de más que esconder una que se vende. */
  async function cargarStockTodo(db) {
    if (!db) return null;
    try {
      const snap = await db.collection('stock').get();
      const out = {};
      snap.forEach(d => { out[d.id] = (d.data() || {}).variantes || {}; });
      return out;
    } catch (e) {
      return null;
    }
  }

  /* ================= Estadísticas por prenda ================= */

  /* Clave del mes en UTC, igual que la arma firestore.rules (v_202611). */
  function claveMes(prefijo, fecha) {
    const d = fecha || new Date();
    return prefijo + d.getUTCFullYear() + String(d.getUTCMonth() + 1).padStart(2, '0');
  }

  /* Suma 1 a "vistas" o "carrito" de una prenda (total y del mes). Sin datos
     de la persona. Si falla, no molesta a nadie. */
  function contarEstadistica(db, FieldValue, productoId, tipo) {
    if (!db || !FieldValue || !/^[0-9]{1,6}$/.test(String(productoId))) return;
    const total = tipo === 'carrito' ? 'carrito' : 'vistas';
    const mes = claveMes(total === 'carrito' ? 'c_' : 'v_');
    db.collection('estadisticas').doc(String(productoId))
      .set({ [total]: FieldValue.increment(1), [mes]: FieldValue.increment(1) }, { merge: true })
      .catch(() => {});
  }

  /* ================= ubicaciones.js (carga diferida) ================= */

  /* ubicaciones.js se carga con `defer`. Si productos.json llega antes, los
     init de provincia/localidad encontraban window.Ubicaciones undefined y
     el select quedaba vacío para siempre. Esto espera a que esté. */
  function esperarUbicaciones(timeoutMs) {
    if (window.Ubicaciones) return Promise.resolve(window.Ubicaciones);
    return new Promise((resolve) => {
      let listo = false;
      const fin = () => {
        if (listo) return;
        if (window.Ubicaciones) { listo = true; cleanup(); resolve(window.Ubicaciones); }
      };
      const iv = setInterval(fin, 50);
      const to = setTimeout(() => { if (!listo) { listo = true; cleanup(); resolve(null); } }, timeoutMs || 20000);
      const scripts = document.querySelectorAll('script[src*="ubicaciones.js"]');
      scripts.forEach(s => s.addEventListener('load', fin));
      document.addEventListener('DOMContentLoaded', fin);
      function cleanup() { clearInterval(iv); clearTimeout(to); }
    });
  }

  /* Inicializa un par provincia/localidad UNA sola vez por select, aunque se
     llame varias veces mientras ubicaciones.js todavía no cargó. */
  const _inits = new WeakMap();
  function initUbicacionSeguro(opts) {
    const key = opts.provinciaSelect;
    if (_inits.has(key)) return _inits.get(key);
    const p = esperarUbicaciones().then(U => (U ? U.init(opts) : null));
    _inits.set(key, p);
    return p;
  }

  async function localidadValida(provincia, localidad) {
    const U = await esperarUbicaciones(8000);
    if (!U) return true; /* sin dataset: mismo fallback que ubicaciones.js */
    return U.esLocalidadValida(provincia, localidad);
  }

  /* ================= Accesibilidad de modales ================= */

  const _focoPrevio = new WeakMap();
  const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

  function visible(el) { return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length); }

  /* Llamar después de mostrar un modal: guarda el foco anterior y lo mueve
     al primer elemento enfocable visible del modal. */
  function focoEnModal(modal, preferido) {
    if (!modal) return;
    _focoPrevio.set(modal, document.activeElement);
    setTimeout(() => {
      const target = (preferido && visible(preferido)) ? preferido
        : [...modal.querySelectorAll(FOCUSABLE)].find(visible);
      if (target) target.focus({ preventScroll: false });
    }, 60);
  }

  /* Llamar al cerrar: devuelve el foco a donde estaba. */
  function devolverFoco(modal) {
    const prev = modal && _focoPrevio.get(modal);
    if (prev && typeof prev.focus === 'function' && document.contains(prev)) prev.focus();
    if (modal) _focoPrevio.delete(modal);
  }

  /* Tab/Shift+Tab dentro del modal abierto y Escape para cerrar */
  function atraparFoco(modal, alCerrar) {
    if (!modal || modal.__trap) return;
    modal.__trap = true;
    modal.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && alCerrar) { e.preventDefault(); alCerrar(); return; }
      if (e.key !== 'Tab') return;
      const els = [...modal.querySelectorAll(FOCUSABLE)].filter(visible);
      if (!els.length) return;
      const first = els[0], last = els[els.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    });
  }

  /* ---------- Zonas bloqueadas para minoristas ----------
     Se calculan SIEMPRE desde los mayoristas activos: una zona por mayorista
     que bloquea su localidad, con SUS datos de contacto. Antes era una lista
     aparte que no se enteraba de bajas ni ediciones (mostraba mayoristas
     borrados y agrupaba toda una provincia bajo el primero). */
  const normZona = (s) => String(s || '').trim().toLowerCase();

  /* La zona (con el mayorista) de una localidad, o null si está libre. */
  function zonaDeLocalidad(zonas, provincia, localidad) {
    if (!provincia || !localidad) return null;
    return (zonas || []).find(z => normZona(z.provincia) === normZona(provincia)
      && (z.localidades || []).some(l => normZona(l) === normZona(localidad))) || null;
  }

  /* bloqueaZona: true/false explícito. Sin el campo (mayoristas cargados antes
     de este cambio) se respeta lo publicado: bloquea si su localidad ya
     figuraba en las zonas vigentes. */
  function mayoristaBloqueaZona(m, zonasVigentes) {
    if (typeof m.bloqueaZona === 'boolean') return m.bloqueaZona;
    return !!zonaDeLocalidad(zonasVigentes, m.provincia, m.localidad);
  }

  /* Localidades con un mayorista activo que NO bloquea su zona: el minorista
     compra, pero sin la bonificación de zona libre. Sin datos de contacto. */
  function localidadesConMayorista(mayoristas, zonasVigentes) {
    const vistas = new Set();
    return (mayoristas || [])
      .filter(m => String(m.provincia || '').trim() && String(m.localidad || '').trim()
        && !mayoristaBloqueaZona(m, zonasVigentes))
      .map(m => ({ provincia: String(m.provincia).trim(), localidad: String(m.localidad).trim() }))
      .filter(l => { const k = normZona(l.provincia) + '|' + normZona(l.localidad); if (vistas.has(k)) return false; vistas.add(k); return true; })
      .sort((a, b) => (a.provincia + '|' + a.localidad).localeCompare(b.provincia + '|' + b.localidad));
  }

  /* 'bloqueada' (no compra, ve al mayorista) | 'con_mayorista' (compra sin
     bonificación) | 'libre' (compra con la bonificación de zona libre). */
  function estadoZona(data, provincia, localidad) {
    if (zonaDeLocalidad(data && data.zonas_mayoristas, provincia, localidad)) return 'bloqueada';
    const con = (data && data.localidades_con_mayorista) || [];
    if (con.some(l => normZona(l.provincia) === normZona(provincia) && normZona(l.localidad) === normZona(localidad))) return 'con_mayorista';
    return 'libre';
  }

  /* Recalcula la zona del minorista guardada en el navegador contra el
     catálogo actual. La usa cualquier página que muestre precios: entrar
     directo a una ficha con un estado viejo ponía la bonificación de más. */
  function refrescarZonaGuardada(data) {
    try {
      if (localStorage.getItem('catt_perfil') !== 'minorista') return null;
      const lp = localStorage.getItem('catt_localidad') || '';
      const i = lp.lastIndexOf(',');
      if (i < 0) return null;
      const estado = estadoZona(data, lp.slice(i + 1).trim(), lp.slice(0, i).trim());
      localStorage.setItem('catt_zona_status', estado);
      return estado;
    } catch (e) { return null; }
  }

  function zonasDesdeMayoristas(mayoristas, zonasVigentes) {
    return (mayoristas || [])
      .filter(m => String(m.provincia || '').trim() && String(m.localidad || '').trim()
        && mayoristaBloqueaZona(m, zonasVigentes))
      .map(m => ({
        provincia: String(m.provincia).trim(),
        localidades: [String(m.localidad).trim()],
        mayorista: {
          nombre: (m.nombre || '') + (m.negocio ? ' — ' + m.negocio : ''),
          telefono: m.telefono || '',
          whatsapp: m.whatsapp || '',
          direccion: (m.direccion || '') + (m.codigoPostal ? ' (CP ' + m.codigoPostal + ')' : '')
        }
      }))
      /* Orden estable: así el JSON publicado no cambia solo por el orden en
         que Firestore devuelve los documentos. */
      .sort((a, b) => (a.provincia + '|' + a.localidades[0] + '|' + a.mayorista.nombre)
        .localeCompare(b.provincia + '|' + b.localidades[0] + '|' + b.mayorista.nombre));
  }

  /* ---------- Atributos de prenda (filtros de la tienda) ----------
     Valores fijos: se eligen de una lista en el portal, no hay ABM.
     '' = sin cargar (prendas viejas: no aparecen al filtrar por ese dato
     hasta que se cargue) · 'no_aplica' = no corresponde (manga en un
     pantalón): tampoco aparece al filtrar por ese dato. */
  const ATRIBUTOS_PRENDA = Object.freeze([
    { campo: 'tipo_prenda', titulo: 'Tipo', opciones: [['vestir', 'Vestir'], ['sport', 'Sport']] },
    { campo: 'manga', titulo: 'Manga', opciones: [['corta', 'Corta'], ['larga', 'Larga']] },
    { campo: 'composicion', titulo: 'Composición', opciones: [['algodon', '100% Algodón'], ['poliester_algodon', '65% Poliéster 35% Algodón']] }
  ]);

  /* filtros: { tipo_prenda: 'vestir', manga: 'larga' } — los vacíos no filtran. */
  function coincideAtributos(producto, filtros) {
    return Object.keys(filtros || {}).every(c => !filtros[c] || (producto && producto[c]) === filtros[c]);
  }

  window.CattCore = Object.freeze({
    esc, imgSrc, cssUrl, waNum, waLink, sanitizeInput,
    genCodigo, normalizarCodigo, RE_CODIGO_PEDIDO, RE_CODIGO_SOLICITUD, LARGO_CODIGO,
    sha256,
    validarMayoristaPersistido, verificarCodigoMayorista, MSG_NO_VERIFICADO,
    MAX_VARIANTES_POR_PRODUCTO, MAX_UNIDADES_POR_VARIANTE, MAX_ITEMS_POR_PEDIDO,
    ErrorCheckout, validarCarrito, crearPedidoAtomico, mensajeErrorCheckout,
    textoPedidoWhatsApp, mostrarPedidoPorWhatsApp,
    esperarUbicaciones, initUbicacionSeguro, localidadValida,
    focoEnModal, devolverFoco, atraparFoco,
    recargoTalle, actualizarRecargosCarrito, descuentoContado, descuentoRetiro, TEXTO_FINANCIACION,
    mediosDePago, metodoValido, renderMediosDePago, calcularTotales, renderTotales,
    linkDePago, avisarVenta,
    claveMes, contarEstadistica,
    tieneStockCargado, tallesConStock, tallesVisibles, cargarStockTodo,
    normColor, colorDelCatalogo, productoPorId, codigoArticulo,
    normalizarCelular, mostrarCelular,
    zonaDeLocalidad, mayoristaBloqueaZona, zonasDesdeMayoristas, localidadesConMayorista, estadoZona, refrescarZonaGuardada,
    ATRIBUTOS_PRENDA, coincideAtributos
  });
})();
