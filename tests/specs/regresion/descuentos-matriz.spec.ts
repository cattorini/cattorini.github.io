/**
 * MATRIZ DE DESCUENTOS — todas las combinaciones, de punta a punta:
 * se agrega la prenda desde la ficha (precio real con zona y talle), se
 * arma el carrito en la tienda y se confirma. Para cada combinación se
 * verifica el total del carrito, el pedido guardado y, con MercadoPago, que
 * el Worker de pagos (su código real, ../lfs-pagos) calcule EXACTAMENTE el
 * mismo total (si no, MercadoPago responde PRECIO_CAMBIO).
 *
 * Cadena: precio → 15% zona libre → recargo de talle → 10% efectivo/QR →
 *         13% retiro en sucursal → + envío.
 */
import { test, expect, Page } from '@playwright/test';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setupPage, getCollection } from '../../helpers/setup';
import { TiendaPage } from '../../pages/tienda.page';
import { ProductoPage } from '../../pages/producto.page';
import { mayoristaSample, CODIGO_MAYO_INDIVIDUAL_HASH } from '../../fixtures/test-data';

const FIXTURE = JSON.parse(readFileSync(resolve(__dirname, '../../fixtures/productos.fixture.json'), 'utf8'));
const WORKER_TENANT = resolve(__dirname, '../../../../lfs-pagos/src/tenants/cattorini.js');
const WORKER = 'https://lfs-pagos.juliancarroccio.workers.dev';

const BONIF = 15, CONTADO = 10, RETIRO = 13, COSTO_ENVIO = 4500, IVA = 21;
const PRODUCTO = 4; // Pantalón: 40 común, 44 especial (+14%), 48 super (+18%)
const RECARGO: Record<string, number> = { '40': 0, '44': 14, '48': 18 };
const QTY = 2;

/* Configuración de producción sobre el catálogo de prueba */
function catalogo(c: any) {
  c.config.minoristas.bonificacion_zonas_libres = BONIF;
  c.config.minoristas.descuento_retiro = RETIRO;
  c.config.pago.descuento_contado = CONTADO;
  c.config.pago.mercadopago_activo = true;
  c.config.envio.gratis_desde = 10_000_000;     // siempre se cobra el envío
  c.config.envio.costo_estandar = COSTO_ENVIO;
  c.config.mayoristas.minimo_compra = 1;
  c.localidades_con_mayorista = [{ provincia: 'Buenos Aires', localidad: 'Maipú' }];
  c.zonas_mayoristas = [{ provincia: 'Buenos Aires', localidades: ['Pontevedra'], mayorista: { nombre: 'Ana' } }];
}
const CATALOGO = (() => { const c = JSON.parse(JSON.stringify(FIXTURE)); catalogo(c); return c; })();
const base = (campo: string) => CATALOGO.categorias.flatMap((c: any) => c.productos).find((p: any) => p.id === PRODUCTO)[campo];

/* Cálculo esperado, escrito aparte del código de la tienda y del Worker */
function esperado({ zonaLibre, talle, entrega, pago }: { zonaLibre: boolean; talle: string; entrega: string; pago: string }) {
  const conBonif = zonaLibre ? Math.round(base('precio_minorista') * (1 - BONIF / 100)) : base('precio_minorista');
  const precio = Math.round(conBonif * (1 + RECARGO[talle] / 100));
  const subtotal = precio * QTY;
  const descuentoPago = pago === 'local' || pago === 'qr' ? Math.round(subtotal * CONTADO / 100) : 0;
  const descuentoRetiro = entrega === 'retiro' ? Math.round((subtotal - descuentoPago) * RETIRO / 100) : 0;
  const envio = entrega === 'envio' ? COSTO_ENVIO : 0;
  return { precio, subtotal, descuentoPago, descuentoRetiro, envio, total: subtotal - descuentoPago - descuentoRetiro + envio };
}

const pesos = (n: number) => n.toLocaleString('es-AR');

async function armarCarrito(page: Page, talle: string, entrega: string, pago?: string) {
  const prod = new ProductoPage(page);
  await prod.goto(PRODUCTO);
  await prod.esperarCarga();
  await prod.elegirTalle(talle);
  await prod.setQty(QTY);
  await expect(prod.addCartBtn).toBeEnabled();
  await prod.agregarAlCarrito();
  const tienda = new TiendaPage(page);
  await tienda.goto();
  await tienda.abrirCarrito();
  if (entrega === 'retiro') await tienda.elegirRetiro(); else await tienda.elegirEnvio();
  if (pago) await page.locator(`#tog-pago-${pago === 'mercadopago' ? 'mp' : pago}`).click();
  return tienda;
}

const ZONAS = [
  { nombre: 'zona libre', localidad: 'Tandil', zonaLibre: true },
  { nombre: 'zona con mayorista sin bloquear', localidad: 'Maipú', zonaLibre: false }
];
const ENTREGAS_PAGOS = [
  ['retiro', 'local'], ['retiro', 'qr'], ['retiro', 'mercadopago'],
  ['envio', 'qr'], ['envio', 'mercadopago']
];

test.describe('Matriz de descuentos — minorista @regresion @checkout @minorista', () => {
  for (const zona of ZONAS) for (const talle of Object.keys(RECARGO)) for (const [entrega, pago] of ENTREGAS_PAGOS) {
    const e = esperado({ zonaLibre: zona.zonaLibre, talle, entrega, pago });
    test(`${zona.nombre} · talle ${talle} · ${entrega} · ${pago} → $${pesos(e.total)} @regresion`, async ({ page }) => {
      /* El estado guardado dice "libre" a propósito: la ficha y la tienda
         tienen que recalcularlo contra el catálogo. */
      await setupPage(page, { perfil: 'minorista', provincia: 'Buenos Aires', localidad: zona.localidad, zonaStatus: 'libre', mutarCatalogo: catalogo });
      let pedidoMp: any = null;
      await page.route(WORKER + '/**', async (r) => {
        pedidoMp = (Object.values(await getCollection(page, 'pedidos')) as any[])[0];
        await r.fulfill({ status: 200, json: { init_point: 'https://www.mercadopago.com.ar/checkout/v1/redirect?pref_id=x', monto: e.total } });
      });
      await page.route('https://www.mercadopago.com.ar/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<h1>MP</h1>' }));

      const tienda = await armarCarrito(page, talle, entrega, pago);

      /* Carrito: filas del desglose */
      const box = page.locator('#totals-box');
      await expect(box.locator('.total')).toContainText(pesos(e.total));
      if (e.descuentoPago) await expect(box).toContainText(`Descuento por forma de pago (${CONTADO}%)−$${pesos(e.descuentoPago)}`);
      else await expect(box).not.toContainText('forma de pago');
      if (e.descuentoRetiro) await expect(box).toContainText(`Descuento por retiro en sucursal (${RETIRO}%)−$${pesos(e.descuentoRetiro)}`);
      else await expect(box).not.toContainText('retiro en sucursal');

      /* Confirmar y revisar el pedido guardado */
      await tienda.llenarDatosMinorista(entrega === 'envio'
        ? { nombre: 'Ana Test', direccion: 'Calle 1', provincia: 'Buenos Aires', localidad: zona.localidad, cp: '7000' }
        : { nombre: 'Ana Test' });
      await tienda.confirmarPedido();
      let pedido: any;
      if (pago === 'mercadopago') {
        await page.waitForURL(/mercadopago\.com\.ar/);
        pedido = pedidoMp;
      } else {
        await expect(tienda.confirmModal).toHaveClass(/open/);
        pedido = (Object.values(await getCollection(page, 'pedidos')) as any[])[0];
      }
      expect(pedido.items[0].precio).toBe(e.precio);
      expect({
        subtotal: pedido.subtotal, descuentoPago: pedido.descuentoPago || 0, descuentoRetiro: pedido.descuentoRetiro || 0,
        envio: pedido.envio, total: pedido.total
      }).toEqual({ subtotal: e.subtotal, descuentoPago: e.descuentoPago, descuentoRetiro: e.descuentoRetiro, envio: e.envio, total: e.total });
      expect(pedido.cliente.zonaStatus).toBe(zona.zonaLibre ? 'libre' : 'con_mayorista');

      /* MercadoPago: el Worker real tiene que llegar al mismo total */
      if (pago === 'mercadopago') {
        test.skip(!existsSync(WORKER_TENANT), 'falta el repo lfs-pagos al lado de este');
        const { recalcularPedido } = await import(pathToFileURL(WORKER_TENANT).href);
        const r = recalcularPedido({ ...pedido, estado: 'pendiente' }, CATALOGO);
        expect(r.total).toBe(pedido.total);
        expect(r.descuentoRetiro).toBe(e.descuentoRetiro);
      }
    });
  }
});

test.describe('Matriz de descuentos — mayorista sin descuentos @regresion @checkout @mayorista', () => {
  for (const entrega of ['retiro', 'envio']) {
    test(`mayorista · ${entrega}: precio mayorista + IVA, sin descuento por retiro @regresion`, async ({ page }) => {
      await setupPage(page, {
        perfil: 'mayorista', codigoHashValido: CODIGO_MAYO_INDIVIDUAL_HASH, mayoristaData: mayoristaSample,
        firebase: { collections: { mayoristas_activos: { [CODIGO_MAYO_INDIVIDUAL_HASH]: mayoristaSample } } },
        mutarCatalogo: catalogo
      });
      await expect(page.locator('#promo-retiro')).toHaveCount(0); // todavía no cargó la tienda
      const tienda = await armarCarrito(page, '40', entrega);
      await expect(page.locator('#promo-retiro')).toBeHidden();
      await expect(page.locator('#tog-retiro')).toHaveText('Retiro en local');
      const subtotal = base('precio_mayorista') * QTY;
      const total = subtotal + Math.round(subtotal * IVA / 100);
      await expect(page.locator('#totals-box')).not.toContainText('retiro en sucursal');
      await expect(page.locator('#totals-box .total')).toContainText(pesos(total));
      /* La dirección de envío del mayorista sale de su ficha */
      if (entrega === 'envio') await expect(tienda.inpDireccion).toHaveValue(mayoristaSample.direccion);
      await tienda.confirmarPedido();
      await expect(tienda.confirmModal).toHaveClass(/open/);
      const [p] = Object.values(await getCollection(page, 'pedidos')) as any[];
      expect(p.descuentoRetiro).toBeUndefined();
      expect(p.total).toBe(total);
    });
  }
});
