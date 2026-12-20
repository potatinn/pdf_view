import type { Page } from '@playwright/test';
import { expect, makePdf, test } from './fixtures.ts';

async function waitForServiceWorker(page: Page) {
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true);
}

/** Faz o mesmo POST que o Android faz ao compartilhar um PDF com o app instalado. */
async function share(page: Page, name: string, pdf: Buffer) {
  await page.evaluate(
    ({ name, bytes }) => {
      const form = document.createElement('form');
      form.method = 'POST';
      form.action = '/receber';
      form.enctype = 'multipart/form-data';
      const input = document.createElement('input');
      input.type = 'file';
      input.name = 'arquivos';
      const transfer = new DataTransfer();
      transfer.items.add(new File([new Uint8Array(bytes)], name, { type: 'application/pdf' }));
      input.files = transfer.files;
      form.append(input);
      document.body.append(form);
      form.submit();
    },
    { name, bytes: [...pdf] },
  );
}

const docId = (page: Page) => new URL(page.url()).pathname.split('/').pop()!;

test('PDF compartilhado vai para "Recebidos" e abre; o mesmo PDF não duplica', async ({ signedIn: page }) => {
  await waitForServiceWorker(page);
  const pdf = await makePdf(1, { title: 'Compartilhado' });
  await share(page, 'Boleto.pdf', pdf);
  await page.waitForURL(/\/doc\//);
  await expect(page.getByText('Compartilhado: Página 1')).toBeVisible();
  const first = docId(page);

  const library = await (await page.request.get(new URL('/api/library', page.url()).href)).json();
  expect(library.folders).toMatchObject([{ name: 'Recebidos', parentId: null }]);
  expect(library.documents).toMatchObject([{ id: first, name: 'Boleto', folderId: library.folders[0].id }]);

  // De novo, mesmo estando na lixeira: abre o mesmo documento.
  await page.request.patch(new URL(`/api/documents/${first}`, page.url()).href, { data: { trashed: true } });
  await page.goto(new URL('/', page.url()).href);
  await share(page, 'Boleto (1).pdf', pdf);
  await page.waitForURL(/\/doc\//);
  expect(docId(page)).toBe(first);
  const after = await (await page.request.get(new URL('/api/library', page.url()).href)).json();
  expect(after.documents).toMatchObject([{ id: first, deletedAt: null }]);
});

test('"Abrir com" envia o PDF guardado na fila e abre o documento', async ({ signedIn: page }) => {
  await waitForServiceWorker(page);
  const pdf = await makePdf(1, { title: 'Aberto' });
  // O launchQueue só existe no app instalado; aqui o arquivo é posto direto na fila.
  await page.evaluate(async (bytes) => {
    const cache = await caches.open('leitor-recebidos');
    await cache.put(
      '/__recebidos/1',
      new Response(new Uint8Array(bytes), { headers: { 'Content-Type': 'application/pdf', 'X-Nome': encodeURIComponent('Contrato assinado.pdf') } }),
    );
  }, [...pdf]);
  await page.goto(new URL('/abrir', page.url()).href);
  await page.waitForURL(/\/doc\//);
  await expect(page.getByText('Aberto: Página 1')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Contrato assinado' })).toBeVisible();
  expect(await page.evaluate(async () => (await (await caches.open('leitor-recebidos')).keys()).length)).toBe(0);
});
