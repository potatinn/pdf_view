import { expect, test } from './fixtures.ts';

test('pareia o app Android pelo site e revoga', async ({ signedIn: page, server }) => {
  await page.getByRole('button', { name: /Conta de/ }).click();
  await page.getByRole('menuitem', { name: 'App Android' }).click();
  const dialog = page.getByRole('dialog', { name: 'App Android' });
  await expect(dialog.getByText('Nenhum aparelho pareado.')).toBeVisible();

  await dialog.getByRole('button', { name: 'Parear novo aparelho' }).click();
  await page.getByLabel('Nome do aparelho').fill('Celular da sala');
  await page.getByRole('button', { name: 'Gerar código' }).click();

  const token = await dialog.getByLabel('Código do aparelho').inputValue();
  expect(token).toMatch(/^lpd_/);
  await expect(dialog.getByLabel('Endereço do servidor')).toHaveValue(server.url);
  const href = await dialog.getByRole('link', { name: 'Parear este celular' }).getAttribute('href');
  expect(href).toBe(`leitorpdf://parear?servidor=${encodeURIComponent(server.url)}&token=${token}`);
  await expect(dialog.getByText('Celular da sala', { exact: true })).toBeVisible();

  const ping = () => page.request.get(`${server.url}/api/device/ping`, { headers: { authorization: `Bearer ${token}` } });
  expect((await ping()).status()).toBe(200);

  await dialog.getByRole('button', { name: 'Revogar Celular da sala' }).click();
  await page.getByRole('button', { name: 'Revogar', exact: true }).click();
  await expect(dialog.getByText('Nenhum aparelho pareado.')).toBeVisible();
  expect((await ping()).status()).toBe(401);
});
