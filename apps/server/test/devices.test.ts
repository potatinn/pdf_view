import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import { apkPath } from '../src/devices.ts';

let dir: string;
let ctx: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';

const pdf = (content = 'a') => Buffer.from(`%PDF-1.4\n${content}\n%%EOF`);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leitor-'));
  const webDir = path.join(dir, 'web');
  fs.mkdirSync(webDir);
  fs.writeFileSync(path.join(webDir, 'index.html'), '<title>app</title>');
  ctx = await buildApp({
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(dir, 'data'),
    webDir,
    maxUploadBytes: 10_000,
    sessionDays: 90,
    trashDays: 30,
    trustProxy: ['127.0.0.1'],
  });
  const r = await ctx.app.inject({
    method: 'POST',
    url: '/api/auth/setup',
    payload: { code: ctx.auth.setupCode, username: 'Leitor', password: 'senha-de-teste' },
  });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
});

afterEach(async () => {
  await ctx.app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

const withSession = (method: string, url: string, payload?: object) =>
  ctx.app.inject({ method: method as 'GET', url, payload, headers: { cookie } });

const withToken = (token: string, method: string, url: string, body?: Buffer) =>
  ctx.app.inject({
    method: method as 'GET',
    url,
    payload: body,
    headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/pdf' } : {}) },
  });

test('pareia, envia PDF para "Recebidos" sem duplicar e revoga', async () => {
  const created = (await withSession('POST', '/api/devices', { name: 'Celular' })).json();
  expect(created.token).toMatch(/^lpd_[\w-]{43}$/);
  // O token não aparece na lista, e o banco só guarda o hash.
  const list = (await withSession('GET', '/api/devices')).json();
  expect(list).toEqual([{ id: created.id, name: 'Celular', createdAt: created.createdAt, lastUsedAt: null }]);
  const raw = ctx.db.prepare('SELECT token_hash FROM device_tokens').get() as { token_hash: string };
  expect(raw.token_hash).not.toContain(created.token);

  expect((await withToken(created.token, 'GET', '/api/device/ping')).statusCode).toBe(200);
  const sha = createHash('sha256').update(pdf('x')).digest('hex');
  expect((await withToken(created.token, 'GET', `/api/device/documents/by-sha256/${sha}`)).statusCode).toBe(404);

  const sent = (await withToken(created.token, 'POST', '/api/device/documents?name=Nota.pdf', pdf('x'))).json();
  expect(sent).toMatchObject({ duplicate: false, document: { name: 'Nota' } });
  const library = (await withSession('GET', '/api/library')).json();
  expect(library.folders).toMatchObject([{ id: sent.document.folderId, name: 'Recebidos' }]);
  const again = (await withToken(created.token, 'GET', `/api/device/documents/by-sha256/${sha}`)).json();
  expect(again).toMatchObject({ duplicate: true, document: { id: sent.document.id } });
  expect((await withSession('GET', '/api/devices')).json()[0].lastUsedAt).toBeTypeOf('number');

  expect((await withSession('DELETE', `/api/devices/${created.id}`)).statusCode).toBe(200);
  expect((await withToken(created.token, 'GET', '/api/device/ping')).statusCode).toBe(401);
});

test('o token do aparelho só envia PDFs: não lê a biblioteca nem gerencia aparelhos', async () => {
  const { token } = (await withSession('POST', '/api/devices', { name: 'Celular' })).json();
  for (const [method, url] of [
    ['GET', '/api/library'],
    ['GET', '/api/devices'],
    ['POST', '/api/devices'],
    ['GET', '/api/auth/state'],
  ] as const) {
    const res = await withToken(token, method, url);
    if (url === '/api/auth/state') expect(res.json().user).toBeNull();
    else expect(res.statusCode).toBe(401);
  }
  expect((await withToken(token, 'POST', '/api/device/documents?name=x', Buffer.from('não é pdf'))).statusCode).toBe(415);
  expect((await withToken('lpd_' + 'a'.repeat(43), 'GET', '/api/device/ping')).statusCode).toBe(401);
  expect((await ctx.app.inject({ method: 'GET', url: '/api/device/ping' })).statusCode).toBe(401);
  // Sessão do site não serve nas rotas do aparelho.
  expect((await withSession('GET', '/api/device/ping')).statusCode).toBe(401);
});

test('serve o APK do app Android quando ele foi gerado', async () => {
  expect((await withSession('GET', '/api/android')).json()).toEqual({ apk: false });
  expect((await withSession('GET', '/api/android/leitor-pdf.apk')).statusCode).toBe(404);
  const file = apkPath(path.join(dir, 'data'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'PK-apk');
  expect((await withSession('GET', '/api/android')).json()).toEqual({ apk: true });
  const res = await withSession('GET', '/api/android/leitor-pdf.apk');
  expect(res.headers['content-type']).toBe('application/vnd.android.package-archive');
  expect(res.body).toBe('PK-apk');
  // Só para quem está conectado.
  expect((await ctx.app.inject({ method: 'GET', url: '/api/android/leitor-pdf.apk' })).statusCode).toBe(401);
});
