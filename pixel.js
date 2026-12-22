/* Píxel de Meta — conjunto de datos "Cattorini Original - Web" (portfolio
 * comercial de Cattorini). Lo carga solo el sitio público: portada, tienda,
 * ficha de producto y seguimiento. NUNCA el portal, la cola de pedidos ni el
 * seguimiento mayorista.
 *
 * Qué se manda: páginas vistas y eventos de compra con ID de producto,
 * cantidad e importe. Nada de nombre, teléfono, email ni dirección.
 *
 * El código de seguimiento (?code=) da acceso a los datos del pedido y el
 * píxel manda la URL completa a Meta: en seguimiento.html se saca de la URL
 * ANTES de cargarlo (la página lo lee de sessionStorage).
 *
 * Talle y color: content_ids sigue siendo el ID del producto (tiene que
 * coincidir con el catálogo de Meta, armado por producto). El talle y el color
 * van como parámetros propios del evento, en texto, para que el CM arme
 * conversiones personalizadas del tipo "Purchase donde talles contiene XL":
 *   talle / color          (AddToCart, una prenda)
 *   talles / colores       ("M, XL" — sin repetir)
 *   variantes              ("31 M Azul marino | 4 44")
 *
 * Eventos: ViewContent (ficha), AddToCart, InitiateCheckout (abrir el
 * carrito con prendas), Purchase (pedido confirmado; con MercadoPago, recién
 * con el pago aprobado, en seguimiento) y Contact (botones de WhatsApp).
 */
(function () {
  var PIXEL_ID = '29989551140679436';
  var CLAVE_CODIGO = 'catt_seguimiento_code';

  /* 1) Sacar de la URL todo lo que no tiene que llegar a Meta. */
  try {
    var params = new URLSearchParams(window.location.search);
    if (params.has('code')) {
      sessionStorage.setItem(CLAVE_CODIGO, params.get('code') || '');
    }
    if (/seguimiento\.html$/.test(window.location.pathname) && window.location.search) {
      history.replaceState(null, '', window.location.pathname + window.location.hash);
    }
  } catch (e) { /* sin sessionStorage: se carga igual, sin código */ }

  /* 2) Código base oficial de Meta (sin cambios). */
  !function (f, b, e, v, n, t, s) {
    if (f.fbq) return; n = f.fbq = function () {
      n.callMethod ? n.callMethod.apply(n, arguments) : n.queue.push(arguments);
    };
    if (!f._fbq) f._fbq = n; n.push = n; n.loaded = !0; n.version = '2.0';
    n.queue = []; t = b.createElement(e); t.async = !0;
    t.src = v; s = b.getElementsByTagName(e)[0];
    s.parentNode.insertBefore(t, s);
  }(window, document, 'script', 'https://connect.facebook.net/en_US/fbevents.js');
  window.fbq('init', PIXEL_ID);
  window.fbq('track', 'PageView');

  /* 3) Ayudantes para las páginas. Nunca frenan la compra si algo falla. */
  function seguro(fn) {
    return function () {
      try { return fn.apply(null, arguments); } catch (e) { /* el píxel no rompe la tienda */ }
    };
  }
  var monto = function (n) { return Math.round(Number(n) || 0); };
  var ids = function (items) { return items.map(function (i) { return String(i.id); }); };
  var unidades = function (items) { return items.reduce(function (s, i) { return s + (Number(i.qty) || 0); }, 0); };
  var texto = function (v) { return v === undefined || v === null ? '' : String(v).trim(); };
  var unicos = function (lista) {
    return lista.filter(function (v, i) { return v && lista.indexOf(v) === i; }).join(', ');
  };
  /* Talle y color de cada prenda, en texto filtrable. */
  var detalle = function (items) {
    return {
      talles: unicos(items.map(function (i) { return texto(i.talle); })),
      colores: unicos(items.map(function (i) { return texto(i.color); })),
      variantes: items.map(function (i) {
        return [texto(i.id), texto(i.talle), texto(i.color)].filter(Boolean).join(' ');
      }).join(' | ')
    };
  };
  var contenidos = function (items) {
    return items.map(function (i) {
      return { id: String(i.id), quantity: Number(i.qty) || 0, item_price: monto(i.precio) };
    });
  };
  var juntar = function (a, b) { for (var k in b) if (b[k] !== '') a[k] = b[k]; return a; };

  var yaEnviada = function (codigo) {
    try { return localStorage.getItem('catt_px_compra_' + codigo) === '1'; } catch (e) { return false; }
  };
  var marcarEnviada = function (codigo) {
    try { localStorage.setItem('catt_px_compra_' + codigo, '1'); } catch (e) { /* nada */ }
  };

  window.CattPixel = Object.freeze({
    codigoGuardado: function () {
      try { return sessionStorage.getItem(CLAVE_CODIGO) || ''; } catch (e) { return ''; }
    },
    verProducto: seguro(function (producto, precio) {
      window.fbq('track', 'ViewContent', {
        content_ids: [String(producto.id)], content_type: 'product',
        content_name: String(producto.nombre || ''), value: monto(precio), currency: 'ARS'
      });
    }),
    agregarAlCarrito: seguro(function (id, precio, qty, talle, color) {
      window.fbq('track', 'AddToCart', juntar({
        content_ids: [String(id)], content_type: 'product',
        contents: [{ id: String(id), quantity: Number(qty) || 0, item_price: monto(precio) }],
        value: monto(precio * qty), currency: 'ARS'
      }, juntar({ talle: texto(talle), color: texto(color) }, detalle([{ id: id, talle: talle, color: color }]))));
    }),
    iniciarCompra: seguro(function (items, total) {
      if (!items || !items.length) return;
      window.fbq('track', 'InitiateCheckout', juntar({
        content_ids: ids(items), contents: contenidos(items), content_type: 'product',
        num_items: unidades(items), value: monto(total), currency: 'ARS'
      }, detalle(items)));
    }),
    /* Una sola vez por pedido (aunque se recargue la página); el eventID
       con el número de pedido le permite a Meta descartar duplicados. */
    compra: seguro(function (codigo, pedido) {
      if (!codigo || !pedido || yaEnviada(codigo)) return;
      var items = pedido.items || [];
      window.fbq('track', 'Purchase', juntar({
        content_ids: ids(items), contents: contenidos(items),
        content_type: 'product', num_items: unidades(items),
        value: monto(pedido.total), currency: 'ARS'
      }, detalle(items)), { eventID: 'pedido-' + codigo });
      marcarEnviada(codigo);
    })
  });

  /* 4) Contact: cualquier botón o link de WhatsApp del sitio. */
  document.addEventListener('click', seguro(function (ev) {
    var a = ev.target && ev.target.closest && ev.target.closest('a[href*="wa.me"], a[href*="api.whatsapp.com"]');
    if (a) window.fbq('track', 'Contact');
  }), true);
})();
