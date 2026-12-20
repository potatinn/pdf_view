import fs from 'node:fs';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PDFDocument, StandardFonts } from '@cantoo/pdf-lib';
import { test as base, type Page } from '@playwright/test';
import { buildApp } from '../apps/server/src/app.ts';

export const USER = { username: 'teste', password: 'senha-de-teste' };

interface Server {
  url: string;
  setupCode: string;
  /** Desliga o servidor no meio do teste (simula ficar sem conexão). */
  stop: () => Promise<void>;
}

/** Cada teste ganha um servidor próprio, com dados em uma pasta temporária. */
export const test = base.extend<{ server: Server; signedIn: Page }>({
  server: async ({}, use) => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'leitor-e2e-'));
    const { app, auth } = await buildApp({
      host: '127.0.0.1',
      port: 0,
      dataDir,
      webDir: path.resolve(import.meta.dirname, '../apps/web/dist'),
      maxUploadBytes: 50 * 1024 * 1024,
      sessionDays: 90,
      trashDays: 30,
      trustProxy: ['127.0.0.1'],
    });
    await app.listen({ host: '127.0.0.1', port: 0 });
    const { port } = app.server.address() as AddressInfo;
    let stopped: Promise<void> | null = null;
    const stop = () => {
      app.server.closeAllConnections();
      return (stopped ??= app.close().then(() => {}));
    };
    await use({ url: `http://127.0.0.1:${port}`, setupCode: auth.setupCode!, stop });
    await stop();
    fs.rmSync(dataDir, { recursive: true, force: true });
  },
  signedIn: async ({ page, server }, use) => {
    const response = await page.request.post(`${server.url}/api/auth/setup`, {
      data: { code: server.setupCode, ...USER },
    });
    if (!response.ok()) throw new Error(await response.text());
    await page.goto(server.url);
    await use(page);
  },
});

export { expect } from '@playwright/test';

/** PDF em que cada página tem "Página N" e, nas pares, a palavra "girassol". */
export async function makePdf(pages: number, options: { mixed?: boolean; title?: string } = {}): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) {
    const page = pdf.addPage(options.mixed && i % 3 === 0 ? [842, 595] : [595, 842]);
    page.drawText(`${options.title ?? 'Teste'}: Página ${i}`, { x: 50, y: page.getHeight() - 80, size: 28, font });
    if (i % 2 === 0) page.drawText('girassol', { x: 50, y: 300, size: 18, font });
  }
  return Buffer.from(await pdf.save());
}

export async function sendPdf(page: Page, name: string, buffer: Buffer): Promise<void> {
  await page.locator('input[type=file]').setInputFiles({ name, mimeType: 'application/pdf', buffer });
}
