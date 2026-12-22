/**
 * Filtros por Tipo (Vestir/Sport), Manga (Corta/Larga) y Composición
 * (100% Algodón / 65% Poliéster 35% Algodón). Se combinan entre sí.
 * Las prendas sin cargar (o "No aplica") no aparecen al filtrar por ese dato.
 */
import { test, expect, Page } from '@playwright/test';
import { setupPage, getGithubFile } from '../../helpers/setup';
import { entrarAlPortal, filaProducto } from '../../helpers/portal';
import { TiendaPage } from '../../pages/tienda.page';

const minorista = { perfil: 'minorista' as const, provincia: 'Buenos Aires', localidad: 'Bahía Blanca', zonaStatus: 'libre' };
/* 1 Oxford Blanca: vestir/larga/algodón · 2 Oxford Celeste: vestir/corta/poli ·
   3 Grafa: sport/larga/no_aplica · 4 Pantalón negro: vestir/no_aplica/algodón ·
   5, 7, 8: sin cargar (prendas viejas) */
const atributos = (c: any) => {
  const set = (id: number, tipo_prenda: string, manga: string, composicion: string) => {
    const p = c.categorias.flatMap((x: any) => x.productos).find((x: any) => x.id === id);
    Object.assign(p, { tipo_prenda, manga, composicion });
  };
  set(1, 'vestir', 'larga', 'algodon');
  set(2, 'vestir', 'corta', 'poliester_algodon');
  set(3, 'sport', 'larga', 'no_aplica');
  set(4, 'vestir', 'no_aplica', 'algodon');
};
const visibles = async (page: Page) => (await page.locator('#catalog .pcard:visible').evaluateAll(
  (els: Element[]) => els.map(e => Number(new URL((e as HTMLAnchorElement).href).searchParams.get('id'))))).sort((a, b) => a - b);
const pill = (page: Page, texto: string) => page.locator('#atrib-strip .atrib-pill', { hasText: new RegExp(`^${texto}$`) });

test.describe('Filtros por tipo, manga y composición @tienda', () => {
  test('sin datos cargados no aparece la barra de filtros @tienda', async ({ page }) => {
    await setupPage(page, minorista);
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(tienda.catalog).toBeVisible();
    await expect(page.locator('#atrib-strip')).toBeHidden();
  });

  test('cada filtro solo y combinados; las prendas sin cargar no aparecen @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, mutarCatalogo: atributos });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(page.locator('#atrib-strip')).toBeVisible();
    expect(await visibles(page)).toEqual([1, 2, 3, 4, 5, 7, 8]);

    await pill(page, 'Vestir').click();
    expect(await visibles(page)).toEqual([1, 2, 4]);
    await pill(page, 'Larga').click();                 // vestir + larga
    expect(await visibles(page)).toEqual([1]);
    await pill(page, 'Larga').click();                 // se destilda
    await pill(page, '65% Poliéster 35% Algodón').click(); // vestir + poli
    expect(await visibles(page)).toEqual([2]);
    await pill(page, 'Sport').click();                 // cambia vestir por sport: sport + poli
    expect(await visibles(page)).toEqual([]);
    await expect(page.locator('#sin-resultados')).toContainText('combinación de filtros');

    await page.locator('#atrib-strip .atrib-limpiar').click();
    expect(await visibles(page)).toEqual([1, 2, 3, 4, 5, 7, 8]);

    await pill(page, 'Larga').click();                 // "No aplica" (pantalón) no entra
    expect(await visibles(page)).toEqual([1, 3]);
    await pill(page, '100% Algodón').click();          // larga + algodón
    expect(await visibles(page)).toEqual([1]);
  });

  test('se combina con la categoría y el buscador @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, mutarCatalogo: atributos });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await pill(page, 'Vestir').click();
    await tienda.categoryPill('Pantalones').click();
    expect(await visibles(page)).toEqual([4]);
    await tienda.categoryPill('Todos').click();
    await page.locator('#search').fill('celeste');
    await page.locator('#search').dispatchEvent('input');
    await expect.poll(() => visibles(page)).toEqual([2]);
  });

  test('solo ofrece opciones que tiene alguna prenda @tienda', async ({ page }) => {
    await setupPage(page, { ...minorista, mutarCatalogo: (c: any) => {
      const p = c.categorias[0].productos[0]; Object.assign(p, { tipo_prenda: 'vestir', manga: 'no_aplica', composicion: 'no_aplica' });
    } });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(page.locator('#atrib-strip .atrib-pill')).toHaveText(['Vestir']);
  });
});

test.describe('Portal: tipo, manga y composición @portal', () => {
  test('se eligen de una lista fija y se publican; las prendas nuevas los exigen @portal', async ({ page }) => {
    await setupPage(page, {});
    const portal = await entrarAlPortal(page);
    await portal.abrirTab('catalogo');
    const fila = filaProducto(page, 1);
    await fila.locator('.expandable-head').click();
    const sel = (campo: string) => fila.locator(`select[data-atributo="${campo}"]`);
    await expect(sel('tipo_prenda').locator('option')).toHaveText(['— Sin cargar —', 'No aplica', 'Vestir', 'Sport']);
    await expect(sel('manga').locator('option')).toHaveText(['— Sin cargar —', 'No aplica', 'Corta', 'Larga']);
    await expect(sel('composicion').locator('option')).toHaveText(['— Sin cargar —', 'No aplica', '100% Algodón', '65% Poliéster 35% Algodón']);

    // empezar a completar una prenda obliga a terminarla
    await sel('tipo_prenda').selectOption('vestir');
    const avisos: string[] = [];
    page.removeAllListeners('dialog');
    page.on('dialog', d => { avisos.push(d.message()); d.accept().catch(() => {}); });
    await page.evaluate(() => (window as any).publishChanges());
    expect(avisos.join('\n')).toContain('falta Manga, Composición');

    await sel('manga').selectOption('larga');
    await sel('composicion').selectOption('no_aplica');
    await page.evaluate(() => (window as any).publishChanges());
    await expect.poll(() => {
      const d = JSON.parse(getGithubFile(page, 'productos.json') || '{}');
      const p = d.categorias.flatMap((c: any) => c.productos).find((x: any) => x.id === 1);
      return [p.tipo_prenda, p.manga, p.composicion];
    }).toEqual(['vestir', 'larga', 'no_aplica']);
  });
});
