import { test, expect } from '@playwright/test';
import { setupPage } from '../../helpers/setup';
import { TiendaPage } from '../../pages/tienda.page';
import { ProductoPage } from '../../pages/producto.page';
import { CODIGO_MAYO_INDIVIDUAL_HASH, mayoristaSample } from '../../fixtures/test-data';

const minorista = { perfil: 'minorista' as const, provincia: 'Buenos Aires', localidad: 'Bahía Blanca', zonaStatus: 'libre' };
/* fixture: 1 y 2 camisas (S..XXL), 4 y 5 pantalones (38..48). */
const STOCK = {
  1: { variantes: { M: { Blanco: { cantidad: 3, hex: '#fff' } }, L: { Blanco: { cantidad: 0, hex: '#fff' } } } },
  2: { variantes: { M: { Negro: { cantidad: 0, hex: '#000' } }, L: { Negro: { cantidad: 0, hex: '#000' } } } },
  4: { variantes: { '40': { Azul: { cantidad: 2, hex: '#00f' } }, '44': { Azul: { cantidad: 1, hex: '#00f' } } } }
};
const nombre = (c: any, id: number) => c.categorias.flatMap((x: any) => x.productos).find((p: any) => p.id === id).nombre;

test.describe('Stock en 0: guardado pero no visible @tienda', () => {
  test('la prenda con todo en 0 no aparece; sin stock cargado se muestra igual @tienda', async ({ page }) => {
    let n2 = '', n5 = '';
    await setupPage(page, { ...minorista, firebase: { collections: { stock: STOCK } }, mutarCatalogo: (c: any) => { n2 = nombre(c, 2); n5 = nombre(c, 5); } });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(page.locator('.pcard[href*="id=1"]')).toHaveCount(1);
    await expect(page.locator('.pcard[href*="id=2"]')).toHaveCount(0);   // todo en 0
    await expect(page.locator('.pcard[href*="id=5"]')).toHaveCount(1);   // sin stock cargado: como antes
    void n2; void n5;
  });

  test('si el link de una prenda agotada se abre, avisa y no deja agregar @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, firebase: { collections: { stock: STOCK } } });
    const prod = new ProductoPage(page);
    await prod.goto(2);
    await prod.esperarCarga();
    await expect(page.locator('#sin-stock-msg')).toBeVisible();
    await expect(page.locator('#talles-grid .talle-btn')).toHaveCount(0);
    await expect(page.locator('#add-cart-btn')).toBeDisabled();
  });

  test('los destacados agotados no aparecen en la portada @landing', async ({ page }) => {
    await setupPage(page, { firebase: { collections: { stock: STOCK } }, mutarCatalogo: (c: any) => {
      c.categorias.forEach((cat: any) => cat.productos.forEach((p: any) => { p.destacado = [1, 2].includes(p.id); }));
    } });
    await page.goto('/index.html');
    await expect(page.locator('#destacados-grid a[href*="id=1"]')).toHaveCount(1);
    await expect(page.locator('#destacados-grid a[href*="id=2"]')).toHaveCount(0);
  });
});

test.describe('Filtro por talle @tienda', () => {
  test('con "Todos" pide elegir categoría; en una categoría ofrece solo talles con stock @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, firebase: { collections: { stock: STOCK } } });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    const strip = page.locator('#talle-strip');
    await expect(strip).toContainText('elegí primero');
    await expect(strip.locator('.talle-pill')).toHaveCount(0);

    await page.locator('.cat-pill', { hasText: 'Pantalones' }).click();
    // 4 tiene stock en 40 y 44; 5 no tiene stock cargado y ofrece 38..46
    await expect(strip.locator('.talle-label')).toContainText('Talle de pantalones');
    await expect(strip.locator('.talle-pill')).toHaveText(['Todos', '38', '40', '42', '44', '46']);

    await strip.locator('.talle-pill', { hasText: /^40$/ }).click();
    await expect(page.locator('.pcard[href*="id=4"]')).toBeVisible();
    await expect(page.locator('.pcard[href*="id=5"]')).toBeVisible();
    await strip.locator('.talle-pill', { hasText: /^38$/ }).click();
    await expect(page.locator('.pcard[href*="id=4"]')).toBeHidden();
    await expect(page.locator('.pcard[href*="id=5"]')).toBeVisible();

    // cambiar de categoría limpia el talle elegido
    await page.locator('.cat-pill', { hasText: 'Camisas' }).click();
    await expect(strip.locator('.talle-pill.active')).toHaveText('Todos');
    // 1 solo tiene M con stock; 3 no tiene stock cargado y ofrece M..XXL
    await expect(strip.locator('.talle-pill')).toHaveText(['Todos', 'M', 'L', 'XL', 'XXL']);
  });

  test('sin resultados muestra un mensaje claro @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, firebase: { collections: { stock: STOCK } } });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await page.locator('.cat-pill', { hasText: 'Pantalones' }).click();
    await page.locator('#talle-strip .talle-pill', { hasText: /^44$/ }).click();
    await page.locator('#search').fill('zzz');
    await expect(page.locator('#sin-resultados')).toBeVisible();
    await page.locator('#search').fill('');
    await expect(page.locator('#sin-resultados')).toBeHidden();
  });
});

test.describe('Stock oculto: casos borde @tienda @regresion', () => {
  test('si no se puede leer el stock, se muestra todo (mejor de más que esconder ventas) @regresion', async ({ page }) => {
    await setupPage(page, { ...minorista, firebase: { collections: { stock: STOCK }, failReadsFrom: ['stock'] } });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(page.locator('.pcard[href*="id=2"]')).toHaveCount(1);
  });

  test('al reponer, la prenda vuelve a aparecer sola @regresion', async ({ page }) => {
    const repuesto = { ...STOCK, 2: { variantes: { M: { Negro: { cantidad: 4, hex: '#000' } }, L: { Negro: { cantidad: 0, hex: '#000' } } } } };
    await setupPage(page, { ...minorista, firebase: { collections: { stock: repuesto } } });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(page.locator('.pcard[href*="id=2"]')).toHaveCount(1);
    const prod = new ProductoPage(page);
    await prod.goto(2);
    await prod.esperarCarga();
    await expect(page.locator('#talles-grid .talle-btn')).toHaveText(['M']);
  });

  test('el mayorista tampoco ve lo agotado @mayorista', async ({ page }) => {
    await setupPage(page, {
      perfil: 'mayorista', codigoHashValido: CODIGO_MAYO_INDIVIDUAL_HASH, mayoristaData: mayoristaSample,
      firebase: { collections: { stock: STOCK, mayoristas_activos: { [CODIGO_MAYO_INDIVIDUAL_HASH]: mayoristaSample } } }
    });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(page.locator('.pcard[href*="id=1"]')).toHaveCount(1);
    await expect(page.locator('.pcard[href*="id=2"]')).toHaveCount(0);
  });

  test('el filtro por talle se combina con el buscador @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, firebase: { collections: { stock: STOCK } }, mutarCatalogo: (c: any) => {
      c.categorias[1].productos[0].nombre = 'Pantalón Sport';
      c.categorias[1].productos[1].nombre = 'Pantalón Vestir';
    } });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await page.locator('.cat-pill', { hasText: 'Pantalones' }).click();
    await page.locator('#talle-strip .talle-pill', { hasText: /^40$/ }).click();
    await page.locator('#search').fill('vestir');
    await expect(page.locator('.pcard[href*="id=5"]')).toBeVisible();
    await expect(page.locator('.pcard[href*="id=4"]')).toBeHidden();
  });
});

test.describe('Botón "Agregar al carrito" con talle y color @tienda', () => {
  const STOCK_COLORES = {
    1: { variantes: { M: { Blanco: { cantidad: 3, hex: '#fff' }, Celeste: { cantidad: 2, hex: '#9cf' } } } }
  };
  const hint = (page: any) => page.locator('#add-cart-hint');

  test('deshabilitado y con aviso hasta elegir talle y color @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, firebase: { collections: { stock: STOCK_COLORES } } });
    const prod = new ProductoPage(page);
    await prod.goto(1);
    await prod.esperarCarga();
    await expect(prod.addCartBtn).toBeDisabled();
    await expect(hint(page)).toHaveText('Elegí talle y color para agregar la prenda al carrito.');
    await expect(hint(page)).toHaveCSS('color', 'rgb(128, 0, 32)');   // bordó
    const [h, btn] = [await hint(page).boundingBox(), await prod.addCartBtn.boundingBox()];
    expect(h!.y + h!.height).toBeLessThanOrEqual(btn!.y);              // arriba del botón

    await prod.elegirTalle('M');
    await expect(prod.addCartBtn).toBeDisabled();
    await expect(hint(page)).toHaveText('Ahora elegí un color para agregar la prenda al carrito.');

    await page.locator('#colores-grid .color-chip', { hasText: 'Celeste' }).click();
    await expect(prod.addCartBtn).toBeEnabled();
    await expect(hint(page)).toBeHidden();
  });

  test('deshabilitado se ve gris, no negro @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, firebase: { collections: { stock: STOCK_COLORES } } });
    const prod = new ProductoPage(page);
    await prod.goto(1);
    await prod.esperarCarga();
    await expect(prod.addCartBtn).toHaveCSS('background-color', 'rgb(229, 229, 229)');
  });

  test('sin colores cargados pide solo el talle y habilita al elegirlo @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, firebase: { collections: { stock: {} } } });
    const prod = new ProductoPage(page);
    await prod.goto(5);
    await prod.esperarCarga();
    await expect(hint(page)).toHaveText('Elegí un talle para agregar la prenda al carrito.');
    await page.locator('#talles-grid .talle-btn:not([disabled])').first().click();
    await expect(prod.addCartBtn).toBeEnabled();
    await expect(hint(page)).toBeHidden();
  });
});
