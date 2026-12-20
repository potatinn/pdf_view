import Dexie, { type Table } from 'dexie';
import { api, ApiError } from '../api.ts';
import { newId, type Annotation } from './model.ts';
import type { AnnotationStore, Change } from './store.ts';

/**
 * Salvamento sem perdas:
 * 1. cada mudança vai na hora para o IndexedDB, junto com a operação na fila;
 * 2. cerca de 1 s depois da última mudança, a fila vai para o servidor;
 * 3. só sai da fila o que o servidor confirmou; sem rede, tenta de novo depois.
 */

type Op =
  | { opId: string; kind: 'put'; id: string; baseRev: number; page: number; type: Annotation['type']; data: Annotation['data'] }
  | { opId: string; kind: 'delete'; id: string; baseRev: number };

interface LocalAnnotation {
  docId: string;
  rev: number;
  annotation: Annotation;
  id: string;
}

interface QueuedOp {
  seq?: number;
  docId: string;
  op: Op;
}

/** Arquivo de anexo esperando para subir ao servidor. */
export interface PendingUpload {
  id: string;
  docId: string;
  name: string;
  type: string;
  blob: Blob;
}

class LocalDb extends Dexie {
  annotations!: Table<LocalAnnotation, string>;
  queue!: Table<QueuedOp, number>;
  uploads!: Table<PendingUpload, string>;

  constructor() {
    super('leitor-pdf');
    this.version(1).stores({ annotations: 'id, docId', queue: '++seq, docId' });
    this.version(2).stores({ uploads: 'id, docId' });
  }
}

export const localDb = new LocalDb();

/** Identifica este navegador perante o servidor (para resolver conflitos). */
export function clientId(): string {
  let id = localStorage.getItem('cliente');
  if (!id) localStorage.setItem('cliente', (id = newId()));
  return id;
}

export type SaveState = 'saved' | 'saving' | 'offline' | 'error';

export interface SaveStatus {
  state: SaveState;
  pending: number;
  message?: string;
}

interface ServerList {
  items: (Annotation & { rev: number })[];
  rev: number;
}

interface ServerResult {
  revs: Record<string, number>;
  kept: (Annotation & { rev: number })[];
  rejected: string[];
}

const BATCH = 300;
const DELAY = 1000;
const REFRESH = 30_000;

const strip = ({ id, page, type, data }: Annotation): Annotation => ({ id, page, type, data }) as Annotation;

export class Sync {
  private docId: string;
  private store: AnnotationStore | null;
  private onStatus: (status: SaveStatus) => void;
  private revs = new Map<string, number>();
  private writing: Promise<unknown> = Promise.resolve();
  private timer: ReturnType<typeof setTimeout> | undefined;
  private flushing: Promise<void> | null = null;
  private again = false;
  private failures = 0;
  private destroyed = false;
  private abort = new AbortController();
  status: SaveStatus = { state: 'saved', pending: 0 };

  constructor(docId: string, store: AnnotationStore | null, onStatus: (status: SaveStatus) => void = () => {}) {
    this.docId = docId;
    this.store = store;
    this.onStatus = onStatus;
    if (store) store.onPersist = (changes) => this.persist(changes);
  }

  /** Liga as tentativas automáticas: volta da rede, volta ao app e checagem periódica. */
  watch(): void {
    const { signal } = this.abort;
    window.addEventListener('online', () => this.flushSoon(0), { signal });
    document.addEventListener(
      'visibilitychange',
      () => {
        if (document.visibilityState === 'visible') {
          this.flushSoon(0);
          void this.refresh();
        } else {
          void this.flush({ keepalive: true });
        }
      },
      { signal },
    );
    window.addEventListener('pagehide', () => void this.flush({ keepalive: true }), { signal });
    const poll = setInterval(() => document.visibilityState === 'visible' && void this.refresh(), REFRESH);
    signal.addEventListener('abort', () => clearInterval(poll));
  }

  private setStatus(status: SaveStatus): void {
    this.status = status;
    if (!this.destroyed) this.onStatus(status);
  }

  private pending(): Promise<number> {
    return localDb.queue.where('docId').equals(this.docId).count();
  }

  /** Carrega do servidor e junta com o que ainda está na fila local. Sem rede, usa a cópia local. */
  async load(): Promise<{ offline: boolean }> {
    const [local, queued] = await Promise.all([
      localDb.annotations.where('docId').equals(this.docId).toArray(),
      localDb.queue.where('docId').equals(this.docId).sortBy('seq'),
    ]);
    let items: Annotation[];
    let offline = false;
    try {
      const server = await api<ServerList>('GET', `/api/documents/${this.docId}/annotations`);
      const merged = new Map<string, Annotation>(server.items.map((a) => [a.id, strip(a)]));
      this.revs = new Map(server.items.map((a) => [a.id, a.rev]));
      for (const { op } of queued) {
        if (op.kind === 'put') merged.set(op.id, { id: op.id, page: op.page, type: op.type, data: op.data } as Annotation);
        else merged.delete(op.id);
      }
      items = [...merged.values()];
      await this.saveLocalCopy(items);
    } catch (err) {
      if (!(err instanceof ApiError) || (err.status !== 0 && err.status !== 401 && err.status < 500)) throw err;
      offline = true;
      items = local.map((l) => l.annotation);
      this.revs = new Map(local.map((l) => [l.id, l.rev]));
    }
    this.store?.replaceAll(items);
    this.setStatus({ state: queued.length ? (offline ? 'offline' : 'saving') : 'saved', pending: queued.length });
    if (queued.length) this.flushSoon(0);
    return { offline };
  }

  private async saveLocalCopy(items: Annotation[]): Promise<void> {
    await localDb.transaction('rw', localDb.annotations, async () => {
      await localDb.annotations.where('docId').equals(this.docId).delete();
      await localDb.annotations.bulkPut(
        items.map((a) => ({ id: a.id, docId: this.docId, rev: this.revs.get(a.id) ?? 0, annotation: a })),
      );
    });
  }

  persist(changes: Change[]): void {
    const ops: Op[] = changes.map(({ before, after }) => {
      const id = (after ?? before)!.id;
      const baseRev = this.revs.get(id) ?? 0;
      return after
        ? { opId: newId(), kind: 'put', id, baseRev, page: after.page, type: after.type, data: after.data }
        : { opId: newId(), kind: 'delete', id, baseRev };
    });
    this.setStatus({ state: 'saving', pending: this.status.pending + ops.length });
    this.writing = this.writing
      .then(() =>
        localDb.transaction('rw', localDb.annotations, localDb.queue, async () => {
          for (const { before, after } of changes) {
            if (after) {
              await localDb.annotations.put({ id: after.id, docId: this.docId, rev: this.revs.get(after.id) ?? 0, annotation: after });
            } else {
              await localDb.annotations.delete(before!.id);
            }
          }
          await localDb.queue.bulkAdd(ops.map((op) => ({ docId: this.docId, op })));
        }),
      )
      .catch((err) => {
        console.error(err);
        this.setStatus({
          state: 'error',
          pending: this.status.pending,
          message: 'Não foi possível guardar neste aparelho. Mantenha a conexão até aparecer "Salvo".',
        });
      });
    this.flushSoon(DELAY);
  }

  private flushSoon(delay: number): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.flush(), delay);
  }

  /** Envia a fila. Chamadas durante um envio são agrupadas no próximo. */
  flush(options: { keepalive?: boolean } = {}): Promise<void> {
    clearTimeout(this.timer);
    if (this.flushing) {
      this.again = true;
      return this.flushing;
    }
    this.flushing = this.send(options).finally(() => {
      this.flushing = null;
      if (this.again && !this.destroyed) {
        this.again = false;
        void this.flush();
      }
    });
    return this.flushing;
  }

  private async send({ keepalive = false }: { keepalive?: boolean }): Promise<void> {
    await this.writing;
    for (;;) {
      const batch = await localDb.queue.where('docId').equals(this.docId).limit(BATCH).sortBy('seq');
      if (!batch.length) {
        this.failures = 0;
        if (this.status.state !== 'error' || this.status.pending) this.setStatus({ state: 'saved', pending: 0 });
        return;
      }
      if (this.status.state !== 'saving') this.setStatus({ state: 'saving', pending: await this.pending() });
      let result: ServerResult;
      try {
        result = await api<ServerResult>(
          'POST',
          `/api/documents/${this.docId}/annotations`,
          { client: clientId(), ops: batch.map((b) => b.op) },
          { keepalive },
        );
      } catch (err) {
        await this.failed(err as ApiError);
        return;
      }
      if (result.rejected.length) console.warn('Operações recusadas pelo servidor:', result.rejected);
      for (const [id, rev] of Object.entries(result.revs)) this.revs.set(id, rev);
      await localDb.transaction('rw', localDb.annotations, localDb.queue, async () => {
        await localDb.queue.bulkDelete(batch.map((b) => b.seq!));
        for (const [id, rev] of Object.entries(result.revs)) await localDb.annotations.update(id, { rev });
        for (const kept of result.kept) {
          await localDb.annotations.put({ id: kept.id, docId: this.docId, rev: kept.rev, annotation: strip(kept) });
        }
      });
      for (const kept of result.kept) this.store?.putRemote(strip(kept));
      this.setStatus({ state: 'saving', pending: await this.pending() });
    }
  }

  private async failed(err: ApiError): Promise<void> {
    const pending = await this.pending();
    if (err.status === 404) {
      // O documento foi excluído de vez em outro aparelho: não há onde salvar.
      await localDb.queue.where('docId').equals(this.docId).delete();
      this.setStatus({ state: 'error', pending: 0, message: 'Este documento foi excluído.' });
      return;
    }
    const message =
      err.status === 0
        ? 'Sem conexão. As alterações estão guardadas neste aparelho e serão enviadas quando a conexão voltar.'
        : err.status === 401
          ? 'Sessão encerrada. Entre de novo para enviar as alterações guardadas neste aparelho.'
          : `O servidor não aceitou as alterações (${err.message}). Elas continuam guardadas neste aparelho.`;
    this.setStatus({ state: err.status === 0 || err.status === 401 ? 'offline' : 'error', pending, message });
    if (this.destroyed) return;
    this.failures++;
    this.flushSoon(Math.min(60_000, 2000 * 2 ** Math.min(this.failures - 1, 5)));
  }

  /** Busca alterações feitas em outros aparelhos, se não houver nada pendente aqui. */
  async refresh(): Promise<void> {
    if (!this.store || this.store.busy || this.flushing || this.status.pending || this.destroyed) return;
    try {
      const server = await api<ServerList>('GET', `/api/documents/${this.docId}/annotations`);
      if (this.store.busy || this.status.pending || (await this.pending())) return;
      this.revs = new Map(server.items.map((a) => [a.id, a.rev]));
      const items = server.items.map(strip);
      await this.saveLocalCopy(items);
      this.store.replaceAll(items);
    } catch {
      // Sem rede: a próxima tentativa resolve.
    }
  }

  destroy(): void {
    void this.flush();
    this.destroyed = true;
    this.abort.abort();
    clearTimeout(this.timer);
  }
}

/** Envia o que ficou pendente em qualquer documento (por exemplo, editado offline e fechado). */
export async function flushAllPending(): Promise<void> {
  const docs = new Set((await localDb.queue.toArray()).map((q) => q.docId));
  await Promise.all([...docs].map((docId) => new Sync(docId, null).flush()));
}
