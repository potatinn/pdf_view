import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';
import type { Config } from '../src/config.ts';

let dir: string;
let config: Config;
let ctx: Awaited<ReturnType<typeof buildApp>>;
let cookie = '';

const PASSWORD = 'senha-de-teste';
const pdf = (content = 'a') => Buffer.from(`%PDF-1.4\n${content}\n%%EOF`);

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leitor-'));
  const webDir = path.join(dir, 'web');
  fs.mkdirSync(webDir);
  fs.writeFileSync(path.join(webDir, 'index.html'), '<title>app</title>');
  config = {
    host: '127.0.0.1',
    port: 0,
    dataDir: path.join(dir, 'data'),
    webDir,
    maxUploadBytes: 10_000,
    sessionDays: 90,
    trashDays: 30,
    trustProxy: ['127.0.0.1'],
  };
  ctx = await buildApp(config);
  cookie = '';
});

afterEach(async () => {
  await ctx.app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

async function call(method: string, url: string, payload?: unknown, headers: Record<string, string> = {}) {
  const res = await ctx.app.inject({
    method: method as 'GET',
    url,
    payload: payload as object,
    headers: { ...(cookie ? { cookie } : {}), ...headers },
  });
  const isJson = String(res.headers['content-type']).includes('json');
  return { status: res.statusCode, json: isJson ? res.json() : null, res };
}

const cookieFrom = (r: Awaited<ReturnType<typeof call>>) => String(r.res.headers['set-cookie']).split(';')[0]!;

async function setup() {
  const r = await call('POST', '/api/auth/setup', { code: ctx.auth.setupCode, username: 'Leitor', password: PASSWORD });
  expect(r.status).toBe(200);
  cookie = cookieFrom(r);
}

const upload = (content = 'a', query = 'name=Livro.pdf') =>
  call('POST', `/api/documents?${query}`, pdf(content), { 'content-type': 'application/pdf' });

const stored = () =>
  fs.readdirSync(path.join(dir, 'data/files'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;

test('a API exige login', async () => {
  for (const [method, url] of [
    ['GET', '/api/library'],
    ['POST', '/api/documents'],
    ['GET', '/api/documents/x/file'],
    ['DELETE', '/api/trash'],
  ] as const) {
    expect((await call(method, url)).status, url).toBe(401);
  }
  expect((await call('GET', '/api/health')).status).toBe(200);
});

test('criação do primeiro usuário exige o código e só acontece uma vez', async () => {
  const body = { code: 'errado', username: 'Leitor', password: PASSWORD };
  expect((await call('POST', '/api/auth/setup', body)).status).toBe(403);
  const code = ctx.auth.setupCode;
  expect((await call('POST', '/api/auth/setup', { ...body, code, password: 'curta' })).status).toBe(400);
  await setup();
  expect((await call('POST', '/api/auth/setup', { ...body, code })).status).toBe(409);
  const row = ctx.db.prepare('SELECT password_hash h FROM users').get() as { h: string };
  expect(row.h).toMatch(/^scrypt\$/);
  expect(row.h).not.toContain(PASSWORD);
});

test('login, sessão persistente após reinício e logout', async () => {
  await setup();
  cookie = '';
  expect((await call('POST', '/api/auth/login', { username: 'Leitor', password: 'nao-e-esta' })).status).toBe(401);
  const ok = await call('POST', '/api/auth/login', { username: 'leitor', password: PASSWORD });
  expect(ok.status).toBe(200);
  expect(String(ok.res.headers['set-cookie'])).toMatch(/HttpOnly.*SameSite=Lax/);
  cookie = cookieFrom(ok);

  await ctx.app.close();
  ctx = await buildApp(config);
  expect((await call('GET', '/api/library')).status).toBe(200);
  await call('POST', '/api/auth/logout');
  expect((await call('GET', '/api/library')).status).toBe(401);
});

test('cookie é Secure quando o acesso vem por HTTPS', async () => {
  await setup();
  const body = { username: 'Leitor', password: PASSWORD };
  const r = await call('POST', '/api/auth/login', body, { 'x-forwarded-proto': 'https' });
  expect(String(r.res.headers['set-cookie'])).toContain('Secure');
});

test('limita tentativas de login, inclusive simultâneas, sem bloquear outro IP', async () => {
  await setup();
  const attempt = (password: string, ip: string) =>
    call('POST', '/api/auth/login', { username: 'Leitor', password }, { 'x-forwarded-for': ip });
  const results = await Promise.all(Array.from({ length: 8 }, () => attempt('errada', '10.0.0.5')));
  expect(results.filter((r) => r.status === 401)).toHaveLength(5);
  expect(results.filter((r) => r.status === 429)).toHaveLength(3);
  expect((await attempt(PASSWORD, '10.0.0.5')).status).toBe(429);
  expect((await attempt(PASSWORD, '10.0.0.6')).status).toBe(200);
});

test('trocar a senha desconecta os outros aparelhos', async () => {
  await setup();
  const first = cookie;
  const second = cookieFrom(await call('POST', '/api/auth/login', { username: 'Leitor', password: PASSWORD }));
  expect((await call('POST', '/api/auth/password', { current: 'errada', next: 'nova-senha-1' })).status).toBe(401);
  expect((await call('POST', '/api/auth/password', { current: PASSWORD, next: 'nova-senha-1' })).status).toBe(200);
  cookie = second;
  expect((await call('GET', '/api/library')).status).toBe(401);
  cookie = first;
  expect((await call('GET', '/api/library')).status).toBe(200);
});

test('recusa alterações vindas de outro site', async () => {
  await setup();
  const create = (headers: Record<string, string>) => call('POST', '/api/folders', { name: 'x' }, headers);
  expect((await create({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
  expect((await create({ origin: 'https://outro.example' })).status).toBe(403);
  expect((await create({ origin: 'http://localhost', host: 'localhost' })).status).toBe(200);
});

test('envia, baixa por partes e mantém o original intacto', async () => {
  await setup();
  const { status, json } = await upload('conteúdo', `name=${encodeURIComponent('C:\\pasta\\Relatório (1).PDF')}`);
  expect(status).toBe(200);
  expect(json.document.name).toBe('Relatório (1)');
  const url = `/api/documents/${json.document.id}/file`;
  const full = await call('GET', `${url}?download`);
  expect(full.res.rawPayload).toEqual(pdf('conteúdo'));
  expect(full.res.headers['content-type']).toBe('application/pdf');
  expect(full.res.headers['cache-control']).toContain('private');
  expect(full.res.headers['content-disposition']).toBe("attachment; filename*=UTF-8''Relat%C3%B3rio%20%281%29.pdf");
  const part = await call('GET', url, undefined, { range: 'bytes=0-4' });
  expect(part.status).toBe(206);
  expect(part.res.payload).toBe('%PDF-');
});

test('recusa arquivo que não é PDF ou grande demais, sem deixar restos', async () => {
  await setup();
  const headers = { 'content-type': 'application/pdf' };
  expect((await call('POST', '/api/documents?name=x', Buffer.from('texto'), headers)).status).toBe(415);
  expect((await upload('x'.repeat(20_000))).status).toBe(413);
  expect(stored()).toBe(0);
  expect(fs.readdirSync(path.join(dir, 'data/tmp'))).toHaveLength(0);
});

test('o mesmo PDF não duplica e volta da lixeira', async () => {
  await setup();
  const first = (await upload()).json.document;
  const again = (await upload('a', 'name=Outro.pdf')).json;
  expect(again).toMatchObject({ duplicate: true, restored: false, document: { id: first.id, name: 'Livro' } });
  await call('PATCH', `/api/documents/${first.id}`, { trashed: true });
  expect((await upload()).json).toMatchObject({ duplicate: true, restored: true, document: { deletedAt: null } });
  expect(stored()).toBe(1);
});

test('PDF aberto pelo aparelho: consulta por hash e vai para "Recebidos"', async () => {
  await setup();
  const sha = createHash('sha256').update(pdf('novo')).digest('hex');
  expect((await call('GET', `/api/documents/by-sha256/${sha}`)).status).toBe(404);
  expect((await call('GET', '/api/documents/by-sha256/nao-e-hash')).status).toBe(400);
  // Nada foi criado só pela consulta.
  expect((await call('GET', '/api/library')).json.folders).toEqual([]);

  const sent = (await upload('novo', 'name=Recebido.pdf&folderId=inbox')).json.document;
  const { folders } = (await call('GET', '/api/library')).json;
  expect(folders).toEqual([{ id: sent.folderId, name: 'Recebidos', parentId: null }]);
  // A mesma pasta é reaproveitada.
  const second = (await upload('outro', 'name=Outro.pdf&folderId=inbox')).json.document;
  expect(second.folderId).toBe(sent.folderId);

  await call('PATCH', `/api/documents/${sent.id}`, { trashed: true });
  const found = await call('GET', `/api/documents/by-sha256/${sha}`);
  expect(found.json).toMatchObject({ duplicate: true, restored: true, document: { id: sent.id, deletedAt: null } });
});

test('pastas: cria, aninha, renomeia, impede ciclo e envia PDFs à lixeira ao excluir', async () => {
  await setup();
  const a = (await call('POST', '/api/folders', { name: ' A ' })).json;
  expect(a.name).toBe('A');
  const b = (await call('POST', '/api/folders', { name: 'B', parentId: a.id })).json;
  expect((await call('PATCH', `/api/folders/${a.id}`, { parentId: b.id })).status).toBe(400);
  const renamed = (await call('PATCH', `/api/folders/${b.id}`, { name: 'B2' })).json;
  expect(renamed).toMatchObject({ name: 'B2', parentId: a.id });
  const doc = (await upload('a', `name=x&folderId=${b.id}`)).json.document;
  expect(doc.folderId).toBe(b.id);
  await call('DELETE', `/api/folders/${a.id}`);
  const lib = (await call('GET', '/api/library')).json;
  expect(lib.folders).toEqual([]);
  expect(lib.documents[0].folderId).toBe(null);
  expect(lib.documents[0].deletedAt).toBeGreaterThan(0);
});

test('renomeia, move, exclui pela lixeira e apaga o arquivo', async () => {
  await setup();
  const folder = (await call('POST', '/api/folders', { name: 'P' })).json;
  const { id } = (await upload()).json.document;
  const url = `/api/documents/${id}`;
  const moved = (await call('PATCH', url, { name: 'Novo', folderId: folder.id })).json;
  expect(moved).toMatchObject({ name: 'Novo', folderId: folder.id });
  expect((await call('PATCH', url, { folderId: null })).json.folderId).toBe(null);
  expect((await call('PATCH', url, { folderId: 'nao-existe' })).status).toBe(404);
  expect((await call('DELETE', url)).status).toBe(409);
  await call('PATCH', url, { trashed: true });
  expect((await call('DELETE', url)).status).toBe(200);
  expect((await call('GET', url)).status).toBe(404);
  expect(stored()).toBe(0);
});

test('a limpeza automática só exclui o que passou do prazo', async () => {
  await setup();
  const old = (await upload('velho')).json.document.id;
  const recent = (await upload('novo')).json.document.id;
  const active = (await upload('ativo')).json.document.id;
  for (const id of [old, recent]) await call('PATCH', `/api/documents/${id}`, { trashed: true });
  ctx.db.prepare('UPDATE documents SET deleted_at = ? WHERE id = ?').run(Date.now() - 31 * 86_400_000, old);
  await ctx.app.close();
  ctx = await buildApp(config);
  const ids = (await call('GET', '/api/library')).json.documents.map((d: { id: string }) => d.id);
  expect(ids.sort()).toEqual([recent, active].sort());
});

test('guarda a posição de leitura', async () => {
  await setup();
  const { id } = (await upload()).json.document;
  const url = `/api/documents/${id}/state`;
  expect((await call('PUT', url, { page: 0, top: null, pageCount: 9 })).status).toBe(400);
  expect((await call('PUT', url, { page: 7, top: 512.5, pageCount: 9 })).status).toBe(200);
  expect((await call('GET', `/api/documents/${id}`)).json).toMatchObject({ page: 7, top: 512.5, pageCount: 9 });
});

test('serve o site sem vazar arquivos de fora dele', async () => {
  expect((await call('GET', '/doc/123')).res.payload).toContain('<title>app');
  expect((await call('GET', '/..%2fdata%2fleitor.db')).res.payload).not.toContain('SQLite');
  expect((await call('GET', '/api/nada')).status).toBe(404);
  expect((await call('GET', '/')).res.headers['content-security-policy']).toContain("default-src 'self'");
});
