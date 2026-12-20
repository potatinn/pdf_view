import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';

let dir: string;
let ctx: Awaited<ReturnType<typeof buildApp>>;
let cookie: string;
let docId: string;

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leitor-anexo-'));
  ctx = await buildApp({
    host: '127.0.0.1',
    port: 0,
    dataDir: dir,
    webDir: dir,
    maxUploadBytes: 10_000,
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
  docId = (await upload('%PDF-1.4\n%%EOF')).json().document.id;
});

afterEach(async () => {
  await ctx.app.close();
  fs.rmSync(dir, { recursive: true, force: true });
});

function upload(content: string) {
  return ctx.app.inject({
    method: 'POST',
    url: '/api/documents?name=a',
    payload: Buffer.from(content),
    headers: { cookie, 'content-type': 'application/pdf' },
  });
}

function attach(id: string, name: string, type: string, body: string | Buffer, doc = docId) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/documents/${doc}/attachments?id=${id}&name=${encodeURIComponent(name)}`,
    payload: typeof body === 'string' ? Buffer.from(body) : body,
    headers: { cookie, 'content-type': type },
  });
}

const get = (id: string, query = '') => ctx.app.inject({ url: `/api/attachments/${id}${query}`, headers: { cookie } });
const files = () => fs.readdirSync(path.join(dir, 'files'), { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).length;

function pin(annotationId: string, attachmentId: string) {
  return ctx.app.inject({
    method: 'POST',
    url: `/api/documents/${docId}/annotations`,
    headers: { cookie },
    payload: {
      client: 'aparelho-a',
      ops: [
        {
          opId: `op-${annotationId}`,
          kind: 'put',
          id: annotationId,
          page: 1,
          type: 'attachment',
          data: { x: 10, y: 20, attachmentId, name: 'foto.png', size: 3, mime: 'image/png' },
        },
      ],
    },
  });
}

test('guarda o arquivo de qualquer tipo e devolve igual', async () => {
  const res = await attach('anexo-0001', 'Planilha de notas.xlsx', 'application/vnd.ms-excel', 'conteudo');
  expect(res.statusCode).toBe(200);
  expect(res.json()).toEqual({ id: 'anexo-0001', name: 'Planilha de notas.xlsx', size: 8, mime: 'application/vnd.ms-excel' });
  const file = await get('anexo-0001');
  expect(file.payload).toBe('conteudo');
  expect(file.headers['content-disposition']).toBe("attachment; filename*=UTF-8''Planilha%20de%20notas.xlsx");
  expect(file.headers['content-type']).toBe('application/octet-stream');
});

test('imagem, áudio e PDF abrem no navegador; HTML e SVG só baixam e sempre isolados', async () => {
  await attach('anexo-img1', 'foto.png', 'image/png', 'png');
  await attach('anexo-pdf1', 'outro.pdf', 'application/pdf', '%PDF-');
  await attach('anexo-htm1', 'pagina.html', 'text/html', '<script>alert(1)</script>');
  await attach('anexo-svg1', 'desenho.svg', 'image/svg+xml', '<svg onload="alert(1)"/>');

  const image = await get('anexo-img1');
  expect(image.headers['content-type']).toBe('image/png');
  expect(image.headers['content-disposition']).toMatch(/^inline/);
  expect(image.headers['content-security-policy']).toMatch(/^sandbox/);
  expect((await get('anexo-pdf1')).headers['content-type']).toBe('application/pdf');
  for (const id of ['anexo-htm1', 'anexo-svg1']) {
    const res = await get(id);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toMatch(/^attachment/);
    expect(res.headers['content-security-policy']).toMatch(/^sandbox/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  }
  expect((await get('anexo-img1', '?download')).headers['content-disposition']).toMatch(/^attachment/);
});

test('reenviar o mesmo anexo não duplica; respeita limite e documento', async () => {
  await attach('anexo-0001', 'a.txt', 'text/plain', 'abc');
  expect((await attach('anexo-0001', 'a.txt', 'text/plain', 'abc')).statusCode).toBe(200);
  expect(files()).toBe(2);
  expect((await attach('anexo-0002', 'grande.bin', 'application/octet-stream', Buffer.alloc(20_000))).statusCode).toBe(413);
  expect((await attach('x', 'a.txt', 'text/plain', 'abc')).statusCode).toBe(400);
  const other = (await upload('%PDF-1.4\nb\n%%EOF')).json().document.id;
  expect((await attach('anexo-0001', 'a.txt', 'text/plain', 'abc', other)).statusCode).toBe(409);
  expect((await get('nao-existe-1')).statusCode).toBe(404);
});

test('o clipe é uma anotação validada como as outras', async () => {
  await attach('anexo-0001', 'foto.png', 'image/png', 'png');
  expect((await pin('clipe-0001', 'anexo-0001')).json().revs).toEqual({ 'clipe-0001': 1 });
  const list = await ctx.app.inject({ url: `/api/documents/${docId}/annotations`, headers: { cookie } });
  expect(list.json().items[0]).toMatchObject({ type: 'attachment', data: { attachmentId: 'anexo-0001' } });
});

test('anexo sem clipe há mais de 30 dias é apagado; com clipe, fica', async () => {
  await attach('anexo-uso1', 'a.txt', 'text/plain', 'em uso');
  await attach('anexo-sol1', 'b.txt', 'text/plain', 'sozinho');
  await pin('clipe-0001', 'anexo-uso1');
  const old = Date.now() - 40 * 86_400_000;
  ctx.db.prepare('UPDATE attachments SET created_at = ?').run(old);
  ctx.library.removeUnusedFiles(ctx.attachments.collectUnused());
  expect((await get('anexo-uso1')).statusCode).toBe(200);
  expect((await get('anexo-sol1')).statusCode).toBe(404);
  expect(files()).toBe(2);
});

test('excluir o documento de vez apaga os anexos, mas não um arquivo igual usado em outro lugar', async () => {
  await attach('anexo-0001', 'a.txt', 'text/plain', 'só deste');
  // O mesmo conteúdo do PDF de outro documento.
  await attach('anexo-0002', 'copia.pdf', 'application/pdf', '%PDF-1.4\nb\n%%EOF');
  await upload('%PDF-1.4\nb\n%%EOF');
  expect(files()).toBe(3);
  await ctx.app.inject({ method: 'PATCH', url: `/api/documents/${docId}`, payload: { trashed: true }, headers: { cookie } });
  await ctx.app.inject({ method: 'DELETE', url: `/api/documents/${docId}`, headers: { cookie } });
  expect(files()).toBe(1);
  expect((await get('anexo-0001')).statusCode).toBe(404);
});

test('informa o limite de envio e exige login', async () => {
  const state = await ctx.app.inject({ url: '/api/auth/state' });
  expect(state.json().maxUploadBytes).toBe(10_000);
  expect((await ctx.app.inject({ url: '/api/attachments/anexo-0001' })).statusCode).toBe(401);
});
