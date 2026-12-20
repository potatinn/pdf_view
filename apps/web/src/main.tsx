import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { flushAllPending } from './annotations/sync.ts';
import { initUploads } from './annotations/uploads.ts';
import { api, limits, SESSION_LOST, type User } from './api.ts';
import { LibraryView } from './LibraryView.tsx';
import { Login } from './Login.tsx';
import { clearOfflineData, registerServiceWorker, requestPersistentStorage } from './pwa.ts';
import { Receive, sendReceived } from './Receive.tsx';
import { usePath } from './router.ts';
import '@fontsource/noto-sans/400.css';
import '@fontsource/noto-sans-mono/400.css';
import '@fontsource/noto-serif/400.css';
import './styles.css';
import { Overlays, toast } from './ui.tsx';

const Reader = lazy(() => import('./Reader.tsx'));

/** Telas que recebem PDFs do aparelho: "Abrir com" e "Compartilhar". */
const RECEIVING = ['/abrir', '/receber'];

interface AuthState {
  needsSetup: boolean;
  user: User | null;
  maxUploadBytes?: number;
}

function App() {
  const [auth, setAuth] = useState<AuthState | null>(null);
  const [error, setError] = useState('');
  const path = usePath();

  const load = useCallback(() => {
    setError('');
    api<AuthState>('GET', '/api/auth/state').then((state) => {
      if (state.maxUploadBytes) limits.maxUploadBytes = state.maxUploadBytes;
      setAuth(state);
    }, (e: Error) => setError(e.message));
  }, []);

  useEffect(() => {
    load();
    const lost = () => setAuth({ needsSetup: false, user: null });
    window.addEventListener(SESSION_LOST, lost);
    return () => window.removeEventListener(SESSION_LOST, lost);
  }, [load]);

  const signedIn = !!auth?.user;
  useEffect(() => {
    if (!signedIn) return;
    // Alterações feitas offline em documentos que não foram reabertos, e PDFs recebidos sem conexão.
    const send = () => {
      void flushAllPending().catch(() => {});
      if (!RECEIVING.includes(location.pathname)) {
        void sendReceived().then(({ docs }) => {
          if (docs.length) toast(docs.length === 1 ? `“${docs[0]!.name}” foi guardado.` : `${docs.length} PDFs recebidos foram guardados.`);
        }, () => {});
      }
    };
    send();
    initUploads();
    requestPersistentStorage();
    window.addEventListener('online', send);
    return () => window.removeEventListener('online', send);
  }, [signedIn]);

  if (error) {
    return (
      <main className="center">
        <p>{error}</p>
        <button className="button primary" onClick={load}>
          Tentar de novo
        </button>
      </main>
    );
  }
  if (!auth) return <main className="center">Carregando…</main>;
  if (!auth.user) {
    return <Login needsSetup={auth.needsSetup} onDone={(user) => setAuth({ needsSetup: false, user })} />;
  }

  if (RECEIVING.includes(path)) return <Receive key={path} fromLaunch={path === '/abrir'} />;

  const doc = /^\/doc\/([\w-]+)$/.exec(path)?.[1];
  if (doc) {
    return (
      <Suspense fallback={<main className="center">Abrindo…</main>}>
        <Reader key={doc} id={doc} />
      </Suspense>
    );
  }
  return (
    <LibraryView
      user={auth.user}
      folderId={/^\/pasta\/([\w-]+)$/.exec(path)?.[1] ?? null}
      trash={path === '/lixeira'}
      onLogout={() => {
        clearOfflineData();
        setAuth({ needsSetup: false, user: null });
      }}
    />
  );
}

// Arquivo solto fora de uma área preparada não deve fazer o navegador sair do app para exibi-lo.
for (const type of ['dragover', 'drop']) {
  window.addEventListener(type, (e) => {
    if ((e as DragEvent).dataTransfer?.types.includes('Files')) e.preventDefault();
  });
}

registerServiceWorker();

createRoot(document.getElementById('root')!).render(
  <>
    <App />
    <Overlays />
  </>,
);
