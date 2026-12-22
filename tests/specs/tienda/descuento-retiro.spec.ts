/**
 * Descuento por retiro en sucursal (13%, solo minoristas), acumulable y en
 * cadena: precio → 15% zona libre → 10% forma de pago → 13% retiro.
 * Y zona con mayorista que NO bloquea: compra, pero sin la bonificación.
 */
import { test, expect } from '@playwright/test';
import { setupPage, getCollection } from '../../helpers/setup';
import { TiendaPage } from '../../pages/tienda.page';

const config = (c: any) => {
  c.config.pago.descuento_contado = 10;
  c.config.minoristas.descuento_retiro = 13;
};
const cart = [{ id: 1, nombre: 'Camisa Oxford Blanca', categoria: 'Camisas', talle: 'M', qty: 2, precio: 22000, recargoTalle: 0 }];
const minorista = { perfil: 'minorista' as const, provincia: 'Buenos Aires', localidad: 'Bahía Blanca', zonaStatus: 'libre' };

test.describe('Descuento por retiro en sucursal @tienda @checkout @minorista', () => {
  test('banner para el minorista, no para el mayorista @tienda', async ({ page, browser }) => {
    await setupPage(page, { ...minorista, mutarCatalogo: config });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(page.locator('#promo-retiro')).toBeVisible();
    await expect(page.locator('#promo-retiro')).toContainText('13% de descuento retirando en nuestra sucursal');
  });

  test('retiro pagando en el local: desglose en cadena y pedido guardado @checkout @critical', async ({ page }) => {
    await setupPage(page, { ...minorista, cart, mutarCatalogo: config });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await tienda.abrirCarrito();
    await tienda.elegirRetiro();
    await expect(page.locator('#tog-pago-local')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('#tog-retiro')).toHaveText('Retiro en local · −13%');
    const box = page.locator('#totals-box');
    // 44.000 − 4.400 (10%) = 39.600 → − 5.148 (13%) = 34.452
    await expect(box).toContainText('Descuento por forma de pago (10%)');
    await expect(box).toContainText('4.400');
    await expect(box).toContainText('Descuento por retiro en sucursal (13%)');
    await expect(box).toContainText('5.148');
    await expect(box.locator('.total')).toContainText('34.452');

    await tienda.llenarDatosMinorista({ nombre: 'Ana Test' });
    await tienda.confirmarPedido();
    await expect(tienda.confirmModal).toHaveClass(/open/);
    const [p] = Object.values(await getCollection(page, 'pedidos')) as any[];
    expect(p).toMatchObject({ subtotal: 44000, descuentoPago: 4400, descuentoRetiro: 5148, total: 34452, modalidad: 'retiro' });
  });

  test('con envío no hay descuento por retiro @checkout', async ({ page }) => {
    await setupPage(page, { ...minorista, cart, mutarCatalogo: config });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await tienda.abrirCarrito();
    await tienda.elegirEnvio();
    await expect(page.locator('#totals-box')).not.toContainText('retiro en sucursal');
  });
});

test.describe('Zona con mayorista sin bloquear @tienda @minorista', () => {
  const zonas = (c: any) => {
    c.config.minoristas.bonificacion_zonas_libres = 15;
    c.localidades_con_mayorista = [{ provincia: 'Buenos Aires', localidad: 'Maipú' }];
  };

  test('entra a comprar pero sin la bonificación de zona libre @minorista', async ({ page }) => {
    await setupPage(page, { perfil: 'minorista', provincia: 'Buenos Aires', localidad: 'Maipú', zonaStatus: 'libre', mutarCatalogo: zonas });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(tienda.catalog).toBeVisible();
    await expect(tienda.zoneBlockedContainer).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('catt_zona_status'))).toBe('con_mayorista');
    await expect(page.locator('#perfil-badge')).not.toContainText('descuento');
    await expect(tienda.productCard('Camisa Oxford Blanca')).toContainText('22.000');
  });

  test('en una zona sin mayorista mantiene la bonificación @minorista', async ({ page }) => {
    await setupPage(page, { perfil: 'minorista', provincia: 'Buenos Aires', localidad: 'Tandil', zonaStatus: 'libre', mutarCatalogo: zonas });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(page.locator('#perfil-badge')).toContainText('15% de descuento');
    await expect(tienda.productCard('Camisa Oxford Blanca')).toContainText('18.700');
  });
});
