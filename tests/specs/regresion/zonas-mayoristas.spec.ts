/**
 * Zonas bloqueadas para minoristas = mayoristas activos con "Bloquea su zona".
 *
 * Antes las zonas eran una lista aparte en productos.json: no se enteraba de
 * bajas ni ediciones (la tienda mostraba un mayorista borrado) y agrupaba toda
 * una provincia bajo el primer mayorista cargado.
 */
import { test, expect, Page } from '@playwright/test';
import { setupPage, getCollection, getGithubFile } from '../../helpers/setup';
import { entrarAlPortal } from '../../helpers/portal';
import { TiendaPage } from '../../pages/tienda.page';
import { solicitudPendienteSample } from '../../fixtures/test-data';

const may = (nombre: string, localidad: string, extra: any = {}) => ({
  nombre, negocio: nombre + ' SRL', provincia: 'Buenos Aires', localidad,
  telefono: '', whatsapp: '549224400000' + nombre.length, direccion: 'Calle 1', codigoPostal: '', ...extra
});

/* Lo que hay hoy en producción: varias localidades colgadas de una mayorista
   que ya no existe. */
const ZONAS_VIEJAS = [{
  provincia: 'Buenos Aires',
  localidades: ['Pontevedra', 'Mar del Plata', 'Laprida'],
  mayorista: { nombre: 'Karina — Celiropa', telefono: '1122998877', whatsapp: '', direccion: 'Plaza 543' }
}];

const zonasPublicadas = (page: Page) => JSON.parse(getGithubFile(page, 'productos.json') || '{}').zonas_mayoristas;
const resumen = (zonas: any[]) => zonas.map(z => `${z.localidades.join('+')}=${z.mayorista.nombre}`);

test.describe('Zonas bloqueadas desde mayoristas activos @regresion @mayorista', () => {

  test('cálculo: una zona por mayorista con sus datos; los viejos respetan lo publicado @regresion', async ({ page }) => {
    await setupPage(page, {});
    await page.goto('/tienda.html');
    const r = await page.evaluate((viejas) => {
      const C = (window as any).CattCore;
      const zonas = C.zonasDesdeMayoristas([
        { nombre: 'Ana', negocio: 'A', provincia: 'Buenos Aires', localidad: 'Pontevedra' },            // viejo, estaba bloqueado
        { nombre: 'Beto', negocio: 'B', provincia: 'Buenos Aires', localidad: 'Maipú' },               // viejo, no estaba
        { nombre: 'Carla', negocio: 'C', provincia: 'Buenos Aires', localidad: 'Tandil', bloqueaZona: true },
        { nombre: 'Dani', negocio: 'D', provincia: 'Buenos Aires', localidad: 'Laprida', bloqueaZona: false },
        { nombre: 'Eva', negocio: 'E', provincia: 'Buenos Aires', localidad: '', bloqueaZona: true }   // sin localidad
      ], viejas);
      return zonas.map((z: any) => `${z.localidades[0]}=${z.mayorista.nombre}`);
    }, ZONAS_VIEJAS);
    expect(r).toEqual(['Pontevedra=Ana — A', 'Tandil=Carla — C']);
  });

  test('migración: el aviso muestra qué cambia y al publicar quedan los mayoristas reales @regresion', async ({ page }) => {
    await setupPage(page, {
      mutarCatalogo: (c: any) => { c.zonas_mayoristas = ZONAS_VIEJAS; },
      firebase: { collections: { mayoristas_activos: {
        h1: may('Ana', 'Pontevedra'), h2: may('Beto', 'Maipú'), h3: may('Carla', 'Mar del Plata')
      } } }
    });
    const portal = await entrarAlPortal(page);
    await portal.abrirTab('zonas');
    const aviso = page.locator('#tab-zonas .zonas-pendientes');
    await expect(aviso).toBeVisible();
    await expect(aviso).toContainText('Pontevedra, Buenos Aires: Karina — Celiropa → Ana — Ana SRL');
    await expect(aviso).toContainText('Mar del Plata, Buenos Aires: Karina — Celiropa → Carla — Carla SRL');
    await expect(aviso).toContainText('Laprida, Buenos Aires (hoy muestra a Karina — Celiropa)');
    // el cliente no lo había bloqueado: compra, pero sin la bonificación de zona libre
    await expect(aviso).toContainText(/sin la bonificación[\s\S]*Maipú, Buenos Aires/);

    await aviso.getByRole('button', { name: 'Publicar zonas' }).click();
    await expect(aviso).toBeHidden();
    expect(resumen(zonasPublicadas(page))).toEqual(['Mar del Plata=Carla — Carla SRL', 'Pontevedra=Ana — Ana SRL']);
    expect(JSON.parse(getGithubFile(page, 'productos.json') || '{}').localidades_con_mayorista)
      .toEqual([{ provincia: 'Buenos Aires', localidad: 'Maipú' }]);
    const act = await getCollection(page, 'mayoristas_activos');
    expect([act.h1.bloqueaZona, act.h2.bloqueaZona, act.h3.bloqueaZona]).toEqual([true, false, true]);
    await expect(page.locator('#zonas-list')).not.toContainText('Karina');
  });

  test('tildar y destildar "Bloquea su zona" publica solo @regresion', async ({ page }) => {
    await setupPage(page, {
      firebase: { collections: { mayoristas_activos: { h2: may('Beto', 'Maipú', { bloqueaZona: false }) } } }
    });
    const portal = await entrarAlPortal(page);
    await portal.abrirTab('mayoristas');
    await portal.abrirSubtab('activos');
    const chk = page.locator('.activo-row', { hasText: 'Beto' }).locator('.zona-toggle input');
    await expect(chk).not.toBeChecked();
    await chk.check();
    await expect.poll(() => resumen(zonasPublicadas(page) || [])).toEqual(['Maipú=Beto — Beto SRL']);
    await chk.uncheck();
    await expect.poll(() => resumen(zonasPublicadas(page) || [])).toEqual([]);
  });

  test('dar de baja al mayorista libera su zona en la tienda @regresion', async ({ page }) => {
    await setupPage(page, {
      mutarCatalogo: (c: any) => { c.zonas_mayoristas = [{ provincia: 'Buenos Aires', localidades: ['Maipú'],
        mayorista: { nombre: 'Beto — Beto SRL', telefono: '', whatsapp: '5492244000004', direccion: 'Calle 1' } }]; },
      firebase: { collections: { mayoristas_activos: { h2: may('Beto', 'Maipú', { bloqueaZona: true }) } } }
    });
    const portal = await entrarAlPortal(page);
    await portal.abrirTab('mayoristas');
    await portal.abrirSubtab('activos');
    await page.locator('.activo-row', { hasText: 'Beto' }).getByRole('button', { name: 'Eliminar' }).click();
    await expect.poll(() => resumen(zonasPublicadas(page) || ['sin publicar'])).toEqual([]);
  });

  test('aprobar una solicitud bloquea su zona por defecto y se puede destildar @regresion', async ({ page }) => {
    await setupPage(page, {
      firebase: { collections: { solicitudes_mayoristas: { SOLDOC1: solicitudPendienteSample } } }
    });
    const portal = await entrarAlPortal(page);
    await portal.abrirTab('mayoristas');
    await portal.abrirSubtab('solicitudes');
    await page.locator('#solicitudes-list .item-row', { hasText: solicitudPendienteSample.solicitante.negocio })
      .getByRole('button', { name: /Aceptar/ }).click();
    await expect(page.locator('#mc-zona-check')).toBeChecked();
    await expect.poll(() => resumen(zonasPublicadas(page) || [])).toEqual(['La Plata=María Gómez — Boutique Central']);

    await page.locator('#mc-zona-check').uncheck();
    await expect.poll(() => resumen(zonasPublicadas(page) || [])).toEqual([]);
    const act = Object.values(await getCollection(page, 'mayoristas_activos')) as any[];
    expect(act[0].bloqueaZona).toBe(false);
  });
});

test.describe('Tienda: la zona del minorista se revisa en cada visita @tienda @minorista', () => {
  const ZONA_MAIPU = [{ provincia: 'Buenos Aires', localidades: ['Maipú'],
    mayorista: { nombre: 'Beto — Beto SRL', telefono: '', whatsapp: '5492244000004', direccion: 'Calle 1' } }];

  test('quien entró como zona libre y después se bloqueó, ve al mayorista correcto @minorista', async ({ page }) => {
    await setupPage(page, { perfil: 'minorista', provincia: 'Buenos Aires', localidad: 'Maipú', zonaStatus: 'libre',
      mutarCatalogo: (c: any) => { c.zonas_mayoristas = ZONA_MAIPU; } });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(tienda.zoneBlockedContainer).toBeVisible();
    await expect(tienda.zoneBlockedContainer).toContainText('Beto — Beto SRL');
    await expect(tienda.catalog).toBeHidden();
  });

  test('si se liberó la zona, vuelve a comprar sin pedirle los datos de nuevo @minorista', async ({ page }) => {
    await setupPage(page, { perfil: 'minorista', provincia: 'Buenos Aires', localidad: 'Maipú', zonaStatus: 'bloqueada' });
    const tienda = new TiendaPage(page);
    await tienda.goto();
    await expect(tienda.catalog).toBeVisible();
    await expect(tienda.zoneBlockedContainer).toBeHidden();
    expect(await page.evaluate(() => localStorage.getItem('catt_zona_status'))).toBe('libre');
  });
});
