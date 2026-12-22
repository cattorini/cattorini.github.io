/**
 * Píxel de Meta (pixel.js). fbevents.js está bloqueado en los tests (setup),
 * así los eventos quedan en window.fbq.queue.
 */
import { test, expect, Page } from '@playwright/test';
import { setupPage, getCollection } from '../../helpers/setup';
import { TiendaPage } from '../../pages/tienda.page';
import { ProductoPage } from '../../pages/producto.page';
import { SeguimientoPage } from '../../pages/seguimiento.page';
import { pedidoConEstado } from '../../fixtures/test-data';

const PIXEL = '29989551140679436';
const minorista = { perfil: 'minorista' as const, provincia: 'Buenos Aires', localidad: 'Bahía Blanca', zonaStatus: 'libre' };
const cart = [{ id: 1, nombre: 'Camisa Oxford Blanca', categoria: 'Camisas', talle: 'M', qty: 2, precio: 22000, recargoTalle: 0 }];

const eventos = (page: Page) => page.evaluate(() =>
  ((window as any).fbq && (window as any).fbq.queue || []).map((a: any) => JSON.parse(JSON.stringify(Array.from(a)))));
const track = async (page: Page, nombre: string) => (await eventos(page)).filter((e: any[]) => e[0] === 'track' && e[1] === nombre);

test.describe('Píxel de Meta @tienda @pixel', () => {
  test('portada: init con el píxel de Cattorini y PageView @pixel', async ({ page }) => {
    const pedidoFb: string[] = [];
    page.on('request', r => { if (/facebook/.test(r.url())) pedidoFb.push(r.url()); });
    await setupPage(page, {});
    await page.goto('/index.html');
    const ev = await eventos(page);
    expect(ev[0]).toEqual(['init', PIXEL]);
    expect(ev[1]).toEqual(['track', 'PageView']);
    expect(pedidoFb).toContain('https://connect.facebook.net/en_US/fbevents.js');
  });

  test('ficha: ViewContent y AddToCart con ID e importe @pixel', async ({ page }) => {
    await setupPage(page, minorista);
    const prod = new ProductoPage(page);
    await prod.goto(1);
    await prod.esperarCarga();
    const [vc] = await track(page, 'ViewContent');
    expect(vc[2]).toMatchObject({ content_ids: ['1'], content_type: 'product', value: 22000, currency: 'ARS' });
    await prod.elegirTalle('M');
    await prod.setQty(2);
    await prod.agregarAlCarrito();
    const [atc] = await track(page, 'AddToCart');
    expect(atc[2]).toEqual({ content_ids: ['1'], content_type: 'product', contents: [{ id: '1', quantity: 2, item_price: 22000 }],
      value: 44000, currency: 'ARS', talle: 'M', talles: 'M', variantes: '1 M' });
  });

  test('tienda: InitiateCheckout al abrir el carrito y Purchase una sola vez al confirmar @pixel @checkout', async ({ page }) => {
    await setupPage(page, { ...minorista, cart });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await tienda.abrirCarrito();
    const [ic] = await track(page, 'InitiateCheckout');
    expect(ic[2]).toMatchObject({ content_ids: ['1'], num_items: 2, value: 44000, currency: 'ARS' });
    await tienda.elegirRetiro();
    await tienda.llenarDatosMinorista({ nombre: 'Ana Test' });
    await tienda.confirmarPedido();
    await expect(tienda.confirmModal).toHaveClass(/open/);
    const [p] = Object.values(await getCollection(page, 'pedidos')) as any[];
    const compras = await track(page, 'Purchase');
    expect(compras).toHaveLength(1);
    expect(compras[0][2]).toMatchObject({ content_ids: ['1'], contents: [{ id: '1', quantity: 2, item_price: 22000 }], num_items: 2, value: p.total, currency: 'ARS', talles: 'M', variantes: '1 M' });
    expect(compras[0][3]).toEqual({ eventID: 'pedido-' + p.codigo });
    // nada personal en los eventos
    expect(JSON.stringify(await eventos(page))).not.toMatch(/Ana Test|2244/);
  });

  test('con MercadoPago no informa la compra al crear el pedido @pixel @checkout', async ({ page }) => {
    await setupPage(page, { ...minorista, cart, mutarCatalogo: (c: any) => { c.config.pago.mercadopago_activo = true; } });
    let comprasAlPagar: any[] | null = null;
    await page.route('https://lfs-pagos.juliancarroccio.workers.dev/**', async r => {
      comprasAlPagar = await track(page, 'Purchase');
      await r.fulfill({ status: 200, json: { init_point: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=x', monto: 1 } });
    });
    await page.route('https://www.mercadopago.com.ar/**', r => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>MP</h1>' }));
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await tienda.abrirCarrito();
    await page.locator('#tog-pago-mp').click();
    await tienda.llenarDatosMinorista({ nombre: 'Ana Test' });
    await tienda.confirmarPedido();
    await page.waitForURL(/mercadopago\.com\.ar/);
    expect(comprasAlPagar).toEqual([]);
  });
});

test.describe('Píxel: talle y color @pixel', () => {
  test('InitiateCheckout y Purchase llevan talles, colores y variantes en texto filtrable @pixel', async ({ page }) => {
    const varias = [
      { id: 1, nombre: 'Camisa Oxford Blanca', categoria: 'Camisas', talle: 'M', color: 'Azul marino', qty: 1, precio: 22000, recargoTalle: 0 },
      { id: 1, nombre: 'Camisa Oxford Blanca', categoria: 'Camisas', talle: 'XL', color: 'Blanco', qty: 1, precio: 22000, recargoTalle: 0 },
      { id: 4, nombre: 'Pantalón de Vestir Negro', categoria: 'Pantalones', talle: '44', color: null, qty: 2, precio: 34200, recargoTalle: 14 }
    ];
    await setupPage(page, { ...minorista, cart: varias });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await tienda.abrirCarrito();
    const [ic] = await track(page, 'InitiateCheckout');
    expect(ic[2]).toMatchObject({
      content_ids: ['1', '1', '4'], num_items: 4,
      talles: 'M, XL, 44', colores: 'Azul marino, Blanco',
      variantes: '1 M Azul marino | 1 XL Blanco | 4 44',
      contents: [{ id: '1', quantity: 1, item_price: 22000 }, { id: '1', quantity: 1, item_price: 22000 }, { id: '4', quantity: 2, item_price: 34200 }]
    });
  });
});

test.describe('Píxel en seguimiento @seguimiento @pixel', () => {
  const COD = 'K7M2Q9X4PZ';
  const abrir = async (page: Page, pedido: any) => {
    await setupPage(page, { firebase: { collections: { pedidos: { [COD]: { ...pedido, codigo: COD } } } } });
    await page.goto(`/seguimiento.html?code=${COD}&status=approved`);
    await expect(new SeguimientoPage(page).pedidoCard).toBeVisible({ timeout: 5000 });
  };

  test('el código del pedido no queda en la URL que ve Meta, pero el pedido se muestra @pixel @seguridad', async ({ page }) => {
    await abrir(page, { ...pedidoConEstado('pendiente'), metodoPago: 'qr' });
    expect(await page.evaluate(() => location.search)).toBe('');
    expect(JSON.stringify(await eventos(page))).not.toContain(COD);
    await page.reload();
    await expect(new SeguimientoPage(page).pedidoCard).toBeVisible({ timeout: 5000 });
  });

  test('MercadoPago aprobado: Purchase una sola vez aunque recargue @pixel', async ({ page }) => {
    const pedido = { ...pedidoConEstado('pendiente'), metodoPago: 'mercadopago', total: 44000,
      pago: { metodo: 'mercadopago', estado: 'aprobado' } };
    await abrir(page, pedido);
    await expect(page.locator('#pago-mp-msg')).toContainText('Pago recibido');
    const compras = await track(page, 'Purchase');
    expect(compras).toHaveLength(1);
    expect(compras[0][2]).toMatchObject({ value: 44000, currency: 'ARS' });
    expect(compras[0][3]).toEqual({ eventID: 'pedido-' + COD });
    await page.reload();
    await expect(page.locator('#pago-mp-msg')).toContainText('Pago recibido');
    expect(await track(page, 'Purchase')).toHaveLength(0);
  });

  test('MercadoPago sin aprobar: no hay Purchase @pixel', async ({ page }) => {
    await abrir(page, { ...pedidoConEstado('pendiente'), metodoPago: 'mercadopago', pago: { metodo: 'mercadopago', estado: 'iniciado' } });
    expect(await track(page, 'Purchase')).toHaveLength(0);
  });
});

test.describe('Píxel: dónde NO se carga @pixel @seguridad', () => {
  for (const pagina of ['/portal.html', '/pedidos.html', '/seguimiento-mayorista.html']) {
    test(`${pagina} no carga el píxel @pixel`, async ({ page }) => {
      await setupPage(page, {});
      await page.goto(pagina);
      expect(await page.evaluate(() => typeof (window as any).fbq)).toBe('undefined');
    });
  }

  test('tocar WhatsApp registra Contact @pixel', async ({ page }) => {
    await setupPage(page, {});
    await page.goto('/index.html');
    const wa = page.locator('a[href*="wa.me"]').first();
    await wa.evaluate((a: HTMLAnchorElement) => { a.target = ''; a.addEventListener('click', e => e.preventDefault()); });
    await wa.click({ force: true });
    expect(await track(page, 'Contact')).toHaveLength(1);
  });
});
