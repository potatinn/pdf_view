import { Ajv } from 'ajv';
import type { FastifyInstance } from 'fastify';
import type { DB } from './db.ts';
import type { Library } from './library.ts';

/**
 * Anotações vetoriais, uma linha por item. Os aparelhos enviam operações com
 * identificador próprio, então reenviar depois de uma falha de rede é seguro.
 */

export interface Annotation {
  id: string;
  page: number;
  type: 'ink' | 'text' | 'attachment';
  data: Record<string, unknown>;
  rev: number;
}

export interface Op {
  opId: string;
  kind: 'put' | 'delete';
  id: string;
  /** Revisão do item que o aparelho conhecia ao fazer a mudança. */
  baseRev?: number;
  page?: number;
  type?: 'ink' | 'text' | 'attachment';
  data?: Record<string, unknown>;
}

const MAX_POINTS = 20_000;
const color = { type: 'string', pattern: '^#[0-9a-fA-F]{6}$' };
const coordinate = { type: 'number', minimum: -1e6, maximum: 1e6 };
const id = { type: 'string', minLength: 8, maxLength: 64, pattern: '^[\\w-]+$' };

const ajv = new Ajv();
const validateOp = ajv.compile({
  type: 'object',
  required: ['opId', 'kind', 'id'],
  properties: {
    opId: id,
    kind: { enum: ['put', 'delete'] },
    id,
    baseRev: { type: 'integer', minimum: 0 },
    page: { type: 'integer', minimum: 1, maximum: 100_000 },
    type: { enum: ['ink', 'text', 'attachment'] },
    data: { type: 'object' },
  },
});
const validateData = {
  ink: ajv.compile({
    type: 'object',
    additionalProperties: false,
    required: ['color', 'width', 'opacity', 'highlighter', 'pressure', 'points'],
    properties: {
      color,
      width: { type: 'number', minimum: 0.1, maximum: 200 },
      opacity: { type: 'number', minimum: 0.05, maximum: 1 },
      highlighter: { type: 'boolean' },
      pressure: { type: 'boolean' },
      // [x, y, pressão, x, y, pressão, ...] em coordenadas do PDF.
      points: { type: 'array', minItems: 3, maxItems: MAX_POINTS * 3, items: coordinate },
    },
  }),
  text: ajv.compile({
    type: 'object',
    additionalProperties: false,
    required: ['x', 'y', 'width', 'text', 'font', 'size', 'color'],
    properties: {
      x: coordinate,
      y: coordinate,
      width: { type: 'number', minimum: 1, maximum: 100_000 },
      text: { type: 'string', maxLength: 20_000 },
      font: { enum: ['sans', 'serif', 'mono'] },
      size: { type: 'number', minimum: 2, maximum: 400 },
      color,
    },
  }),
  attachment: ajv.compile({
    type: 'object',
    additionalProperties: false,
    required: ['x', 'y', 'attachmentId', 'name', 'size', 'mime'],
    properties: {
      x: coordinate,
      y: coordinate,
      attachmentId: id,
      name: { type: 'string', minLength: 1, maxLength: 255 },
      size: { type: 'integer', minimum: 0 },
      mime: { type: 'string', maxLength: 127 },
    },
  }),
};

export function isValidOp(op: unknown): op is Op {
  if (!validateOp(op)) return false;
  const o = op as Op;
  if (o.kind === 'delete') return true;
  if (!o.page || !o.type || !o.data || !validateData[o.type](o.data)) return false;
  return o.type !== 'ink' || (o.data.points as number[]).length % 3 === 0;
}

interface Row {
  id: string;
  document_id: string;
  page: number;
  type: Annotation['type'];
  data: string;
  rev: number;
  writer: string;
  deleted: number;
}

export class Annotations {
  private db: DB;

  constructor(db: DB) {
    this.db = db;
    // Prazo de sobra para um aparelho que ficou muito tempo offline.
    db.prepare('DELETE FROM applied_ops WHERE at < ?').run(Date.now() - 365 * 86_400_000);
  }

  list(documentId: string): { items: Annotation[]; rev: number } {
    const rows = this.db
      .prepare('SELECT * FROM annotations WHERE document_id = ? AND deleted = 0 ORDER BY rowid')
      .all(documentId) as Row[];
    return { items: rows.map(toAnnotation), rev: this.currentRev(documentId) };
  }

  private currentRev(documentId: string): number {
    const { rev } = this.db
      .prepare('SELECT coalesce(max(rev), 0) rev FROM annotations WHERE document_id = ?')
      .get(documentId) as { rev: number };
    return rev;
  }

  /**
   * Aplica as operações em ordem. Regras de conflito:
   * - gravações: vence a última que chega ao servidor; a anterior vai para o histórico;
   * - exclusões: ignoradas se outro aparelho alterou o item depois que este o viu.
   */
  apply(documentId: string, writer: string, ops: unknown[]) {
    const revs: Record<string, number> = {};
    const kept: Annotation[] = [];
    const rejected: string[] = [];
    const now = Date.now();
    const get = this.db.prepare('SELECT * FROM annotations WHERE id = ?');
    const archive = this.db.prepare(
      `INSERT INTO annotation_history (annotation_id, document_id, page, type, data, rev, deleted, replaced_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const seen = this.db.prepare('SELECT 1 FROM applied_ops WHERE op_id = ?');
    const markSeen = this.db.prepare('INSERT INTO applied_ops (op_id, at) VALUES (?, ?)');

    this.db.transaction(() => {
      let rev = this.currentRev(documentId);
      for (const raw of ops) {
        if (!isValidOp(raw)) {
          rejected.push(String((raw as Op | null)?.opId ?? ''));
          continue;
        }
        const op = raw;
        const row = get.get(op.id) as Row | undefined;
        if (row && row.document_id !== documentId) {
          rejected.push(op.opId);
          continue;
        }
        if (seen.get(op.opId)) {
          if (row) revs[op.id] = row.rev;
          continue;
        }
        markSeen.run(op.opId, now);
        if (row) archive.run(row.id, documentId, row.page, row.type, row.data, row.rev, row.deleted, now);

        if (op.kind === 'put') {
          rev++;
          this.db
            .prepare(
              `INSERT INTO annotations (id, document_id, page, type, data, rev, writer, deleted, updated_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
               ON CONFLICT(id) DO UPDATE SET page = excluded.page, type = excluded.type, data = excluded.data,
                 rev = excluded.rev, writer = excluded.writer, deleted = 0, updated_at = excluded.updated_at`,
            )
            .run(op.id, documentId, op.page, op.type, JSON.stringify(op.data), rev, writer, now);
          revs[op.id] = rev;
        } else if (row && !row.deleted) {
          const changedElsewhere = row.rev > (op.baseRev ?? 0) && row.writer !== writer;
          if (changedElsewhere) {
            kept.push(toAnnotation(row));
            continue;
          }
          rev++;
          this.db
            .prepare('UPDATE annotations SET deleted = 1, rev = ?, writer = ?, updated_at = ? WHERE id = ?')
            .run(rev, writer, now, op.id);
          revs[op.id] = rev;
        }
      }
    })();
    return { rev: this.currentRev(documentId), revs, kept, rejected };
  }
}

function toAnnotation(row: Row): Annotation {
  return { id: row.id, page: row.page, type: row.type, data: JSON.parse(row.data), rev: row.rev };
}

type Params = { Params: { id: string } };

export function annotationRoutes(app: FastifyInstance, annotations: Annotations, library: Library): void {
  app.get<Params>('/api/documents/:id/annotations', async (request) => {
    library.doc(request.params.id);
    return annotations.list(request.params.id);
  });

  app.post<Params & { Body: { client: string; ops: unknown[] } }>(
    '/api/documents/:id/annotations',
    {
      bodyLimit: 32 * 1024 * 1024,
      schema: {
        body: {
          type: 'object',
          required: ['client', 'ops'],
          properties: {
            client: id,
            ops: { type: 'array', maxItems: 1000, items: { type: 'object' } },
          },
        },
      },
    },
    async (request) => {
      library.doc(request.params.id);
      return annotations.apply(request.params.id, request.body.client, request.body.ops);
    },
  );
}
