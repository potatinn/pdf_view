import { expect, makePdf, sendPdf, test } from './fixtures.ts';

test('abre a biblioteca e um PDF já aberto sem conexão com o servidor', async ({ signedIn: page, server }) => {
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true);
  await sendPdf(page, 'Viagem.pdf', await makePdf(2, { title: 'Offline' }));
  // Recarregar antes do fim do envio cancelaria o envio.
  await expect(page.getByRole('link', { name: /Viagem/ })).toBeVisible();
  // Recarrega para que todos os pedidos passem pelo service worker.
  await page.reload();
  await page.getByRole('link', { name: /Viagem/ }).click();
  await expect(page.getByText('Offline: Página 1')).toBeVisible();
  await expect
    .poll(() => page.evaluate(async () => (await (await caches.open('leitor-pdfs')).keys()).length), { timeout: 15_000 })
    .toBe(1);
  await page.goBack();
  await expect(page.getByRole('link', { name: /Viagem/ })).toBeVisible();

  await server.stop();
  await page.reload();
  await page.getByRole('link', { name: /Viagem/ }).click();
  await expect(page.getByText('Offline: Página 1')).toBeVisible();
  await expect(page.getByText('Offline: Página 2')).toBeAttached();
});
