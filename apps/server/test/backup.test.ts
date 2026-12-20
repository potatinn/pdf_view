import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { buildApp } from '../src/app.ts';

/**
 * Testa os scripts de scripts/lib/ (os mesmos que backup.sh e restore.sh rodam
 * dentro do contêiner), executando-os direto com Node.
 */

const SCRIPTS = path.resolve(import.meta.dirname, '../../../scripts/lib');
const REQUIRE_BASE = path.resolve(import.meta.dirname, '../package.json');

let dir: string;
let dataDir: string;
let backupDir: string;
let ctx: Awaited<ReturnType<typeof buildApp>> | null;
let cookie = '';

const pdf = (content: string) => Buffer.from(`%PDF-1.4\n${content}\n%%EOF`);

async function start() {
  const webDir = path.join(dir, 'web');
  fs.mkdirSync(webDir, { recursive: true });
  fs.writeFileSync(path.join(webDir, 'index.html'), '<title>app</title>');
  ctx = await buildApp({
    host: '127.0.0.1',
    port: 0,
    dataDir,
    webDir,
    maxUploadBytes: 10_000,
    sessionDays: 90,
    trashDays: 30,
    trustProxy: ['127.0.0.1'],
  });
}

async function stop() {
  await ctx?.app.close();
  ctx = null;
}

const call = (method: string, url: string, payload?: object | Buffer, headers: Record<string, string> = {}) =>
  ctx!.app.inject({ method: method as 'GET', url, payload, headers: { cookie, ...headers } });

const upload = async (content: string, name: string) =>
  (await call('POST', `/api/documents?name=${name}`, pdf(content), { 'content-type': 'application/pdf' })).json().document;

function run(script: string, env: Record<string, string>) {
  return execFileSync(process.execPath, [path.join(SCRIPTS, script)], {
    env: { ...process.env, REQUIRE_BASE, DATA: dataDir, BACKUP: backupDir, ...env },
    encoding: 'utf8',
    stdio: 'pipe',
  });
}

const snapshots = () => fs.readdirSync(backupDir).filter((n) => /^leitor-\d{8}-\d{6}$/.test(n)).sort();
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'leitor-backup-'));
  dataDir = path.join(dir, 'data');
  backupDir = path.join(dir, 'backups');
  await start();
  const r = await call('POST', '/api/auth/setup', { code: ctx!.auth.setupCode, username: 'Leitor', password: 'senha-de-teste' });
  cookie = String(r.headers['set-cookie']).split(';')[0]!;
});

afterEach(async () => {
  await stop();
  fs.rmSync(dir, { recursive: true, force: true });
});

test('backup com o app rodando, rodízio das cópias e restauração conferida', { timeout: 30_000 }, async () => {
  const kept = await upload('guardar', 'Contrato.pdf');
  const attachment = await call('POST', `/api/documents/${kept.id}/attachments?id=anexo-0001&name=nota.txt`, Buffer.from('anexo'), {
    'content-type': 'text/plain',
  });
  expect(attachment.statusCode).toBe(200);

  // App aberto: a cópia é feita online.
  expect(run('backup.mjs', { KEEP: '2' })).toMatch(/Cópia criada: .* \(1 PDFs, 1 anexos; 2 arquivos copiados, 0 reaproveitados/);
  const [first] = snapshots();
  expect(fs.readdirSync(path.join(backupDir, first!))).toEqual(expect.arrayContaining(['leitor.db', 'files']));

  await upload('segundo', 'Segundo.pdf');
  await sleep(1100);
  expect(run('backup.mjs', { KEEP: '2' })).toMatch(/1 arquivos copiados, 2 reaproveitados/);
  await sleep(1100);
  run('backup.mjs', { KEEP: '2' });
  // Só as duas últimas ficam.
  expect(snapshots()).toHaveLength(2);
  expect(snapshots()).not.toContain(first);
  const [older, newest] = snapshots();

  // Algo dá errado depois da cópia: o contrato é apagado de vez.
  await call('PATCH', `/api/documents/${kept.id}`, { trashed: true });
  await call('DELETE', '/api/trash');
  expect((await call('GET', '/api/library')).json().documents).toHaveLength(1);
  await stop();

  // Uma cópia estragada é recusada sem mexer nos dados.
  const broken = path.join(dir, 'estragada');
  fs.cpSync(path.join(backupDir, older!), broken, { recursive: true });
  const someFile = fs.readdirSync(path.join(broken, 'files'), { recursive: true, withFileTypes: true }).find((f) => f.isFile())!;
  fs.writeFileSync(path.join(someFile.parentPath, someFile.name), 'alterado');
  expect(() => run('restore.mjs', { SNAPSHOT: broken })).toThrow(/conteúdo alterado/);
  expect(fs.readdirSync(dataDir).some((n) => n.startsWith('.antes-da-restauracao-'))).toBe(false);

  run('restore.mjs', { SNAPSHOT: path.join(backupDir, newest!) });
  expect(fs.readdirSync(dataDir).some((n) => n.startsWith('.antes-da-restauracao-'))).toBe(true);

  await start();
  const library = (await call('GET', '/api/library')).json();
  expect(library.documents.map((d: { name: string }) => d.name).sort()).toEqual(['Contrato', 'Segundo']);
  const file = await call('GET', `/api/documents/${kept.id}/file`);
  expect(file.body).toBe(pdf('guardar').toString());
  const restoredAttachment = await call('GET', '/api/attachments/anexo-0001');
  expect(restoredAttachment.body).toBe('anexo');
});
