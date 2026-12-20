import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import { allFontFiles } from './src/export/fonts.ts';

/** Copia do pacote do PDF.js o que ele carrega sob demanda (fontes, mapas de caracteres, wasm). */
function pdfjsAssets(): Plugin {
  return {
    name: 'pdfjs-assets',
    // Os testes de unidade não usam estes arquivos.
    apply: () => !process.env.VITEST,
    buildStart() {
      const source = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
      const target = path.join(import.meta.dirname, 'public/pdfjs');
      fs.rmSync(target, { recursive: true, force: true });
      for (const dir of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
        fs.cpSync(path.join(source, dir), path.join(target, dir), { recursive: true });
      }
      fs.cpSync(path.join(source, 'web/images'), path.join(target, 'images'), { recursive: true });
      fs.copyFileSync(path.join(source, 'LICENSE'), path.join(target, 'LICENSE'));
    },
  };
}

/** Copia as fontes Noto usadas para embutir o texto das anotações no PDF exportado. */
function exportFonts(): Plugin {
  return {
    name: 'export-fonts',
    apply: () => !process.env.VITEST,
    buildStart() {
      const require = createRequire(import.meta.url);
      const target = path.join(import.meta.dirname, 'public/fonts');
      fs.rmSync(target, { recursive: true, force: true });
      fs.mkdirSync(target, { recursive: true });
      for (const { pkg, file } of allFontFiles()) {
        const dir = path.dirname(require.resolve(pkg));
        fs.copyFileSync(path.join(dir, 'files', file), path.join(target, file));
        fs.copyFileSync(path.join(dir, 'LICENSE'), path.join(target, `${pkg.split('/')[1]}-LICENSE.txt`));
      }
    },
  };
}

export default defineConfig({
  plugins: [
    pdfjsAssets(),
    exportFonts(),
    react(),
    VitePWA({
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectRegister: false,
      manifest: {
        id: '/',
        name: 'Leitor PDF',
        short_name: 'Leitor PDF',
        description: 'Leia e anote PDFs guardados no seu próprio servidor.',
        lang: 'pt-BR',
        start_url: '/',
        scope: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#23408e',
        icons: [
          { src: '/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: '/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: '/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
          { src: '/icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
        // Abrir .pdf pelo sistema (Windows, Linux, ChromeOS) com o app instalado.
        file_handlers: [{ action: '/abrir', accept: { 'application/pdf': ['.pdf'] } }],
        // "Compartilhar" no Android.
        share_target: {
          action: '/receber',
          method: 'POST',
          enctype: 'multipart/form-data',
          params: { files: [{ name: 'arquivos', accept: ['application/pdf', '.pdf'] }] },
        },
        launch_handler: { client_mode: ['navigate-existing', 'auto'] },
      },
      injectManifest: {
        globPatterns: ['**/*.{js,mjs,css,html,svg,png,woff2,webmanifest}'],
        // Carregados sob demanda e guardados quando usados.
        globIgnores: ['pdfjs/**', 'fonts/**'],
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
  build: { target: 'es2022', chunkSizeWarningLimit: 1500 },
  server: { proxy: { '/api': 'http://127.0.0.1:8080' } },
});
