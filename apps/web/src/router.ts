import { useSyncExternalStore } from 'react';

const CHANGED = 'rota-mudou';

function subscribe(listener: () => void) {
  window.addEventListener('popstate', listener);
  window.addEventListener(CHANGED, listener);
  return () => {
    window.removeEventListener('popstate', listener);
    window.removeEventListener(CHANGED, listener);
  };
}

export function usePath(): string {
  return useSyncExternalStore(subscribe, () => location.pathname);
}

export function navigate(path: string, options: { replace?: boolean } = {}): void {
  if (path === location.pathname) return;
  // "app" marca que existe uma tela anterior do próprio app no histórico.
  if (options.replace) history.replaceState(history.state, '', path);
  else history.pushState({ app: true }, '', path);
  window.dispatchEvent(new Event(CHANGED));
}

export function goBack(fallback: string): void {
  if (history.state?.app) history.back();
  else navigate(fallback, { replace: true });
}
