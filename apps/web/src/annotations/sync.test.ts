import 'fake-indexeddb/auto';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Annotation } from './model.ts';
import { AnnotationStore } from './store.ts';

// Ambiente de testes sem navegador.
const memory = new Map<string, string>();
Object.assign(globalThis, {
  localStorage: {
    getItem: (k: string) => memory.get(k) ?? null,
    setItem: (k: string, v: string) => memory.set(k, v),
  },
});

const { Sync, localDb, flushAllPending } = await import('./sync.ts');

/** Servidor falso com as mesmas regras básicas do real. */
let server: { items: Map<string, Annotation & { rev: number }>; rev: number; online: boolean; seen: Set<string> };

function fakeFetch(_url: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  if (!server.online) return Promise.reject(new TypeError('Failed to fetch'));
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  if (!init?.method || init.method === 'GET') {
    return Promise.resolve(json({ items: [...server.items.values()], rev: server.rev }));
  }
  const { ops } = JSON.parse(String(init.body));
  const revs: Record<string, number> = {};
  for (const op of ops) {
    if (server.seen.has(op.opId)) continue;
    server.seen.add(op.opId);
    if (op.kind === 'put') server.items.set(op.id, { id: op.id, page: op.page, type: op.type, data: op.data, rev: ++server.rev });
    else server.items.delete(op.id);
    revs[op.id] = server.rev;
  }
  return Promise.resolve(json({ revs, kept: [], rejected: [] }));
}

const ink = (id: string): Annotation => ({
  id,
  page: 1,
  type: 'ink',
  data: { color: '#000000', width: 2, opacity: 1, highlighter: false, pressure: false, points: [1, 2, 0.5] },
});

beforeEach(async () => {
  server = { items: new Map(), rev: 0, online: true, seen: new Set() };
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
  await localDb.annotations.clear();
  await localDb.queue.clear();
});

test('salva no aparelho na hora e no servidor depois', async () => {
  const store = new AnnotationStore();
  const sync = new Sync('doc', store);
  await sync.load();
  store.set(ink('a'));
  await vi.waitFor(async () => expect(await localDb.queue.count()).toBe(1));
  expect(server.items.size).toBe(0);
  await sync.flush();
  expect(server.items.has('a')).toBe(true);
  expect(await localDb.queue.count()).toBe(0);
  expect(sync.status.state).toBe('saved');
  sync.destroy();
});

test('sem rede guarda tudo e envia quando a conexão volta, mesmo depois de fechar o app', async () => {
  const store = new AnnotationStore();
  const statuses: string[] = [];
  const sync = new Sync('doc', store, (s) => statuses.push(s.state));
  await sync.load();
  server.online = false;
  store.set(ink('a'));
  store.set(ink('b'));
  store.remove('a');
  await sync.flush();
  expect(sync.status).toMatchObject({ state: 'offline', pending: 3 });
  sync.destroy(); // "fechou o app"

  // Reabrindo ainda sem rede: as anotações vêm da cópia local.
  const offlineStore = new AnnotationStore();
  const reopened = new Sync('doc', offlineStore);
  expect(await reopened.load()).toEqual({ offline: true });
  expect(offlineStore.all().map((a) => a.id)).toEqual(['b']);
  reopened.destroy();

  server.online = true;
  await flushAllPending();
  expect([...server.items.keys()]).toEqual(['b']);
  expect(await localDb.queue.count()).toBe(0);
  expect(statuses).toContain('offline');
});

test('ao abrir, junta o servidor com o que ainda não foi enviado', async () => {
  server.items.set('remoto', { ...ink('remoto'), rev: 1 });
  server.rev = 1;
  server.online = false;
  const first = new AnnotationStore();
  const sync = new Sync('doc', first);
  await sync.load();
  first.set(ink('local'));
  await sync.flush();
  sync.destroy();

  server.online = true;
  vi.mocked(fetch).mockImplementationOnce(fakeFetch); // GET da abertura
  const second = new AnnotationStore();
  const again = new Sync('doc', second);
  await again.load();
  expect(second.all().map((a) => a.id).sort()).toEqual(['local', 'remoto']);
  await again.flush();
  expect([...server.items.keys()].sort()).toEqual(['local', 'remoto']);
  again.destroy();
});
