import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { PDFDict, PDFDocument, PDFName } from '@cantoo/pdf-lib';
import type { Page } from '@playwright/test';
import { expect, makePdf, sendPdf, test } from './fixtures.ts';

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

async function annotate(page: Page) {
  await page.getByRole('link', { name: /Exportar/ }).click();
  await expect(page.getByRole('button', { name: /Caneta/ })).toBeEnabled();
  // A página é mais alta que a janela: tudo acontece na parte de cima, medindo de novo a cada passo.
  const pageEl = page.locator('.page[data-page-number="1"]');
  let box = (await pageEl.boundingBox())!;
  const at = (fx: number, fy: number) => [box.x + box.width * fx, box.y + box.height * fy] as const;

  await page.getByRole('button', { name: /Caneta/ }).click();
  await page.mouse.move(...at(0.2, 0.12));
  await page.mouse.down();
  await page.mouse.move(...at(0.6, 0.15), { steps: 10 });
  await page.mouse.up();

  await page.getByRole('button', { name: /Texto/ }).click();
  box = (await pageEl.boundingBox())!;
  await page.mouse.click(...at(0.2, 0.2));
  await page.keyboard.type('Nota exportada ção');
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /Anexo/ }).click();
  box = (await pageEl.boundingBox())!;
  const chooser = page.waitForEvent('filechooser');
  await page.mouse.click(...at(0.7, 0.25));
  await (await chooser).setFiles([{ name: 'notas.txt', mimeType: 'text/plain', buffer: Buffer.from('anexo de teste') }]);
  await expect(page.getByRole('status').filter({ hasText: /Salv/ })).toHaveText('Salvo');
}

async function exportAs(page: Page, mode: 'annotations' | 'flatten') {
  await page.getByRole('button', { name: 'Mais opções' }).click();
  await page.getByRole('menuitem', { name: 'Exportar PDF' }).click();
  const dialog = page.getByRole('dialog', { name: 'Exportar PDF' });
  await dialog.getByLabel('Formato').selectOption(mode);
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Exportar' }).click();
  const file = await download;
  return { name: file.suggestedFilename(), bytes: new Uint8Array(fs.readFileSync((await file.path())!)) };
}

test('exporta com anotações padrão e achatado, sem mudar o original', async ({ signedIn: page }) => {
  const original = await makePdf(2);
  await sendPdf(page, 'Exportar.pdf', original);
  await annotate(page);
  const id = page.url().split('/').pop()!;

  const editable = await exportAs(page, 'annotations');
  expect(editable.name).toBe('Exportar (anotado).pdf');
  const doc = await PDFDocument.load(editable.bytes);
  const subtypes = doc
    .getPage(0)
    .node.Annots()!
    .asArray()
    .map((ref) => (doc.context.lookup(ref, PDFDict).get(PDFName.of('Subtype')) as PDFName).decodeText())
    .sort();
  expect(subtypes).toEqual(['FileAttachment', 'FreeText', 'Ink']);
  await expect(page.getByText('PDF exportado.')).toBeVisible();

  const flat = await exportAs(page, 'flatten');
  expect(flat.name).toBe('Exportar (achatado).pdf');
  const flatDoc = await PDFDocument.load(flat.bytes);
  expect(flatDoc.getPage(0).node.Annots()?.size() ?? 0).toBe(0);

  // O arquivo guardado no servidor continua idêntico ao enviado.
  const stored = await page.request.get(new URL(`/api/documents/${id}/file`, page.url()).href);
  expect(sha(await stored.body())).toBe(sha(original));
});
