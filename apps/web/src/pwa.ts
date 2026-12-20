import { Workbox } from 'workbox-window';
import { CACHE_DATA, CACHE_PDFS } from './cacheNames.ts';
import { toast } from './ui.tsx';

/**
 * Instala o service worker (só existe em HTTPS ou localhost) e avisa quando há
 * versão nova. A troca só acontece quando a pessoa pede, para não recarregar a
 * tela no meio de uma anotação.
 */
export function registerServiceWorker(): void {
  if (import.meta.env.DEV || !('serviceWorker' in navigator)) return;
  const wb = new Workbox('/sw.js');
  wb.addEventListener('waiting', () => {
    toast('Há uma versão nova do app.', {
      action: {
        label: 'Atualizar',
        run: () => {
          wb.addEventListener('controlling', () => location.reload());
          wb.messageSkipWaiting();
        },
      },
    });
  });
  wb.register().catch(() => {});
}

/** Pede ao navegador para não apagar os dados guardados (PDFs offline, anotações pendentes). */
export function requestPersistentStorage(): void {
  void navigator.storage?.persisted?.().then((persisted) => persisted || navigator.storage.persist?.()).catch(() => {});
}

/** Ao sair da conta, apaga as cópias offline da biblioteca e dos PDFs. */
export function clearOfflineData(): void {
  if (!('caches' in window)) return;
  void caches.delete(CACHE_DATA);
  void caches.delete(CACHE_PDFS);
}
