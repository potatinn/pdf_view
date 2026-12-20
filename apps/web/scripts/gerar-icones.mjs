// Gera os ícones PNG do app a partir de public/icon.svg.
// Uso (na raiz do projeto): node apps/web/scripts/gerar-icones.mjs
// Precisa de um navegador do Playwright (PW_CHANNEL=msedge para usar o Edge instalado).
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const pub = path.resolve(import.meta.dirname, '../public');
const svg = fs.readFileSync(path.join(pub, 'icon.svg'), 'utf8');
const inner = svg.replace(/^[\s\S]*?<rect[^>]*\/>/, '').replace(/<\/svg>\s*$/, '');
// Versão "maskable": fundo até a borda e desenho dentro da área segura (80% central).
const maskable = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" fill="#23408e"/><g transform="translate(6.4 6.4) scale(0.8)">${inner}</g></svg>`;

const targets = [
  { file: 'icon-192.png', size: 192, source: svg },
  { file: 'icon-512.png', size: 512, source: svg },
  { file: 'icon-maskable-512.png', size: 512, source: maskable },
  { file: 'apple-touch-icon.png', size: 180, source: maskable },
];

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || undefined });
const page = await browser.newPage();
for (const { file, size, source } of targets) {
  await page.setViewportSize({ width: size, height: size });
  await page.setContent(
    `<style>html,body{margin:0;background:transparent}svg{display:block;width:${size}px;height:${size}px}</style>${source}`,
  );
  await page.screenshot({ path: path.join(pub, file), omitBackground: true });
  console.log(file);
}
await browser.close();
