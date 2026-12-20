import { useEffect, useState } from 'react';
import { api, ApiError, uploadPdf, type Doc, type UploadResult } from './api.ts';
import { listReceived, removeReceived, stashFiles } from './inbox.ts';
import { navigate } from './router.ts';
import { toast } from './ui.tsx';

/**
 * PDFs abertos pelo aparelho ("Abrir com", app padrão para .pdf, "Compartilhar").
 * Se o mesmo conteúdo já está na biblioteca, abre o que existe (e o tira da
 * lixeira); senão envia para a pasta "Recebidos".
 */

declare global {
  interface Window {
    launchQueue?: { setConsumer(consumer: (params: { files?: readonly FileSystemFileHandle[] }) => void): void };
  }
}

async function sha256(blob: Blob): Promise<string | null> {
  // crypto.subtle só existe em HTTPS; sem ele o servidor confere a duplicata no envio.
  if (!crypto.subtle) return null;
  const digest = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer());
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export interface ReceiveResult {
  docs: Doc[];
  /** Ficaram guardados no aparelho, esperando conexão. */
  waiting: number;
}

let running: Promise<ReceiveResult> | null = null;

/** Envia tudo o que está na fila de recebidos. Chamadas simultâneas compartilham o mesmo envio. */
export function sendReceived(onProgress: (name: string, ratio: number) => void = () => {}): Promise<ReceiveResult> {
  running ??= (async () => {
    const result: ReceiveResult = { docs: [], waiting: 0 };
    for (const item of await listReceived()) {
      try {
        onProgress(item.name, 0);
        let doc: Doc | null = null;
        const hash = await sha256(item.file);
        if (hash) {
          doc = await api<UploadResult>('GET', `/api/documents/by-sha256/${hash}`).then(
            (found) => found.document,
            (e: ApiError) => {
              if (e.status === 404) return null;
              throw e;
            },
          );
        }
        doc ??= (await uploadPdf(new File([item.file], item.name, { type: 'application/pdf' }), 'inbox', (r) => onProgress(item.name, r)))
          .document;
        result.docs.push(doc);
        await removeReceived(item.key);
      } catch (e) {
        if (e instanceof ApiError && (e.status === 0 || e.status === 401 || e.status >= 500)) {
          // Sem conexão ou sessão encerrada: fica guardado para depois.
          result.waiting++;
          continue;
        }
        await removeReceived(item.key);
        toast(`“${item.name}” não foi guardado: ${e instanceof Error ? e.message : String(e)}`, { error: true });
      }
    }
    return result;
  })().finally(() => {
    running = null;
  });
  return running;
}

export function Receive({ fromLaunch }: { fromLaunch: boolean }) {
  const [state, setState] = useState<{ name: string; ratio: number } | null>(null);
  const [waiting, setWaiting] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      const result = await sendReceived((name, ratio) => !cancelled && setState({ name, ratio }));
      if (cancelled) return;
      const [first] = result.docs;
      if (result.docs.length === 1) navigate(`/doc/${first!.id}`, { replace: true });
      else if (result.docs.length > 1) {
        const folders = new Set(result.docs.map((d) => d.folderId));
        navigate(folders.size === 1 && first!.folderId ? `/pasta/${first!.folderId}` : '/', { replace: true });
        toast(`${result.docs.length} PDFs guardados.`);
      } else if (result.waiting) setWaiting(true);
      else navigate('/', { replace: true });
    };

    if (fromLaunch && window.launchQueue) {
      let started = false;
      window.launchQueue.setConsumer(async ({ files = [] }) => {
        started = true;
        const handles = files.filter((h) => h.kind === 'file');
        await stashFiles(await Promise.all(handles.map((h) => h.getFile())));
        void run();
      });
      // Endereço aberto direto, sem arquivo: segue com o que já estiver na fila.
      const timer = setTimeout(() => !started && void run(), 1500);
      return () => {
        cancelled = true;
        clearTimeout(timer);
      };
    }
    void run();
    return () => {
      cancelled = true;
    };
  }, [fromLaunch]);

  if (waiting) {
    return (
      <main className="center">
        <p>Sem conexão com o servidor. O PDF ficou guardado neste aparelho e será enviado quando a conexão voltar.</p>
        <button className="button primary" onClick={() => navigate('/', { replace: true })}>
          Ir para a biblioteca
        </button>
      </main>
    );
  }
  return (
    <main className="center">
      <p>{state ? `Recebendo “${state.name}”…` : 'Recebendo o PDF…'}</p>
      {state && state.ratio > 0 && <progress value={state.ratio} max={1} />}
    </main>
  );
}
