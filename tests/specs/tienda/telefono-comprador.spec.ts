import { test, expect } from '@playwright/test';
import { setupPage, getCollection } from '../../helpers/setup';
import { TiendaPage } from '../../pages/tienda.page';
import { loginStaff } from '../../helpers/portal';
import { CODIGO_MAYO_INDIVIDUAL_HASH, mayoristaSample } from '../../fixtures/test-data';

const minorista = { perfil: 'minorista' as const, provincia: 'Buenos Aires', localidad: 'Bahía Blanca', zonaStatus: 'libre' };
const carrito = [{ id: 1, nombre: 'Camisa', categoria: 'Camisas', talle: 'M', qty: 1, precio: 22000, recargoTalle: 0 }];

test.describe('Celular del comprador @tienda @checkout', () => {
  test('normaliza las formas comunes de escribir un celular argentino @tienda', async ({ page }) => {
    await setupPage(page, minorista);
    await page.goto('/tienda.html');
    const r = await page.evaluate(() => {
      const n = (window as any).CattCore.normalizarCelular;
      return ['2244 15 123456', '02244-15-123456', '+54 9 2244 123456', '5492244123456', '11 1234-5678', '011 15 1234 5678', '123', 'abc', '2244123456789'].map(n);
    });
    expect(r).toEqual(['5492244123456', '5492244123456', '5492244123456', '5492244123456', '5491112345678', '5491112345678', null, null, null]);
  });

  test('retiro en el local: sin celular no deja confirmar @checkout', async ({ page }) => {
    await setupPage(page, { ...minorista, cart: carrito });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await tienda.abrirCarrito();
    await tienda.llenarDatosMinorista({ nombre: 'Ana', telefono: null });
    await tienda.confirmarPedidoBtn();
    await expect(page.locator('#toast')).toContainText('celular');
    await expect(page.locator('#in-telefono')).toBeFocused();
    expect(Object.keys(await getCollection(page, 'pedidos'))).toHaveLength(0);

    await tienda.llenarDatosMinorista({ telefono: '123' });
    await tienda.confirmarPedidoBtn();
    await expect(page.locator('#toast')).toContainText('código de área');
    expect(Object.keys(await getCollection(page, 'pedidos'))).toHaveLength(0);
  });

  test('envío: el celular queda guardado normalizado en el pedido @checkout', async ({ page }) => {
    await setupPage(page, { ...minorista, cart: carrito });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await tienda.abrirCarrito();
    await tienda.elegirEnvio();
    await tienda.llenarDatosMinorista({ nombre: 'Ana', direccion: 'Calle 123', provincia: 'Buenos Aires', localidad: 'Bahía Blanca', telefono: '0291 15 555-1234' });
    await tienda.confirmarPedido();
    await expect(tienda.confirmModal).toBeVisible({ timeout: 5000 });
    const [p] = Object.values(await getCollection(page, 'pedidos')) as any[];
    expect(p.cliente.whatsapp).toBe('5492915551234');
  });

  test('el mayorista con datos no ve ni necesita el campo @mayorista', async ({ page }) => {
    await setupPage(page, {
      perfil: 'mayorista', codigoHashValido: CODIGO_MAYO_INDIVIDUAL_HASH, mayoristaData: mayoristaSample,
      firebase: { collections: { mayoristas_activos: { [CODIGO_MAYO_INDIVIDUAL_HASH]: mayoristaSample } } },
      cart: [{ ...carrito[0], qty: 5, precio: 14500 }]
    });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await tienda.abrirCarrito();
    await expect(page.locator('#in-telefono')).toBeHidden();
  });
});

test.describe('Celular en la cola de pedidos @pedidos', () => {
  const base = { codigo: 'K7M2Q9X4PZ', estado: 'pendiente', modalidad: 'retiro', metodoPago: 'local', items: [], subtotal: 1, envio: 0, total: 1, creadoEn: '2026-12-07T12:00:00Z' };

  test('la tarjeta y el detalle muestran el celular con WhatsApp y llamada @pedidos', async ({ page }) => {
    await setupPage(page, { firebase: { collections: { pedidos: {
      K7M2Q9X4PZ: { ...base, cliente: { nombre: 'Ana Prueba', perfil: 'minorista', whatsapp: '5492244123456' } }
    } } } });
    await page.goto('/pedidos.html');
    await loginStaff(page);
    await expect(page.locator('.card-tel').first()).toContainText('2244 12-3456');
    await page.waitForFunction(() => (window as any).showDetail);
    await page.evaluate(() => (window as any).showDetail({
      id: 'K7M2Q9X4PZ', codigo: 'K7M2Q9X4PZ', estado: 'pendiente', modalidad: 'retiro', items: [], subtotal: 1, envio: 0, total: 1,
      cliente: { nombre: 'Ana Prueba', perfil: 'minorista', whatsapp: '5492244123456' }
    }));
    const contacto = page.locator('#modal-detail .cli-contacto');
    await expect(contacto).toContainText('2244 12-3456');
    await expect(contacto.getByRole('link', { name: 'WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/5492244123456\?text=/);
    await expect(contacto.getByRole('link', { name: 'Llamar' })).toHaveAttribute('href', 'tel:+5492244123456');
  });

  test('un pedido viejo sin celular lo avisa @pedidos', async ({ page }) => {
    await setupPage(page);
    await page.goto('/pedidos.html');
    await loginStaff(page);
    await page.waitForFunction(() => (window as any).showDetail);
    await page.evaluate(() => (window as any).showDetail({
      id: 'K7M2Q9X4PZ', codigo: 'K7M2Q9X4PZ', estado: 'pendiente', modalidad: 'retiro', items: [], subtotal: 1, envio: 0, total: 1,
      cliente: { nombre: 'Viejo', perfil: 'minorista', whatsapp: '' }
    }));
    await expect(page.locator('#modal-detail')).toContainText('Sin teléfono');
  });
});
