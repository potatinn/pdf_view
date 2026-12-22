import { createRequire } from 'node:module';
import path from 'node:path';
import type { Page } from '@playwright/test';
import { expect, makePdf, sendPdf, test } from './fixtures.ts';

const JSZip = createRequire(path.resolve(import.meta.dirname, '../apps/web/package.json'))('jszip');
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const OFFICE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE = 'http://schemas.openxmlformats.org/package/2006';

function office(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, XML + content);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const makeDocx = () =>
  office({
    '[Content_Types].xml': `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="word/document.xml"/></Relationships>`,
    'word/_rels/document.xml.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId9" Type="${OFFICE}/hyperlink" Target="javascript:parent.invadido=1" TargetMode="External"/></Relationships>`,
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${OFFICE}"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Contrato de prestação</w:t></w:r></w:p><w:p><w:hyperlink r:id="rId9"><w:r><w:t>armadilha</w:t></w:r></w:hyperlink></w:p><w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1417" w:right="1701" w:bottom="1417" w:left="1701"/></w:sectPr></w:body></w:document>`,
  });

const makeXlsx = () => {
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml';
  return office({
    '[Content_Types].xml': `<Types xmlns="${PACKAGE}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/><Override PartName="/xl/worksheets/sheet2.xml" ContentType="${type}.worksheet+xml"/></Types>`,
    '_rels/.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="${PACKAGE}/relationships"><Relationship Id="rId1" Type="${OFFICE}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${OFFICE}/worksheet" Target="worksheets/sheet2.xml"/><Relationship Id="rId3" Type="${OFFICE}/styles" Target="styles.xml"/></Relationships>`,
    'xl/workbook.xml': `<workbook xmlns="${main}" xmlns:r="${OFFICE}"><sheets><sheet name="Gastos" sheetId="1" r:id="rId1"/><sheet name="Resumo" sheetId="2" r:id="rId2"/></sheets></workbook>`,
    'xl/styles.xml': `<styleSheet xmlns="${main}"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="${main}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Cimento</t></is></c><c r="B1"><v>1234.5</v></c><c r="C1" s="1"><v>46378</v></c></row></sheetData></worksheet>`,
    'xl/worksheets/sheet2.xml': `<worksheet xmlns="${main}"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Total geral</t></is></c></row></sheetData></worksheet>`,
  });
};

/** WAV de 0,1 s em silêncio. */
function makeWav(): Buffer {
  const wav = Buffer.alloc(844);
  wav.write('RIFF', 0);
  wav.writeUInt32LE(836, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8000, 24);
  wav.writeUInt32LE(8000, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(800, 40);
  return wav.fill(128, 44);
}

/** Anexa o arquivo, abre o visualizador e devolve o diálogo. */
async function view(page: Page, name: string, buffer: Buffer, mimeType = 'application/octet-stream', waitUpload = true) {
  await page.getByRole('button', { name: /Anexo/ }).first().click();
  const box = (await page.locator('.page[data-page-number="1"]').boundingBox())!;
  const chooser = page.waitForEvent('filechooser');
  await page.mouse.click(box.x + box.width * 0.4, box.y + box.height * 0.2);
  await (await chooser).setFiles([{ name, mimeType, buffer }]);
  if (waitUpload) await expect(page.getByRole('status').filter({ hasText: /Salv/ })).toHaveText('Salvo');
  await page.getByRole('button', { name: /Ler/ }).click();
  await page.locator('.ann-pin').click();
  await page.getByRole('button', { name: 'Visualizar' }).click();
  return page.getByRole('dialog', { name: `Visualização de ${name}` });
}

test.beforeEach(async ({ signedIn: page }) => {
  await sendPdf(page, 'Obra.pdf', await makePdf(1));
  await page.getByRole('link', { name: /Obra/ }).click();
  await expect(page.getByRole('button', { name: /Anexo/ })).toBeEnabled();
});

test('PDF: mostra as páginas', async ({ signedIn: page }, info) => {
  const viewer = await view(page, 'Planta.pdf', await makePdf(3), 'application/pdf');
  await expect(viewer.locator('canvas')).toHaveCount(3);
  // A página foi desenhada: há pontos escuros no canvas.
  await expect
    .poll(() =>
      viewer.locator('canvas').first().evaluate((c: HTMLCanvasElement) => {
        if (!c.width) return false;
        return c.getContext('2d')!.getImageData(0, 0, c.width, c.height).data.some((v, i) => i % 4 === 0 && v < 100);
      }),
    )
    .toBe(true);
  await page.screenshot({ path: info.outputPath('tela.png') });
});

test('PDF sem extensão nem tipo é reconhecido pelo conteúdo', async ({ signedIn: page }) => {
  const viewer = await view(page, 'DOC-20260101-WA0001', await makePdf(2));
  await expect(viewer.locator('canvas')).toHaveCount(2);
});

test('Word: mostra o texto e não executa código', async ({ signedIn: page }, info) => {
  const viewer = await view(page, 'Contrato.docx', await makeDocx());
  const frame = viewer.frameLocator('iframe');
  await expect(frame.getByText('Contrato de prestação')).toBeVisible();
  await page.screenshot({ path: info.outputPath('tela.png') });
  await frame.getByText('armadilha').click();
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => 'invadido' in window)).toBe(false);
  await viewer.getByRole('button', { name: 'Fechar' }).click();
  await expect(viewer).toHaveCount(0);
});

test('Excel: valores, datas e troca de planilha', async ({ signedIn: page }, info) => {
  const viewer = await view(page, 'Gastos.xlsx', await makeXlsx());
  await expect(viewer.locator('tr').first()).toHaveText(/Cimento\s*1234,5\s*22\/12\/2026/);
  await page.screenshot({ path: info.outputPath('tela.png') });
  await viewer.getByRole('button', { name: 'Resumo' }).click();
  await expect(viewer.getByRole('cell', { name: 'Total geral' })).toBeVisible();
});

test('CSV do Excel brasileiro: ponto e vírgula e acentos', async ({ signedIn: page }) => {
  const viewer = await view(page, 'lista.csv', Buffer.from('Descrição;Valor\nTijolo;1,50\n', 'latin1'), 'application/vnd.ms-excel');
  await expect(viewer.getByRole('cell', { name: 'Descrição' })).toBeVisible();
  await expect(viewer.getByRole('cell', { name: '1,50' })).toBeVisible();
});

test('SVG aparece como imagem, sem executar código', async ({ signedIn: page }) => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="30"><script>parent.invadido=1</script><rect width="40" height="30"/></svg>';
  const viewer = await view(page, 'logo.svg', Buffer.from(svg), 'image/svg+xml');
  await expect(viewer.locator('img')).toHaveJSProperty('naturalWidth', 40);
  expect(await page.evaluate(() => 'invadido' in window)).toBe(false);
});

test('imagem grande cabe na tela e abre em tamanho real', async ({ signedIn: page }) => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="4000"><rect width="3000" height="4000" fill="teal"/></svg>';
  const viewer = await view(page, 'mapa.svg', Buffer.from(svg), 'image/svg+xml');
  const image = viewer.locator('img');
  await expect(image).toHaveJSProperty('naturalWidth', 3000);
  const box = (await image.boundingBox())!;
  expect(box.y + box.height).toBeLessThanOrEqual(800);
  expect(box.x + box.width).toBeLessThanOrEqual(1280);
  await image.click();
  expect((await image.boundingBox())!.width).toBe(3000);
  // Dá para rolar até os dois lados da imagem.
  expect(await page.locator('.viewer-body').evaluate((el) => [el.scrollWidth, el.scrollHeight])).toEqual([3000, 4000]);
});

test.describe('celular', () => {
  test.use({ viewport: { width: 390, height: 780 } });
  test('o documento do Word cabe na largura', async ({ signedIn: page }, info) => {
    const viewer = await view(page, 'Contrato.docx', await makeDocx());
    const section = viewer.frameLocator('iframe').locator('section').first();
    await expect(section).toBeVisible();
    await page.screenshot({ path: info.outputPath('tela.png') });
    const box = (await section.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(390);
  });
});

test('áudio toca do servidor e, offline, do próprio aparelho', async ({ signedIn: page, context }) => {
  let viewer = await view(page, 'nota.wav', makeWav(), 'audio/wav');
  await expect(viewer.locator('audio')).toHaveJSProperty('readyState', 4);
  await page.keyboard.press('Escape');
  await page.locator('.ann-pin').click();
  await page.getByRole('button', { name: 'Excluir' }).click();
  await context.setOffline(true);
  viewer = await view(page, 'offline.wav', makeWav(), 'audio/wav', false);
  await expect(viewer.locator('audio')).toHaveAttribute('src', /^blob:/);
  await expect(viewer.locator('audio')).toHaveJSProperty('readyState', 4);
});

test('arquivo danificado: avisa e permite baixar', async ({ signedIn: page }) => {
  const viewer = await view(page, 'quebrado.docx', Buffer.from('isto não é um docx'));
  await expect(viewer.getByRole('alert')).toContainText('Não foi possível ler');
  await expect(viewer.getByRole('link', { name: 'Baixar' })).toBeVisible();
});
