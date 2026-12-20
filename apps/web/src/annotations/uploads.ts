import { useSyncExternalStore } from 'react';
import { toast } from '../ui.tsx';
import { localDb } from './sync.ts';

/**
 * Fila de envio dos arquivos anexados. O arquivo fica no IndexedDB até o servidor
 * confirmar; sem conexão, espera e tenta de novo.
 */

interface UploadState {
  /** Anexos (attachmentId) ainda não enviados. */
  pending: ReadonlySet<string>;
  offline: boolean;
}

let state: UploadState = { pending: new Set(), offline: false };
const listeners = new Set<() => void>();
let running: Promise<void> | null = null;
let again = false;
let retry: ReturnType<typeof setTimeout> | undefined;
let loaded = false;

function set(change: Partial<UploadState>) {
  state = { ...state, ...change };
  listeners.forEach((l) => l());
}

export function useUploads(): UploadState {
  return useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => state,
  );
}

async function refreshPending(): Promise<void> {
  set({ pending: new Set(await localDb.uploads.toCollection().primaryKeys()) });
}

export async function queueUpload(docId: string, id: string, file: File): Promise<void> {
  await localDb.uploads.put({ id, docId, name: file.name, type: file.type, blob: file });
  await refreshPending();
  void flushUploads();
}

/** O arquivo guardado no aparelho, enquanto ainda não foi enviado. */
export async function localFile(id: string): Promise<Blob | undefined> {
  return (await localDb.uploads.get(id))?.blob;
}

export function flushUploads(): Promise<void> {
  if (!loaded) {
    loaded = true;
    window.addEventListener('online', () => void flushUploads());
  }
  if (running) {
    again = true;
    return running;
  }
  clearTimeout(retry);
  running = send().finally(() => {
    running = null;
    if (again) {
      again = false;
      void flushUploads();
    }
  });
  return running;
}

async function send(): Promise<void> {
  for (const id of await localDb.uploads.toCollection().primaryKeys()) {
    const upload = await localDb.uploads.get(id);
    if (!upload) continue;
    const params = new URLSearchParams({ id: upload.id, name: upload.name });
    let response: Response;
    try {
      response = await fetch(`/api/documents/${upload.docId}/attachments?${params}`, {
        method: 'POST',
        headers: { 'Content-Type': upload.type || 'application/octet-stream' },
        body: upload.blob,
      });
    } catch {
      set({ offline: true });
      await refreshPending();
      retry = setTimeout(() => void flushUploads(), 15_000);
      return;
    }
    if (response.ok || [400, 404, 409, 413].includes(response.status)) {
      // Erros definitivos: tentar de novo não adiantaria.
      if (!response.ok) {
        const body = await response.json().catch(() => null);
        toast(`Anexo “${upload.name}” não foi enviado: ${body?.error ?? response.status}`, { error: true });
      }
      await localDb.uploads.delete(id);
    } else {
      // Sessão encerrada ou erro do servidor: tenta de novo depois.
      set({ offline: response.status === 401 });
      await refreshPending();
      retry = setTimeout(() => void flushUploads(), 30_000);
      return;
    }
    await refreshPending();
  }
  set({ offline: false });
}

/** Carrega a lista de envios pendentes deixada por uma sessão anterior. */
export function initUploads(): void {
  void refreshPending().then(() => flushUploads());
}
