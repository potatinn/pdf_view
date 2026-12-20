import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';

let dir: string;
let ctx: Awaited<ReturnType<typeof buildApp>>;
let cookie: string;
let docId: string;
let seq = 0;

const ink = (color = '#000000') => ({
  color,
  width: 2,
  opacity: 1,
  highlighter: false,
  pressure: true,
  points: [10, 10, 0.5, 20, 20, 0.6],
});
const text = { x: 50, y: 700, width: 200, text: 'Olá', font: 'sans', size: 14, color: '#1a2233' };

const put = (id: string, data: object = ink(), type = 'ink', page = 1) => ({
  opId: `op-${++seq}-xxxxxxxx`,
  kind: 'put',
  id,
  baseRev: 0,
  page,
  type,
  data,
});
const del = (id: string, baseRev: number) => ({ opId: `op-${++seq}-xxxxxxxx`, kind: 'delete', id, baseRev });

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leitor-ann-'));
  ctx = await buildApp({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    webDir: dir,
    maxUploadBytes: 1e6,
    sessionDays: 90,
    trashDays: 30,
    trustProxy: [],
  });
  const setup = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { code: ctx.auth.setupCode, username: 'u', password: 'senha-de-teste' },
  });
  cookie = String(setup.headers['set-cookie']).split(';')[0]!;
  const upload = await ctx.app.inject({
    method: 'POST',
    url: '/api/documents?name=a',
    payload: Buffer.from('%PDF-1.4\n%%EOF'),
    headers: { cookie, 'content-type': 'application/pdf' },
  });
  docId = upload.json().document.id;
});

afterEach(async () => {
  await ctx.app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function send(ops: object[], client = 'aparelho-a') {
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/documents/${docId}/annotations`,
    payload: { client, ops },
    headers: { cookie },
  });
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function list() {
  const res = await ctx.app.inject({ url: `/api/documents/${docId}/annotations`, headers: { cookie } });
  return res.json() as { items: { id: string; data: Record<string, unknown>; rev: number }[]; rev: number };
}

test('grava, altera e exclui, numerando as revisões', async () => {
  const first = await send([put('traco-0001'), put('texto-0001', text, 'text', 2)]);
  expect(first.revs).toEqual({ 'traco-0001': 1, 'texto-0001': 2 });
  await send([put('traco-0001', ink('#ff0000'))]);
  await send([del('texto-0001', 2)]);
  const { items, rev } = await list();
  expect(rev).toBe(4);
  expect(items).toEqual([{ id: 'traco-0001', page: 1, type: 'ink', data: ink('#ff0000'), rev: 3 }]);
});

test('reenviar as mesmas operações não as repete', async () => {
  const ops = [put('traco-0001'), del('traco-0001', 1), put('traco-0002')];
  const first = await send(ops);
  const again = await send(ops);
  expect(again.rev).toBe(first.rev);
  expect((await list()).items.map((i) => i.id)).toEqual(['traco-0002']);
});

test('exclusão perde para edição feita em outro aparelho, e a versão antiga fica no histórico', async () => {
  await send([put('traco-0001')], 'aparelho-a');
  await send([put('traco-0001', ink('#00ff00'))], 'aparelho-b');
  const result = await send([del('traco-0001', 1)], 'aparelho-a');
  expect(result.kept).toMatchObject([{ id: 'traco-0001', data: { color: '#00ff00' } }]);
  expect((await list()).items).toHaveLength(1);
  const history = ctx.db.prepare('SELECT data FROM annotation_history').all() as { data: string }[];
  expect(JSON.parse(history[0]!.data).color).toBe('#000000');
});

test('o próprio aparelho pode excluir o que acabou de criar, mesmo sem saber a revisão', async () => {
  await send([put('traco-0001')]);
  await send([put('traco-0001', ink('#123456'))]);
  await send([del('traco-0001', 0)]);
  expect((await list()).items).toEqual([]);
});

test('recusa só as operações inválidas', async () => {
  const bad = [
    put('traco-0001', { ...ink(), points: [1, 2] }),
    put('traco-0002', { ...ink(), color: 'red' }),
    put('texto-0001', { ...text, font: 'comic' }, 'text'),
    put('texto-0002', { ...text, extra: 1 }, 'text'),
    { ...put('traco-0003'), page: 0 },
  ];
  const result = await send([...bad, put('traco-0004')]);
  expect(result.rejected).toHaveLength(5);
  expect((await list()).items.map((i) => i.id)).toEqual(['traco-0004']);
});

test('não deixa um item mudar de documento', async () => {
  await send([put('traco-0001')]);
  const other = await ctx.app.inject({
    method: 'POST',
    url: '/api/documents?name=b',
    payload: Buffer.from('%PDF-1.4\nb\n%%EOF'),
    headers: { cookie, 'content-type': 'application/pdf' },
  });
  const res = await ctx.app.inject({
    method: 'POST',
    url: `/api/documents/${other.json().document.id}/annotations`,
    payload: { client: 'aparelho-a', ops: [put('traco-0001', ink('#ffffff'))] },
    headers: { cookie },
  });
  expect(res.json().rejected).toHaveLength(1);
  expect((await list()).items[0]!.data.color).toBe('#000000');
});

test('anotações somem junto com o documento excluído de vez', async () => {
  await send([put('traco-0001')]);
  const url = `/api/documents/${docId}`;
  await ctx.app.inject({ method: 'PATCH', url, payload: { trashed: true }, headers: { cookie } });
  await ctx.app.inject({ method: 'DELETE', url, headers: { cookie } });
  expect(ctx.db.prepare('SELECT count(*) n FROM annotations').get()).toEqual({ n: 0 });
  const res = await ctx.app.inject({ url: `${url}/annotations`, headers: { cookie } });
  expect(res.statusCode).toBe(404);
});

test('exige login', async () => {
  const res = await ctx.app.inject({ url: `/api/documents/${docId}/annotations` });
  expect(res.statusCode).toBe(401);
});
