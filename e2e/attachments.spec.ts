import type { Page } from '@playwright/test';
import { expect, makePdf, sendPdf, test } from './fixtures.ts';

// Imagem PNG de 1×1 pixel.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function openDoc(page: Page): Promise<string> {
  await sendPdf(page, 'Contrato.pdf', await makePdf(2));
  await page.getByRole('link', { name: /Contrato/ }).click();
  await expect(page.getByRole('button', { name: /Anexo/ })).toBeEnabled();
  return page.url().split('/').pop()!;
}

async function attachAt(page: Page, fx: number, fy: number, files: { name: string; mimeType: string; buffer: Buffer }[]) {
  await page.getByRole('button', { name: /Anexo/ }).click();
  const box = (await page.locator('.page[data-page-number="1"]').boundingBox())!;
  const chooser = page.waitForEvent('filechooser');
  await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await (await chooser).setFiles(files);
}

const pins = (page: Page) => page.locator('.ann-pin');
const status = (page: Page) => page.getByRole('status').filter({ hasText: /Salv|Offline|Erro/ });

async function serverPins(page: Page, id: string) {
  const res = await page.request.get(new URL(`/api/documents/${id}/annotations`, page.url()).href);
  return ((await res.json()).items as { type: string; data: { attachmentId: string; x: number; y: number } }[]).filter(
    (i) => i.type === 'attachment',
  );
}

test('anexa uma imagem num ponto, abre, baixa, exclui e desfaz', async ({ signedIn: page }) => {
  const id = await openDoc(page);
  await attachAt(page, 0.3, 0.25, [{ name: 'Foto da obra.png', mimeType: 'image/png', buffer: PNG }]);
  await expect(pins(page)).toHaveCount(1);
  await expect(status(page)).toHaveText('Salvo');

  // O clipe fica onde a página foi tocada.
  const box = (await page.locator('.page[data-page-number="1"]').boundingBox())!;
  const pin = (await pins(page).boundingBox())!;
  expect((pin.x + pin.width / 2 - box.x) / box.width).toBeCloseTo(0.3, 2);
  expect((pin.y + pin.height / 2 - box.y) / box.height).toBeCloseTo(0.25, 2);

  const [{ data }] = await serverPins(page, id);
  const file = await page.request.get(new URL(`/api/attachments/${data!.attachmentId}`, page.url()).href);
  expect(Buffer.from(await file.body())).toEqual(PNG);

  // Abre o painel com qualquer ferramenta que não seja "Selecionar".
  await page.getByRole('button', { name: /Ler/ }).click();
  await pins(page).click();
  const panel = page.getByRole('dialog', { name: /Foto da obra/ });
  await expect(panel).toContainText('Foto da obra.png');
  await expect(panel.locator('img')).toHaveJSProperty('naturalWidth', 1);

  const download = page.waitForEvent('download');
  await panel.getByRole('link', { name: 'Baixar' }).click();
  expect((await download).suggestedFilename()).toBe('Foto da obra.png');

  await panel.getByRole('button', { name: 'Visualizar' }).click();
  const viewer = page.getByRole('dialog', { name: 'Visualização de Foto da obra.png' });
  await expect(viewer.locator('img')).toHaveJSProperty('naturalWidth', 1);
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);

  await pins(page).click();
  await panel.getByRole('button', { name: 'Excluir' }).click();
  await expect(pins(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Desfazer' }).first().click();
  await expect(pins(page)).toHaveCount(1);
  await expect(status(page)).toHaveText('Salvo');
  expect(await serverPins(page, id)).toHaveLength(1);
});

test('vários arquivos de qualquer tipo; arquivos perigosos só baixam', async ({ signedIn: page }) => {
  const id = await openDoc(page);
  await attachAt(page, 0.5, 0.2, [
    { name: 'notas.zip', mimeType: 'application/zip', buffer: Buffer.from('zip') },
    { name: 'gravação.mp3', mimeType: 'audio/mpeg', buffer: Buffer.from('mp3') },
    { name: 'pagina.html', mimeType: 'text/html', buffer: Buffer.from('<script>alert(1)</script>') },
  ]);
  await expect(pins(page)).toHaveCount(3);
  await expect(status(page)).toHaveText('Salvo');
  await page.getByRole('button', { name: /Ler/ }).click();
  await page.getByRole('button', { name: 'Anexo: gravação.mp3' }).click();
  await expect(page.getByRole('dialog').locator('audio')).toBeAttached();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Anexo: pagina.html' }).click();
  // O HTML aparece como texto, sem executar.
  await page.getByRole('button', { name: 'Visualizar' }).click();
  await expect(page.locator('.viewer pre')).toHaveText('<script>alert(1)</script>');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Anexo: notas.zip' }).click();
  await expect(page.getByRole('dialog')).toContainText('não tem visualização');
  await expect(page.getByRole('button', { name: 'Visualizar' })).toHaveCount(0);

  const { data } = (await serverPins(page, id))[2]!;
  const res = await page.request.get(new URL(`/api/attachments/${data.attachmentId}`, page.url()).href);
  expect(res.headers()['content-disposition']).toMatch(/^attachment/);
  expect(res.headers()['content-type']).toBe('application/octet-stream');
});

test('arrastar um arquivo para a página cria o clipe no ponto solto', async ({ signedIn: page }) => {
  await openDoc(page);
  const box = (await page.locator('.page[data-page-number="1"]').boundingBox())!;
  const point = { x: box.x + box.width * 0.6, y: box.y + box.height * 0.3 };
  await page.evaluate(({ x, y }) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File(['dados'], 'tabela.csv', { type: 'text/csv' }));
    const target = document.elementFromPoint(x, y)!;
    for (const type of ['dragover', 'drop']) {
      target.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, clientX: x, clientY: y, bubbles: true, cancelable: true }));
    }
  }, point);
  await expect(page.getByRole('button', { name: 'Anexo: tabela.csv' })).toBeVisible();
  const pin = (await pins(page).boundingBox())!;
  expect(pin.x + pin.width / 2).toBeCloseTo(point.x, -1);
});

test('move o clipe com "Selecionar"', async ({ signedIn: page }) => {
  const id = await openDoc(page);
  await attachAt(page, 0.2, 0.2, [{ name: 'a.txt', mimeType: 'text/plain', buffer: Buffer.from('a') }]);
  await expect(status(page)).toHaveText('Salvo');
  const before = (await serverPins(page, id))[0]!.data;
  await page.getByRole('button', { name: /Selecionar/ }).click();
  const pin = (await pins(page).boundingBox())!;
  await page.mouse.move(pin.x + pin.width / 2, pin.y + pin.height / 2);
  await page.mouse.down();
  await page.mouse.move(pin.x + 150, pin.y + 100, { steps: 8 });
  await page.mouse.up();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(status(page)).toHaveText('Salvo');
  await expect.poll(async () => (await serverPins(page, id))[0]!.data.x).toBeGreaterThan(before.x + 50);
  await page.getByRole('button', { name: 'Abrir anexo' }).click();
  await expect(page.getByRole('dialog', { name: /a\.txt/ })).toBeVisible();
});

test('offline: o arquivo espera no aparelho e sobe quando a conexão volta', async ({ signedIn: page, context }) => {
  const id = await openDoc(page);
  await context.setOffline(true);
  await attachAt(page, 0.4, 0.3, [{ name: 'Foto.png', mimeType: 'image/png', buffer: PNG }]);
  await expect(pins(page)).toHaveClass(/pending/);
  await expect(status(page)).toContainText('Offline');
  // Mesmo sem rede, dá para ver o arquivo guardado no aparelho.
  await page.getByRole('button', { name: /Ler/ }).click();
  await pins(page).click();
  const panel = page.getByRole('dialog');
  await expect(panel).toContainText('ainda não enviado');
  await expect(panel.locator('img')).toHaveJSProperty('naturalWidth', 1);
  await page.keyboard.press('Escape');

  await context.setOffline(false);
  await expect(pins(page)).not.toHaveClass(/pending/, { timeout: 20_000 });
  await expect(status(page)).toHaveText('Salvo');
  const [{ data }] = await serverPins(page, id);
  const file = await page.request.get(new URL(`/api/attachments/${data!.attachmentId}`, page.url()).href);
  expect(file.ok()).toBe(true);
});
