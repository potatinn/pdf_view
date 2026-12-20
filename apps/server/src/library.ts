import { randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Config } from './config.ts';
import type { DB } from './db.ts';
import { HttpError } from './errors.ts';
import type { Storage } from './storage.ts';

const DAY = 86_400_000;
const INBOX = 'Recebidos';

export interface Folder {
  id: string;
  name: string;
  parentId: string | null;
}

export interface Doc {
  id: string;
  name: string;
  folderId: string | null;
  size: number;
  createdAt: number;
  deletedAt: number | null;
  page: number | null;
  top: number | null;
  pageCount: number | null;
  readAt: number | null;
}

const DOC_SELECT = `
  SELECT d.id, d.name, d.folder_id folderId, d.size, d.created_at createdAt, d.deleted_at deletedAt,
         r.page, r.top, r.page_count pageCount, r.updated_at readAt
  FROM documents d LEFT JOIN reading_state r ON r.document_id = d.id`;

/** Remove caminho, caracteres de controle e a extensão .pdf. */
export function cleanName(raw: string): string {
  const name = raw
    .replace(/^.*[\\/]/, '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\.pdf$/i, '')
    .trim();
  return [...name].slice(0, 200).join('') || 'Sem nome';
}

export class Library {
  private db: DB;
  private storage: Storage;

  constructor(db: DB, storage: Storage) {
    this.db = db;
    this.storage = storage;
  }

  list(): { folders: Folder[]; documents: Doc[] } {
    return {
      folders: this.db.prepare('SELECT id, name, parent_id parentId FROM folders').all() as Folder[],
      documents: this.db.prepare(DOC_SELECT).all() as Doc[],
    };
  }

  doc(id: string): Doc {
    const doc = this.db.prepare(`${DOC_SELECT} WHERE d.id = ?`).get(id) as Doc | undefined;
    if (!doc) throw new HttpError(404, 'Documento não encontrado.');
    return doc;
  }

  sha(id: string): string {
    const row = this.db.prepare('SELECT sha256 FROM documents WHERE id = ?').get(id) as { sha256: string } | undefined;
    if (!row) throw new HttpError(404, 'Documento não encontrado.');
    return row.sha256;
  }

  private folder(id: string): Folder {
    const folder = this.db.prepare('SELECT id, name, parent_id parentId FROM folders WHERE id = ?').get(id) as
      | Folder
      | undefined;
    if (!folder) throw new HttpError(404, 'Pasta não encontrada.');
    return folder;
  }

  createFolder(name: string, parentId: string | null): Folder {
    if (parentId) this.folder(parentId);
    const id = randomUUID();
    this.db
      .prepare('INSERT INTO folders (id, name, parent_id, created_at) VALUES (?, ?, ?, ?)')
      .run(id, name, parentId, Date.now());
    return this.folder(id);
  }

  updateFolder(id: string, change: { name?: string; parentId?: string | null }): Folder {
    const folder = this.folder(id);
    const name = change.name ?? folder.name;
    const parentId = change.parentId === undefined ? folder.parentId : change.parentId;
    for (let at = parentId; at; at = this.folder(at).parentId) {
      if (at === id) throw new HttpError(400, 'Uma pasta não pode ficar dentro dela mesma.');
    }
    this.db.prepare('UPDATE folders SET name = ?, parent_id = ? WHERE id = ?').run(name, parentId, id);
    return this.folder(id);
  }

  /** Exclui a pasta e as subpastas; os PDFs de dentro vão para a lixeira. */
  deleteFolder(id: string): void {
    this.folder(id);
    this.db.transaction(() => {
      this.db
        .prepare(
          `WITH RECURSIVE tree(id) AS (SELECT ? UNION ALL SELECT f.id FROM folders f JOIN tree t ON f.parent_id = t.id)
           UPDATE documents SET deleted_at = ? WHERE deleted_at IS NULL AND folder_id IN (SELECT id FROM tree)`,
        )
        .run(id, Date.now());
      this.db.prepare('DELETE FROM folders WHERE id = ?').run(id);
    })();
  }

  /** PDF já guardado com este conteúdo; se estiver na lixeira, volta para a biblioteca. */
  findBySha(sha256: string): { document: Doc; duplicate: true; restored: boolean } | null {
    const existing = this.db.prepare('SELECT id, deleted_at FROM documents WHERE sha256 = ?').get(sha256) as
      | { id: string; deleted_at: number | null }
      | undefined;
    if (!existing) return null;
    if (existing.deleted_at) this.db.prepare('UPDATE documents SET deleted_at = NULL WHERE id = ?').run(existing.id);
    return { document: this.doc(existing.id), duplicate: true, restored: existing.deleted_at !== null };
  }

  /** Pasta "Recebidos", na raiz, para os PDFs abertos pelo aparelho. É criada quando precisa. */
  inboxFolder(): string {
    const row = this.db.prepare('SELECT id FROM folders WHERE parent_id IS NULL AND name = ?').get(INBOX) as
      | { id: string }
      | undefined;
    return row?.id ?? this.createFolder(INBOX, null).id;
  }

  /** `folderId` = 'inbox' guarda na pasta "Recebidos". */
  async addDocument(stream: Readable, rawName: string, folderId: string | null, maxBytes: number) {
    const inbox = folderId === 'inbox';
    if (folderId && !inbox) this.folder(folderId);
    const file = await this.storage.receive(stream, maxBytes);
    try {
      if (!file.head.includes('%PDF-')) throw new HttpError(415, 'Este arquivo não é um PDF válido.');

      const existing = this.findBySha(file.sha256);
      if (existing) {
        this.storage.discard(file.path);
        return existing;
      }

      // A pasta pode ter sido excluída durante o envio: nesse caso o PDF vai para a raiz.
      const target = inbox
        ? this.inboxFolder()
        : folderId && this.db.prepare('SELECT 1 FROM folders WHERE id = ?').get(folderId)
          ? folderId
          : null;
      const id = randomUUID();
      this.storage.commit(file);
      this.db
        .prepare('INSERT INTO documents (id, name, folder_id, sha256, size, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, cleanName(rawName), target, file.sha256, file.size, Date.now());
      return { document: this.doc(id), duplicate: false, restored: false };
    } catch (err) {
      this.storage.discard(file.path);
      throw err;
    }
  }

  updateDocument(id: string, change: { name?: string; folderId?: string | null; trashed?: boolean }): Doc {
    const doc = this.doc(id);
    const folderId = change.folderId === undefined ? doc.folderId : change.folderId;
    if (folderId) this.folder(folderId);
    const deletedAt = change.trashed === undefined ? doc.deletedAt : change.trashed ? (doc.deletedAt ?? Date.now()) : null;
    this.db
      .prepare('UPDATE documents SET name = ?, folder_id = ?, deleted_at = ? WHERE id = ?')
      .run(change.name === undefined ? doc.name : cleanName(change.name), folderId, deletedAt, id);
    return this.doc(id);
  }

  deleteForever(id: string): void {
    if (!this.doc(id).deletedAt) throw new HttpError(409, 'Mova o documento para a lixeira antes de excluir.');
    const files = [
      this.sha(id),
      ...(this.db.prepare('SELECT sha256 FROM attachments WHERE document_id = ?').all(id) as { sha256: string }[]).map(
        (r) => r.sha256,
      ),
    ];
    // Anotações e anexos saem junto (ON DELETE CASCADE).
    this.db.prepare('DELETE FROM documents WHERE id = ?').run(id);
    this.removeUnusedFiles(files);
  }

  /** Apaga do disco os arquivos que não são mais usados por nenhum documento ou anexo. */
  removeUnusedFiles(shas: string[]): void {
    const used = this.db.prepare(
      'SELECT 1 FROM documents WHERE sha256 = ? UNION ALL SELECT 1 FROM attachments WHERE sha256 = ? LIMIT 1',
    );
    for (const sha of new Set(shas)) if (!used.get(sha, sha)) this.storage.remove(sha);
  }

  /** Exclui de vez o que entrou na lixeira até o instante informado. */
  purgeTrash(until: number): number {
    const rows = this.db.prepare('SELECT id FROM documents WHERE deleted_at <= ?').all(until) as { id: string }[];
    for (const { id } of rows) this.deleteForever(id);
    return rows.length;
  }

  saveState(id: string, state: { page: number; top: number | null; pageCount: number }): void {
    this.doc(id);
    this.db
      .prepare(
        `INSERT INTO reading_state (document_id, page, top, page_count, updated_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(document_id) DO UPDATE SET page = excluded.page, top = excluded.top,
           page_count = excluded.page_count, updated_at = excluded.updated_at`,
      )
      .run(id, state.page, state.top, state.pageCount, Date.now());
  }
}

const folderName = { type: 'string', minLength: 1, maxLength: 100, pattern: '\\S' };
const docName = { type: 'string', minLength: 1, maxLength: 300, pattern: '\\S' };
const nullableId = { type: ['string', 'null'], maxLength: 64 };

type Id = { Params: { id: string } };

export function libraryRoutes(app: FastifyInstance, library: Library, storage: Storage, config: Config): void {
  app.get('/api/library', async () => library.list());

  app.post<{ Body: { name: string; parentId?: string | null } }>(
    '/api/folders',
    { schema: { body: { type: 'object', required: ['name'], properties: { name: folderName, parentId: nullableId } } } },
    async (request) => library.createFolder(request.body.name.trim(), request.body.parentId ?? null),
  );

  app.patch<Id & { Body: { name?: string; parentId?: string | null } }>(
    '/api/folders/:id',
    { schema: { body: { type: 'object', properties: { name: folderName, parentId: nullableId } } } },
    async (request) => library.updateFolder(request.params.id, { ...request.body, name: request.body.name?.trim() }),
  );

  app.delete<Id>('/api/folders/:id', async (request) => {
    library.deleteFolder(request.params.id);
    return { ok: true };
  });

  // O corpo é o próprio arquivo: grava direto no disco, sem ocupar memória.
  app.post<{ Querystring: { name?: string; folderId?: string }; Body: Readable }>(
    '/api/documents',
    {
      schema: {
        querystring: {
          type: 'object',
          properties: { name: { type: 'string', maxLength: 1000 }, folderId: { type: 'string', maxLength: 64 } },
        },
      },
    },
    async (request) => {
      if (request.headers['content-type'] !== 'application/pdf') throw new HttpError(415, 'Envie um arquivo PDF.');
      const { name = 'Sem nome', folderId } = request.query;
      return library.addDocument(request.body, name, folderId || null, config.maxUploadBytes);
    },
  );

  // Antes de enviar um PDF grande, o aparelho pergunta se ele já está guardado.
  app.get<{ Params: { sha256: string } }>(
    '/api/documents/by-sha256/:sha256',
    { schema: { params: { type: 'object', properties: { sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } } } } },
    async (request) => {
      const found = library.findBySha(request.params.sha256);
      if (!found) throw new HttpError(404, 'Documento não encontrado.');
      return found;
    },
  );

  app.get<Id>('/api/documents/:id', async (request) => library.doc(request.params.id));

  app.get<Id & { Querystring: { download?: string } }>('/api/documents/:id/file', async (request, reply) => {
    const doc = library.doc(request.params.id);
    const kind = request.query.download === undefined ? 'inline' : 'attachment';
    reply.header('Content-Type', 'application/pdf');
    reply.header('Content-Disposition', `${kind}; filename*=UTF-8''${encodeRfc5987(`${doc.name}.pdf`)}`);
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.sendFile(storage.relativePath(library.sha(doc.id)), storage.filesDir, {
      cacheControl: false,
      // O arquivo no disco não tem extensão; vale o tipo definido acima.
      contentType: false,
    });
  });

  app.patch<Id & { Body: { name?: string; folderId?: string | null; trashed?: boolean } }>(
    '/api/documents/:id',
    {
      schema: {
        body: { type: 'object', properties: { name: docName, folderId: nullableId, trashed: { type: 'boolean' } } },
      },
    },
    async (request) => library.updateDocument(request.params.id, request.body),
  );

  app.delete<Id>('/api/documents/:id', async (request) => {
    library.deleteForever(request.params.id);
    return { ok: true };
  });

  app.delete('/api/trash', async () => ({ deleted: library.purgeTrash(Date.now()) }));

  app.put<Id & { Body: { page: number; top: number | null; pageCount: number } }>(
    '/api/documents/:id/state',
    {
      schema: {
        body: {
          type: 'object',
          required: ['page', 'top', 'pageCount'],
          properties: {
            page: { type: 'integer', minimum: 1 },
            top: { type: ['number', 'null'] },
            pageCount: { type: 'integer', minimum: 1 },
          },
        },
      },
    },
    async (request) => {
      library.saveState(request.params.id, request.body);
      return { ok: true };
    },
  );
}

function encodeRfc5987(value: string): string {
  return encodeURIComponent(value.toWellFormed()).replace(
    /['()*]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

/** Limpeza periódica: lixeira vencida e anexos sem clipe há muito tempo. */
export function scheduleCleanup(
  library: Library,
  attachments: { collectUnused(): string[] },
  trashDays: number,
  log: (n: number) => void,
): () => void {
  const run = () => {
    if (trashDays) {
      const n = library.purgeTrash(Date.now() - trashDays * DAY);
      if (n) log(n);
    }
    library.removeUnusedFiles(attachments.collectUnused());
  };
  run();
  const timer = setInterval(run, DAY / 4);
  return () => clearInterval(timer);
}
