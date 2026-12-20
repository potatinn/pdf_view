import type { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { DB } from './db.ts';
import { HttpError } from './errors.ts';
import type { Library } from './library.ts';
import type { Storage } from './storage.ts';

/**
 * Arquivos anexados a um ponto do PDF. O clipe na página é uma anotação comum
 * (tipo "attachment"); aqui fica só o arquivo, guardado pelo SHA-256 do conteúdo.
 */

export interface Attachment {
  id: string;
  name: string;
  size: number;
  mime: string;
}

/** Tipos que o navegador mostra direto. Os demais sempre são baixados. */
const INLINE = /^(image\/(png|jpeg|gif|webp|avif|bmp)|audio\/[\w.+-]+|video\/[\w.+-]+|application\/pdf|text\/plain)$/;
/** Sem scripts, formulários nem acesso ao app, mesmo que o arquivo tente. */
const SANDBOX = "sandbox; default-src 'none'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'unsafe-inline'";
const ID = /^[\w-]{8,64}$/;
const UNUSED_DAYS = 30;

export function cleanFileName(raw: string): string {
  const name = raw
    .replace(/^.*[\\/]/, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .trim();
  return [...name].slice(0, 200).join('') || 'arquivo';
}

export function cleanMime(raw: string | undefined): string {
  const mime = (raw ?? '').split(';')[0]!.trim().toLowerCase();
  return /^[\w.+-]+\/[\w.+-]+$/.test(mime) && mime.length <= 127 ? mime : 'application/octet-stream';
}

export class Attachments {
  private db: DB;
  private storage: Storage;

  constructor(db: DB, storage: Storage) {
    this.db = db;
    this.storage = storage;
  }

  get(id: string): Attachment & { sha256: string; documentId: string } {
    const row = this.db
      .prepare('SELECT id, name, size, mime, sha256, document_id documentId FROM attachments WHERE id = ?')
      .get(id) as (Attachment & { sha256: string; documentId: string }) | undefined;
    if (!row) throw new HttpError(404, 'Anexo não encontrado. Se ele acabou de ser criado em outro aparelho, aguarde o envio.');
    return row;
  }

  async add(documentId: string, id: string, rawName: string, mime: string, stream: Readable, maxBytes: number): Promise<Attachment> {
    if (!ID.test(id)) throw new HttpError(400, 'Identificador de anexo inválido.');
    const file = await this.storage.receive(stream, maxBytes);
    const existing = this.db.prepare('SELECT document_id FROM attachments WHERE id = ?').get(id) as
      | { document_id: string }
      | undefined;
    if (existing) {
      // Reenvio depois de uma falha de rede: já está guardado.
      this.storage.discard(file.path);
      if (existing.document_id !== documentId) throw new HttpError(409, 'Este anexo pertence a outro documento.');
      return this.get(id);
    }
    try {
      this.storage.commit(file);
      this.db
        .prepare('INSERT INTO attachments (id, document_id, sha256, size, name, mime, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, documentId, file.sha256, file.size, cleanFileName(rawName), mime, Date.now());
    } catch (err) {
      this.storage.discard(file.path);
      throw err;
    }
    const { name, size } = this.get(id);
    return { id, name, size, mime };
  }

  /**
   * Apaga anexos cujo clipe foi excluído há mais de 30 dias (o prazo permite desfazer
   * e sincronizar aparelhos que estavam offline). Devolve os arquivos que podem ter ficado órfãos.
   */
  collectUnused(now = Date.now()): string[] {
    const rows = this.db
      .prepare(
        `SELECT id, sha256 FROM attachments t WHERE created_at < ? AND NOT EXISTS (
           SELECT 1 FROM annotations a WHERE a.document_id = t.document_id AND a.type = 'attachment'
             AND json_extract(a.data, '$.attachmentId') = t.id
             AND (a.deleted = 0 OR a.updated_at > ?))`,
      )
      .all(now - UNUSED_DAYS * 86_400_000, now - UNUSED_DAYS * 86_400_000) as { id: string; sha256: string }[];
    for (const row of rows) this.db.prepare('DELETE FROM attachments WHERE id = ?').run(row.id);
    return rows.map((r) => r.sha256);
  }
}

type Params = { Params: { id: string } };

export function attachmentRoutes(
  app: FastifyInstance,
  attachments: Attachments,
  library: Library,
  storage: Storage,
  maxUploadBytes: number,
): void {
  // O corpo é o próprio arquivo, de qualquer tipo.
  app.post<Params & { Querystring: { id: string; name?: string }; Body: Readable }>(
    '/api/documents/:id/attachments',
    {
      schema: {
        querystring: {
          type: 'object',
          required: ['id'],
          properties: { id: { type: 'string', maxLength: 64 }, name: { type: 'string', maxLength: 1000 } },
        },
      },
    },
    async (request) => {
      library.doc(request.params.id);
      if (typeof (request.body as Readable | undefined)?.pipe !== 'function') {
        throw new HttpError(400, 'Envie o arquivo no corpo do pedido.');
      }
      const mime = cleanMime(request.headers['content-type']);
      return attachments.add(request.params.id, request.query.id, request.query.name ?? 'arquivo', mime, request.body, maxUploadBytes);
    },
  );

  app.get<Params & { Querystring: { download?: string } }>('/api/attachments/:id', async (request, reply) => {
    const attachment = attachments.get(request.params.id);
    const inline = request.query.download === undefined && INLINE.test(attachment.mime);
    const filename = encodeURIComponent(attachment.name.toWellFormed()).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);
    reply.header('Content-Type', inline ? attachment.mime + (attachment.mime === 'text/plain' ? '; charset=utf-8' : '') : 'application/octet-stream');
    reply.header('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${filename}`);
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    // O leitor de PDF do navegador não funciona dentro do isolamento.
    if (attachment.mime === 'application/pdf' && inline) reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'self'");
    else reply.header('Content-Security-Policy', SANDBOX);
    return reply.sendFile(storage.relativePath(attachment.sha256), storage.filesDir, { cacheControl: false, contentType: false });
  });
}
