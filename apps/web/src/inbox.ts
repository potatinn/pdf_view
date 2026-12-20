import { CACHE_INBOX } from './cacheNames.ts';

/**
 * Fila de PDFs recebidos do aparelho. Fica no Cache Storage porque tanto o
 * service worker (compartilhar) quanto a página (abrir com) precisam escrever nela.
 */

export interface Received {
  key: string;
  name: string;
  file: Blob;
}

export async function stashFiles(files: File[]): Promise<void> {
  const cache = await caches.open(CACHE_INBOX);
  for (const file of files) {
    const key = `/__recebidos/${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await cache.put(
      key,
      new Response(file, { headers: { 'Content-Type': 'application/pdf', 'X-Nome': encodeURIComponent(file.name || 'Documento.pdf') } }),
    );
  }
}

export async function listReceived(): Promise<Received[]> {
  if (typeof caches === 'undefined') return [];
  const cache = await caches.open(CACHE_INBOX);
  const items: Received[] = [];
  for (const request of await cache.keys()) {
    const response = await cache.match(request);
    if (!response) continue;
    items.push({
      key: request.url,
      name: decodeURIComponent(response.headers.get('X-Nome') ?? 'Documento.pdf'),
      file: await response.blob(),
    });
  }
  return items.sort((a, b) => a.key.localeCompare(b.key));
}

export async function removeReceived(key: string): Promise<void> {
  await (await caches.open(CACHE_INBOX)).delete(key);
}
