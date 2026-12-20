import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Config } from './config.ts';
import type { DB } from './db.ts';
import { HttpError } from './errors.ts';
import type { Library } from './library.ts';

/**
 * Aparelhos pareados (o mini app Android). Cada um recebe um token próprio que
 * só serve para enviar PDFs à pasta "Recebidos" e pode ser revogado a qualquer
 * momento. O banco guarda apenas o hash do token.
 */

export interface Device {
  id: string;
  name: string;
  createdAt: number;
  lastUsedAt: number | null;
}

const MAX_DEVICES = 20;
const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export class Devices {
  private db: DB;
  constructor(db: DB) {
    this.db = db;
  }

  list(): Device[] {
    return this.db
      .prepare('SELECT id, name, created_at createdAt, last_used_at lastUsedAt FROM device_tokens ORDER BY created_at')
      .all() as Device[];
  }

  /** Cria o aparelho e devolve o token, que só aparece esta vez. */
  create(name: string): Device & { token: string } {
    const count = (this.db.prepare('SELECT COUNT(*) n FROM device_tokens').get() as { n: number }).n;
    if (count >= MAX_DEVICES) throw new HttpError(409, `Limite de ${MAX_DEVICES} aparelhos. Revogue um antes de parear outro.`);
    const token = `lpd_${randomBytes(32).toString('base64url')}`;
    const device = { id: randomUUID(), name, createdAt: Date.now(), lastUsedAt: null };
    this.db
      .prepare('INSERT INTO device_tokens (id, name, token_hash, created_at) VALUES (?, ?, ?, ?)')
      .run(device.id, name, sha256(token), device.createdAt);
    return { ...device, token };
  }

  revoke(id: string): void {
    if (!this.db.prepare('DELETE FROM device_tokens WHERE id = ?').run(id).changes) {
      throw new HttpError(404, 'Aparelho não encontrado.');
    }
  }

  /** Confere o cabeçalho "Authorization: Bearer <token>". */
  authenticate(request: FastifyRequest): Device | null {
    const match = /^Bearer (lpd_[\w-]{43})$/.exec(request.headers.authorization ?? '');
    if (!match) return null;
    const device = this.db
      .prepare('SELECT id, name, created_at createdAt, last_used_at lastUsedAt FROM device_tokens WHERE token_hash = ?')
      .get(sha256(match[1]!)) as Device | undefined;
    if (!device) return null;
    this.db.prepare('UPDATE device_tokens SET last_used_at = ? WHERE id = ?').run(Date.now(), device.id);
    return device;
  }
}

const deviceName = { type: 'string', minLength: 1, maxLength: 60, pattern: '\\S' };
const sha256Param = {
  schema: { params: { type: 'object', properties: { sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } } } },
};

/** APK do app Android, posto em <dados>/android/ pelo script scripts/android-apk.sh. */
export const apkPath = (dataDir: string) => path.join(dataDir, 'android', 'leitor-pdf.apk');

/** Gerenciamento, pela pessoa já conectada no site. */
export function deviceAdminRoutes(app: FastifyInstance, devices: Devices, config: Config): void {
  app.get('/api/devices', async () => devices.list());

  app.get('/api/android', async () => ({ apk: fs.existsSync(apkPath(config.dataDir)) }));

  app.get('/api/android/leitor-pdf.apk', async (_request, reply) => {
    const file = apkPath(config.dataDir);
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile()) throw new HttpError(404, 'O APK ainda não foi gerado no servidor.');
    reply.header('Content-Type', 'application/vnd.android.package-archive');
    reply.header('Content-Disposition', 'attachment; filename="leitor-pdf.apk"');
    reply.header('Content-Length', stat.size);
    return reply.send(fs.createReadStream(file));
  });

  app.post<{ Body: { name: string } }>(
    '/api/devices',
    { schema: { body: { type: 'object', required: ['name'], properties: { name: deviceName } } } },
    async (request) => devices.create(request.body.name.trim()),
  );

  app.delete<{ Params: { id: string } }>('/api/devices/:id', async (request) => {
    devices.revoke(request.params.id);
    return { ok: true };
  });
}

/** Rotas usadas pelo app Android, autenticadas pelo token do aparelho. */
export function deviceRoutes(app: FastifyInstance, devices: Devices, library: Library, config: Config): void {
  app.addHook('onRequest', async (request) => {
    if (!devices.authenticate(request)) throw new HttpError(401, 'Aparelho não pareado ou revogado.');
  });

  app.get('/api/device/ping', async () => ({ ok: true }));

  app.get<{ Params: { sha256: string } }>('/api/device/documents/by-sha256/:sha256', sha256Param, async (request) => {
    const found = library.findBySha(request.params.sha256);
    if (!found) throw new HttpError(404, 'Documento não encontrado.');
    return found;
  });

  app.post<{ Querystring: { name?: string }; Body: Readable }>(
    '/api/device/documents',
    { schema: { querystring: { type: 'object', properties: { name: { type: 'string', maxLength: 1000 } } } } },
    async (request) => {
      if (request.headers['content-type'] !== 'application/pdf') throw new HttpError(415, 'Envie um arquivo PDF.');
      return library.addDocument(request.body, request.query.name ?? 'Sem nome', 'inbox', config.maxUploadBytes);
    },
  );
}
