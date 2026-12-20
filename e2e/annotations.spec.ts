import type { Page } from '@playwright/test';
import { expect, makePdf, sendPdf, test } from './fixtures.ts';

/** Abre um PDF de 3 páginas no leitor e devolve o id do documento. */
async function openDoc(page: Page): Promise<string> {
  await sendPdf(page, 'Anotar.pdf', await makePdf(3));
  await page.getByRole('link', { name: /Anotar/ }).click();
  await expect(page.locator('.page[data-page-number="1"] .ann-host')).toBeAttached();
  await expect(page.getByRole('button', { name: /Caneta/ })).toBeEnabled();
  return page.url().split('/').pop()!;
}

async function pageBox(page: Page, n = 1) {
  return (await page.locator(`.page[data-page-number="${n}"]`).boundingBox())!;
}

/** Arrasta o mouse em linha reta, em posições relativas à página (0 a 1). */
async function drag(page: Page, from: [number, number], to: [number, number], steps = 12) {
  const box = await pageBox(page);
  await page.mouse.move(box.x + box.width * from[0], box.y + box.height * from[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width * to[0], box.y + box.height * to[1], { steps });
  await page.mouse.up();
}

async function serverItems(page: Page, id: string) {
  const res = await page.request.get(new URL(`/api/documents/${id}/annotations`, page.url()).href);
  return (await res.json()).items as { id: string; type: string; data: Record<string, unknown> }[];
}

const inks = (page: Page) => page.locator('.page[data-page-number="1"] .ann-svg path[data-ann-id]');
const status = (page: Page) => page.getByRole('status').filter({ hasText: /Salv|Offline|Erro/ });

test('desenha, salva sozinho, desfaz, refaz e mantém depois de recarregar', async ({ signedIn: page }) => {
  const id = await openDoc(page);
  await page.getByRole('button', { name: /Caneta/ }).click();
  await drag(page, [0.2, 0.3], [0.6, 0.35]);
  await drag(page, [0.2, 0.4], [0.6, 0.42]);
  await expect(inks(page)).toHaveCount(2);
  await expect(status(page)).toHaveText('Salvo');
  expect(await serverItems(page, id)).toHaveLength(2);

  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(inks(page)).toHaveCount(1);
  await page.keyboard.press('Control+z');
  await expect(inks(page)).toHaveCount(0);
  await page.keyboard.press('Control+y');
  await page.getByRole('button', { name: 'Refazer' }).click();
  await expect(inks(page)).toHaveCount(2);
  await expect(status(page)).toHaveText('Salvo');

  await page.reload();
  await expect(inks(page)).toHaveCount(2);
  // Continua no lugar certo depois do zoom.
  const before = (await inks(page).first().boundingBox())!;
  const pageBefore = await pageBox(page);
  await page.getByRole('button', { name: 'Aumentar zoom' }).click();
  await expect.poll(async () => (await pageBox(page)).width).toBeGreaterThan(pageBefore.width);
  const after = (await inks(page).first().boundingBox())!;
  const pageAfter = await pageBox(page);
  expect((after.x - pageAfter.x) / pageAfter.width).toBeCloseTo((before.x - pageBefore.x) / pageBefore.width, 2);
});

test('marca-texto fica translúcido e as duas borrachas funcionam', async ({ signedIn: page }) => {
  const id = await openDoc(page);
  await page.getByRole('button', { name: /Marca-texto/ }).click();
  await drag(page, [0.1, 0.2], [0.9, 0.2]);
  await page.getByRole('button', { name: /Caneta/ }).click();
  await drag(page, [0.1, 0.4], [0.9, 0.4]);
  await expect(inks(page)).toHaveCount(2);
  await expect(inks(page).first()).toHaveAttribute('stroke-opacity', '0.4');

  await page.getByRole('button', { name: /Borracha/ }).click();
  await page.getByRole('radio', { name: 'Só a parte tocada' }).click();
  await drag(page, [0.5, 0.37], [0.5, 0.43], 6);
  await expect(inks(page)).toHaveCount(3);

  await page.getByRole('radio', { name: 'Traço inteiro' }).click();
  await drag(page, [0.3, 0.18], [0.3, 0.22], 4);
  await expect(inks(page)).toHaveCount(2);
  // A passada inteira da borracha volta com um só desfazer.
  await page.keyboard.press('Control+z');
  await expect(inks(page)).toHaveCount(3);
  await page.keyboard.press('Control+z');
  await expect(inks(page)).toHaveCount(2);
  await expect(status(page)).toHaveText('Salvo');
  expect(await serverItems(page, id)).toHaveLength(2);
});

test('caixa de texto: cria, edita, muda fonte e cor, move, redimensiona e exclui', async ({ signedIn: page }) => {
  const id = await openDoc(page);
  await page.getByRole('button', { name: /Texto/ }).click();
  const box = await pageBox(page);
  await page.mouse.click(box.x + box.width * 0.2, box.y + box.height * 0.3);
  const editor = page.getByRole('textbox', { name: 'Texto da anotação' });
  await expect(editor).toBeFocused();
  await page.keyboard.type('Revisar este parágrafo');
  await page.keyboard.press('Escape');
  const text = page.locator('.ann-text', { hasText: 'Revisar este parágrafo' });
  await expect(text).toBeVisible();
  await expect.poll(async () => (await serverItems(page, id))[0]?.data.text).toBe('Revisar este parágrafo');

  // Toque em uma área vazia sem digitar nada não cria caixa.
  await page.mouse.click(box.x + box.width * 0.5, box.y + box.height * 0.7);
  await page.keyboard.press('Escape');
  await expect(page.locator('.ann-text')).toHaveCount(1);

  await page.getByRole('button', { name: /Selecionar/ }).click();
  await text.click();
  await page.getByLabel('Fonte').selectOption('serif');
  await page.getByLabel('Tamanho do texto').selectOption('24');
  await page.getByRole('radio', { name: 'Cor #d32f2f' }).click();
  await expect(text).toHaveCSS('color', 'rgb(211, 47, 47)');
  await expect(text).toHaveCSS('font-family', /Noto Serif/);

  const start = (await text.boundingBox())!;
  await page.mouse.move(start.x + 10, start.y + 10);
  await page.mouse.down();
  await page.mouse.move(start.x + 110, start.y + 60, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await text.boundingBox())!.x).toBeCloseTo(start.x + 100, -1);

  const handle = page.locator('.ann-handle[data-handle="e"]');
  const h = (await handle.boundingBox())!;
  const width = (await text.boundingBox())!.width;
  await page.mouse.move(h.x + h.width / 2, h.y + h.height / 2);
  await page.mouse.down();
  await page.mouse.move(h.x + 120, h.y + h.height / 2, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => (await text.boundingBox())!.width).toBeGreaterThan(width + 80);

  const center = (await text.boundingBox())!;
  await page.mouse.dblclick(center.x + center.width / 2, center.y + center.height / 2);
  await expect(editor).toBeFocused();
  await page.keyboard.press('End');
  await page.keyboard.type('!');
  await page.keyboard.press('Escape');
  await expect(text).toHaveText('Revisar este parágrafo!');

  await text.click();
  await page.keyboard.press('Delete');
  await expect(page.locator('.ann-text')).toHaveCount(0);
  await expect(status(page)).toHaveText('Salvo');
  expect(await serverItems(page, id)).toHaveLength(0);
  await page.keyboard.press('Control+z');
  await expect(text).toHaveText('Revisar este parágrafo!');
});

test('seleciona vários com arraste e exclui', async ({ signedIn: page }) => {
  await openDoc(page);
  await page.getByRole('button', { name: /Caneta/ }).click();
  await drag(page, [0.2, 0.2], [0.3, 0.25]);
  await drag(page, [0.2, 0.3], [0.3, 0.35]);
  await drag(page, [0.7, 0.38], [0.8, 0.4]);
  await page.getByRole('button', { name: /Selecionar/ }).click();
  await drag(page, [0.1, 0.1], [0.5, 0.36]);
  await expect(page.getByText('2 selecionadas')).toBeVisible();
  await page.getByRole('button', { name: 'Excluir' }).click();
  await expect(inks(page)).toHaveCount(1);
});

test('offline: guarda no aparelho e envia quando a conexão volta', async ({ signedIn: page, context }) => {
  const id = await openDoc(page);
  await page.getByRole('button', { name: /Caneta/ }).click();
  await context.setOffline(true);
  await drag(page, [0.2, 0.3], [0.6, 0.35]);
  await drag(page, [0.2, 0.4], [0.6, 0.45]);
  await expect(status(page)).toHaveText('Offline · 2 pendentes', { timeout: 10_000 });

  // Fecha o app ainda sem conexão e abre de novo depois que ela volta.
  await page.close();
  await context.setOffline(false);
  const again = await context.newPage();
  await again.goto(new URL(`/doc/${id}`, page.url()).href);
  await expect(inks(again)).toHaveCount(2);
  await expect(status(again)).toHaveText('Salvo');
  expect(await serverItems(again, id)).toHaveLength(2);
});

test('offline sem fechar: sincroniza sozinho ao reconectar', async ({ signedIn: page, context }) => {
  const id = await openDoc(page);
  await page.getByRole('button', { name: /Caneta/ }).click();
  await context.setOffline(true);
  await drag(page, [0.2, 0.3], [0.6, 0.35]);
  await expect(status(page)).toHaveText('Offline · 1 pendente', { timeout: 10_000 });
  await context.setOffline(false);
  await expect(status(page)).toHaveText('Salvo', { timeout: 10_000 });
  expect(await serverItems(page, id)).toHaveLength(1);
});

test('caneta com pressão; palma e dedo não riscam quando há caneta', async ({ signedIn: page }) => {
  const id = await openDoc(page);
  await page.getByRole('button', { name: /Caneta/ }).click();
  const box = await pageBox(page);
  const scroll = () => page.locator('.pdf-container').evaluate((el) => el.scrollTop);
  const send = (events: [string, string, number, number, number, number?][]) =>
    page.evaluate(
      ({ events, origin }) => {
        const container = document.querySelector('.pdf-container')!;
        for (const [type, pointerType, id, x, y, pressure] of events) {
          container.dispatchEvent(
            new PointerEvent(type, {
              pointerType,
              pointerId: id,
              clientX: origin.x + x,
              clientY: origin.y + y,
              pressure: pressure ?? 0.5,
              width: pointerType === 'touch' ? 10 : 1,
              height: pointerType === 'touch' ? 10 : 1,
              isPrimary: true,
              bubbles: true,
              cancelable: true,
              composed: true,
            }),
          );
        }
      },
      { events, origin: { x: box.x, y: box.y } },
    );

  // Caneta desenhando, com a palma apoiada ao mesmo tempo.
  await send([
    ['pointerdown', 'pen', 2, 100, 100, 0.1],
    ['pointerdown', 'touch', 3, 300, 300],
    ['pointermove', 'touch', 3, 320, 360],
    ['pointermove', 'pen', 2, 150, 110, 0.5],
    ['pointermove', 'pen', 2, 200, 120, 0.9],
    ['pointerup', 'touch', 3, 320, 360],
    ['pointerup', 'pen', 2, 200, 120, 0.9],
  ]);
  await expect(inks(page)).toHaveCount(1);
  await expect.poll(async () => (await serverItems(page, id)).length).toBe(1);
  const [stroke] = await serverItems(page, id);
  const pressures = (stroke!.data.points as number[]).filter((_, i) => i % 3 === 2);
  expect(stroke!.data.pressure).toBe(true);
  expect(Math.max(...pressures) - Math.min(...pressures)).toBeGreaterThan(0.5);

  // Depois de detectar a caneta, o dedo rola a página em vez de riscar.
  const before = await scroll();
  await send([
    ['pointerdown', 'touch', 4, 200, 400],
    ['pointermove', 'touch', 4, 200, 300],
    ['pointermove', 'touch', 4, 200, 200],
    ['pointerup', 'touch', 4, 200, 200],
  ]);
  await expect.poll(scroll).toBeGreaterThan(before + 150);
  await expect(inks(page)).toHaveCount(1);
  // Espera a inércia da rolagem terminar.
  let last = -1;
  await expect.poll(async () => last === (last = await scroll())).toBe(true);

  // Com "Dedo desenha" ligado, o dedo volta a riscar.
  await page.getByLabel('Dedo desenha').check();
  const box2 = await pageBox(page);
  await page.evaluate(() => document.querySelector('.pdf-container')!.scrollTo(0, 0));
  await expect.poll(scroll).toBe(0);
  expect(box2).toBeTruthy();
  await send([
    ['pointerdown', 'touch', 5, 100, 300],
    ['pointermove', 'touch', 5, 200, 320],
    ['pointerup', 'touch', 5, 200, 320],
  ]);
  await expect(inks(page)).toHaveCount(2);
});

test.describe('celular', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('barra de ferramentas cabe e o dedo desenha sem caneta', async ({ signedIn: page }) => {
    await openDoc(page);
    await page.getByRole('button', { name: /Caneta/ }).tap();
    const fits = await page.evaluate(() =>
      [...document.querySelectorAll('.tools-row:first-child button')].every((el) => el.getBoundingClientRect().right <= innerWidth),
    );
    expect(fits).toBe(true);
    const box = await pageBox(page);
    const client = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', x?: number) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: x === undefined ? [] : [{ x: box.x + x, y: box.y + 100, id: 0 }],
      });
    await touch('touchStart', 40);
    for (const x of [60, 90, 120, 150]) await touch('touchMove', x);
    await touch('touchEnd');
    await expect(inks(page)).toHaveCount(1);
  });
});
