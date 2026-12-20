/// <reference lib="webworker" />
import { clientsClaim } from 'workbox-core';
import { CacheExpiration, ExpirationPlugin } from 'workbox-expiration';
import { cleanupOutdatedCaches, createHandlerBoundToURL, precacheAndRoute } from 'workbox-precaching';
import { createPartialResponse } from 'workbox-range-requests';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { CacheFirst, NetworkFirst } from 'workbox-strategies';
import { CACHE_ASSETS, CACHE_DATA, CACHE_PDFS } from './cacheNames.ts';
import { stashFiles } from './inbox.ts';

/**
 * Service worker: deixa o app abrir sem conexão.
 * - Arquivos do site: guardados na instalação (precache).
 * - Lista da biblioteca e dados dos documentos: rede primeiro, cópia guardada se offline.
 * - PDFs já abertos: guardados inteiros; servem também os pedidos parciais do PDF.js.
 */

declare const self: ServiceWorkerGlobalScope & { __WB_MANIFEST: Array<string | { url: string; revision: string | null }> };

const MAX_PDFS = 60;

precacheAndRoute(self.__WB_MANIFEST);
// Na primeira instalação, passa a cuidar da tela já aberta.
clientsClaim();
cleanupOutdatedCaches();

self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') void self.skipWaiting();
});

const sameOrigin = (url: URL) => url.origin === self.location.origin;

// Telas do app (qualquer endereço fora de /api) abrem o index.html guardado.
registerRoute(new NavigationRoute(createHandlerBoundToURL('/index.html'), { denylist: [/^\/api\//] }));

// Recursos do PDF.js e fontes da exportação, carregados sob demanda.
registerRoute(
  ({ url }) => sameOrigin(url) && (url.pathname.startsWith('/pdfjs/') || url.pathname.startsWith('/fonts/')),
  new CacheFirst({ cacheName: CACHE_ASSETS, plugins: [new ExpirationPlugin({ maxEntries: 400 })] }),
);

// Dados que mudam: rede primeiro; sem rede, a última cópia.
registerRoute(
  ({ url, request }) =>
    sameOrigin(url) &&
    request.method === 'GET' &&
    (url.pathname === '/api/auth/state' || url.pathname === '/api/library' || /^\/api\/documents\/[\w-]+$/.test(url.pathname)),
  new NetworkFirst({ cacheName: CACHE_DATA, networkTimeoutSeconds: 8 }),
);

// PDFs: o conteúdo de um documento nunca muda, então a cópia guardada vale sempre.
const pdfExpiration = new CacheExpiration(CACHE_PDFS, { maxEntries: MAX_PDFS });

registerRoute(
  ({ url, request }) =>
    sameOrigin(url) &&
    request.method === 'GET' &&
    /^\/api\/documents\/[\w-]+\/file$/.test(url.pathname) &&
    !url.searchParams.has('download'),
  async ({ request, url, event }) => {
    const key = url.origin + url.pathname;
    const cache = await caches.open(CACHE_PDFS);
    const cached = await cache.match(key);
    const range = request.headers.has('range');
    if (cached) {
      event.waitUntil(pdfExpiration.updateTimestamp(key));
      return range ? createPartialResponse(request, cached) : cached;
    }
    // Pedido parcial sem cópia guardada: segue direto para o servidor.
    if (range) return fetch(request);
    const response = await fetch(request);
    if (response.status === 200) {
      // A cópia continua baixando mesmo se o PDF.js parar de ler e passar a pedir partes.
      event.waitUntil(
        cache
          .put(key, response.clone())
          .then(() => pdfExpiration.updateTimestamp(key))
          .then(() => pdfExpiration.expireEntries())
          .catch(() => {}),
      );
    }
    return response;
  },
);

// "Compartilhar" do Android: o sistema envia os PDFs por POST. Guarda e abre a tela que os envia.
registerRoute(
  ({ url }) => sameOrigin(url) && url.pathname === '/receber',
  async ({ request }) => {
    try {
      const form = await request.formData();
      await stashFiles(form.getAll('arquivos').filter((f): f is File => f instanceof File && f.size > 0));
    } catch {
      // Sem arquivos válidos: a tela de recebimento avisa.
    }
    return Response.redirect('/receber', 303);
  },
  'POST',
);
