import { expect, makePdf, sendPdf, test, USER } from './fixtures.ts';

test('cria o usuário pela tela, sai e entra de novo', async ({ page, server }) => {
  await page.goto(server.url);
  await page.getByLabel('Código de criação').fill(server.setupCode);
  await page.getByLabel('Usuário').fill(USER.username);
  await page.getByLabel('Senha (mínimo').fill(USER.password);
  await page.getByLabel('Repita a senha').fill('outra-coisa');
  await page.getByRole('button', { name: 'Criar usuário' }).click();
  await expect(page.getByRole('alert')).toHaveText('As senhas não são iguais.');
  await page.getByLabel('Repita a senha').fill(USER.password);
  await page.getByRole('button', { name: 'Criar usuário' }).click();
  await expect(page.getByRole('heading', { name: 'Biblioteca' })).toBeVisible();

  await page.getByRole('button', { name: /^Conta/ }).click();
  await page.getByRole('menuitem', { name: 'Sair' }).click();
  await page.getByLabel('Usuário').fill(USER.username);
  await page.getByLabel('Senha').fill(USER.password);
  await page.getByRole('button', { name: 'Entrar' }).click();
  await expect(page.getByRole('heading', { name: 'Biblioteca' })).toBeVisible();
});

test('organiza a biblioteca: pastas, busca, renomear, mover e lixeira', async ({ signedIn: page }) => {
  await sendPdf(page, 'Física.pdf', await makePdf(1, { title: 'A' }));
  await sendPdf(page, 'Contrato.pdf', await makePdf(1, { title: 'B' }));
  await expect(page.locator('.items li')).toHaveCount(2);

  await page.getByRole('button', { name: 'Nova pasta' }).click();
  await page.getByRole('dialog').getByLabel('Nome').fill('Estudos');
  await page.getByRole('button', { name: 'Criar pasta' }).click();

  await page.getByRole('button', { name: 'Opções de Física' }).click();
  await page.getByRole('menuitem', { name: 'Mover', exact: true }).click();
  await page.getByLabel('Pasta de destino').selectOption({ label: 'Estudos' });
  await page.getByRole('button', { name: 'Mover' }).click();
  await expect(page.getByRole('link', { name: /Física/ })).toHaveCount(0);

  await page.getByLabel('Buscar pelo nome').fill('fisica');
  await expect(page.getByRole('link', { name: /Física.*Estudos/ })).toBeVisible();
  await page.getByLabel('Buscar pelo nome').fill('');

  await page.getByRole('link', { name: 'Estudos' }).click();
  await expect(page).toHaveURL(/\/pasta\//);
  await page.getByRole('button', { name: 'Opções de Física' }).click();
  await page.getByRole('menuitem', { name: 'Renomear' }).click();
  await page.getByRole('dialog').getByLabel('Nome').fill('Física II');
  await page.getByRole('button', { name: 'Renomear' }).click();
  await page.getByRole('button', { name: 'Opções de Física II' }).click();
  await page.getByRole('menuitem', { name: 'Mover para a lixeira' }).click();
  await expect(page.getByText('Nenhum PDF aqui ainda')).toBeVisible();
  await page.getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.getByRole('link', { name: /Física II/ })).toBeVisible();

  await page.getByRole('link', { name: 'Biblioteca' }).click();
  await page.getByRole('button', { name: 'Opções de Contrato' }).click();
  await page.getByRole('menuitem', { name: 'Mover para a lixeira' }).click();
  await page.getByRole('button', { name: 'Lixeira', exact: true }).click();
  await expect(page.getByText('Contrato', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Esvaziar lixeira' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Esvaziar lixeira' }).click();
  await expect(page.getByText('A lixeira está vazia.')).toBeVisible();
});

test('aceita arquivo arrastado e avisa quando o PDF já existe', async ({ signedIn: page }) => {
  await expect(page.getByRole('heading', { name: 'Biblioteca' })).toBeVisible();
  const data = (await makePdf(1)).toString('base64');
  const drop = () =>
    page.evaluate((base64) => {
      const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
      const transfer = new DataTransfer();
      transfer.items.add(new File([bytes], 'Arrastado.pdf', { type: 'application/pdf' }));
      for (const type of ['dragenter', 'dragover', 'drop']) {
        document.body.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
      }
    }, data);
  await drop();
  await expect(page.getByRole('link', { name: /Arrastado/ })).toBeVisible();
  await drop();
  await expect(page.getByText('Este PDF já está na biblioteca')).toBeVisible();
  await expect(page.locator('.items li')).toHaveCount(1);
});

test('lê, busca, dá zoom, usa miniaturas e volta à última posição', async ({ signedIn: page }) => {
  const errors: string[] = [];
  page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
  page.on('pageerror', (e) => errors.push(String(e)));

  await sendPdf(page, 'Livro.pdf', await makePdf(40, { mixed: true }));
  await page.getByRole('link', { name: /Livro/ }).click();
  await expect(page.locator('.page[data-page-number="1"] .textLayer')).toContainText('Página 1');
  // Só desenha as páginas próximas.
  expect(await page.locator('.page canvas').count()).toBeLessThan(12);

  const zoom = page.getByTitle('Ajustar à largura');
  const before = parseInt(await zoom.innerText());
  await page.getByRole('button', { name: 'Aumentar zoom' }).click();
  await expect.poll(async () => parseInt(await zoom.innerText())).toBeGreaterThan(before);
  const stepped = parseInt(await zoom.innerText());
  await page.locator('.pdf-container').hover();
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, 200);
  await page.keyboard.up('Control');
  await expect.poll(async () => parseInt(await zoom.innerText())).toBeLessThan(stepped);

  await page.keyboard.press('Control+f');
  await page.getByPlaceholder('Buscar no PDF').fill('GIRASSOL');
  await expect(page.getByText('1 de 20')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page.getByText('2 de 20')).toBeVisible();
  await page.getByPlaceholder('Buscar no PDF').fill('pagina 33');
  await expect(page.getByText('1 de 1', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Miniaturas' }).click();
  await page.getByRole('button', { name: 'Página 25', exact: true }).click();
  await expect(page.getByLabel('Ir para a página')).toHaveValue('25');
  const saved = page.waitForResponse((r) => r.url().endsWith('/state') && r.ok());
  await page.mouse.move(800, 400);
  await page.mouse.wheel(0, 150);
  await saved;
  const top = () =>
    page.evaluate(() => {
      const el = document.querySelector('.page[data-page-number="25"]')!;
      return el.getBoundingClientRect().top / el.getBoundingClientRect().height;
    });
  const expected = await top();

  await page.reload();
  await expect(page.locator('.page[data-page-number="25"] .textLayer')).toContainText('Página 25');
  await expect.poll(async () => Math.abs((await top()) - expected)).toBeLessThan(0.02);

  await page.getByRole('button', { name: 'Voltar à biblioteca' }).click();
  await expect(page.getByText(/Página 25 de 40/)).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe('celular', () => {
  test.use({ viewport: { width: 390, height: 780 }, hasTouch: true, isMobile: true });

  test('cabe na tela e amplia com a pinça', async ({ signedIn: page }) => {
    const fits = () =>
      page.evaluate(() => [...document.querySelectorAll('button, a, input')].every((el) => el.getBoundingClientRect().right <= innerWidth));
    await sendPdf(page, `${'Nome bem comprido '.repeat(6)}.pdf`, await makePdf(5));
    await expect(page.locator('.items li')).toHaveCount(1);
    expect(await fits()).toBe(true);
    await page.getByRole('link', { name: /Nome bem/ }).tap();
    await expect(page.locator('.page[data-page-number="1"] .textLayer')).toContainText('Página 1');
    expect(await fits()).toBe(true);

    const zoom = page.getByTitle('Ajustar à largura');
    const before = parseInt(await zoom.innerText());
    const client = await page.context().newCDPSession(page);
    const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', gap?: number) =>
      client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: gap
          ? [
              { x: 195 - gap, y: 400, id: 0 },
              { x: 195 + gap, y: 400, id: 1 },
            ]
          : [],
      });
    await touch('touchStart', 40);
    for (const gap of [50, 60, 70, 80]) await touch('touchMove', gap);
    await touch('touchEnd');
    await expect.poll(async () => parseInt(await zoom.innerText()) / before).toBeCloseTo(2, 1);

    await page.getByRole('button', { name: 'Miniaturas' }).tap();
    await page.getByRole('button', { name: 'Página 4', exact: true }).tap();
    await expect(page.locator('.thumbs')).toHaveCount(0);
    await expect(page.getByLabel('Ir para a página')).toHaveValue('4');
  });
});
