import fs from 'node:fs';
import path from 'node:path';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyRequest } from 'fastify';
import { annotationRoutes, Annotations } from './annotations.ts';
import { Auth, privateAuthRoutes, publicAuthRoutes } from './auth.ts';
import type { Config } from './config.ts';
import { openDb } from './db.ts';
import { HttpError } from './errors.ts';
import { attachmentRoutes, Attachments } from './attachments.ts';
import { deviceAdminRoutes, deviceRoutes, Devices } from './devices.ts';
import { Library, libraryRoutes, scheduleCleanup } from './library.ts';
import { Storage } from './storage.ts';

const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data: blob:",
  "worker-src 'self' blob:",
  "connect-src 'self' blob: data:",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Barra pedidos de alteração vindos de outros sites (CSRF). */
function assertSameOrigin(request: FastifyRequest): void {
  if (request.method === 'GET' || request.method === 'HEAD') return;
  const site = request.headers['sec-fetch-site'];
  const { origin } = request.headers;
  if (site !== undefined) {
    if (site === 'same-origin' || site === 'none') return;
  } else if (origin === undefined || (URL.canParse(origin) && new URL(origin).host === request.host)) {
    return;
  }
  throw new HttpError(403, 'Pedido recusado: origem diferente.');
}

export async function buildApp(config: Config) {
  const app = Fastify({
    trustProxy: config.trustProxy,
    // Envios grandes em conexões lentas.
    requestTimeout: 0,
    ajv: { customOptions: { coerceTypes: false } },
  });
  const db = openDb(config.dataDir);
  const storage = new Storage(config.dataDir);
  const auth = new Auth(db, config);
  const library = new Library(db, storage);
  const annotations = new Annotations(db);
  const attachments = new Attachments(db, storage);
  const devices = new Devices(db);

  const stopPurge = scheduleCleanup(library, attachments, config.trashDays, (n) =>
    console.log(`Lixeira: ${n} documento(s) excluído(s) definitivamente.`),
  );
  app.addHook('onClose', async () => {
    stopPurge();
    db.close();
  });

  app.decorateRequest('user', null);
  app.addContentTypeParser('application/pdf', (_request, payload, done) => done(null, payload));
  // Anexos podem ser de qualquer tipo: o corpo segue como fluxo para o disco.
  app.addContentTypeParser('*', (_request, payload, done) => done(null, payload));
  app.removeContentTypeParser('text/plain');
  // Pedidos sem corpo (DELETE, logout) podem vir com Content-Type JSON.
  app.removeContentTypeParser('application/json');
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (_request, text, done) => {
    try {
      done(null, text ? JSON.parse(text as string) : undefined);
    } catch {
      done(new HttpError(400, 'JSON inválido.'));
    }
  });

  await app.register(cookie);
  await app.register(fastifyStatic, { root: storage.filesDir, serve: false });

  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'same-origin');
    reply.header('Content-Security-Policy', CSP);
    if (request.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
    assertSameOrigin(request);
  });

  app.setErrorHandler((error: FastifyError, request, reply) => {
    const status = error.statusCode ?? 500;
    if (status >= 500) {
      console.error(`Erro em ${request.method} ${request.routeOptions.url}:`, error);
      return reply.code(500).send({ error: 'Erro interno do servidor.' });
    }
    const message =
      error instanceof HttpError ? error.message : error.validation ? 'Dados inválidos.' : 'Pedido inválido.';
    return reply.code(status).send({ error: message });
  });

  app.get('/api/health', async () => {
    db.prepare('SELECT 1').get();
    return { ok: true };
  });
  publicAuthRoutes(app, auth, config);
  // App Android: entra com o token do aparelho, não com a sessão.
  await app.register(async (device) => deviceRoutes(device, devices, library, config));

  await app.register(async (secured) => {
    secured.addHook('onRequest', async (request, reply) => {
      request.user = auth.authenticate(request, reply);
      if (!request.user) throw new HttpError(401, 'Entre para continuar.');
    });
    privateAuthRoutes(secured, auth);
    libraryRoutes(secured, library, storage, config);
    annotationRoutes(secured, annotations, library);
    attachmentRoutes(secured, attachments, library, storage, config.maxUploadBytes);
    deviceAdminRoutes(secured, devices, config);
  });

  // Arquivos do site; qualquer outro endereço devolve o index.html (rotas do navegador).
  app.setNotFoundHandler((request, reply) => {
    const pathname = request.url.split('?')[0]!;
    if (pathname.startsWith('/api/') || request.method !== 'GET') {
      return reply.code(404).send({ error: 'Não encontrado.' });
    }
    let full: string;
    try {
      full = path.join(config.webDir, path.normalize(decodeURIComponent(pathname)));
    } catch {
      return reply.code(400).send({ error: 'Endereço inválido.' });
    }
    const inside = full.startsWith(config.webDir + path.sep);
    if (inside && fs.statSync(full, { throwIfNoEntry: false })?.isFile()) {
      const hashed = pathname.startsWith('/assets/');
      return reply.code(200).sendFile(path.relative(config.webDir, full).replaceAll('\\', '/'), config.webDir, {
        maxAge: hashed ? '1y' : 0,
        immutable: hashed,
      });
    }
    if (pathname.startsWith('/assets/')) return reply.code(404).send({ error: 'Não encontrado.' });
    return reply.code(200).sendFile('index.html', config.webDir, { maxAge: 0 });
  });

  return { app, auth, library, storage, db, attachments };
}
