// Conferência de uma cópia de segurança: banco íntegro e todos os arquivos
// citados por ele presentes (e, com hashes: true, com o conteúdo correto).
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const SNAPSHOT_NAME = /^leitor-\d{8}-\d{6}$/;

const fileOf = (dir, sha) => path.join(dir, 'files', sha.slice(0, 2), sha);

function sha256(file) {
  const hash = createHash('sha256');
  const fd = fs.openSync(file, 'r');
  const buffer = Buffer.alloc(1 << 20);
  try {
    let read;
    while ((read = fs.readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, read));
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

export function verifySnapshot(dir, { Database, hashes }) {
  const dbFile = path.join(dir, 'leitor.db');
  if (!fs.existsSync(dbFile)) throw new Error(`Cópia incompleta: falta ${dbFile}.`);
  const db = new Database(dbFile, { readonly: true, fileMustExist: true });
  try {
    const integrity = db.pragma('integrity_check', { simple: true });
    if (integrity !== 'ok') throw new Error(`O banco da cópia está corrompido: ${integrity}`);
    const documents = db.prepare('SELECT sha256 FROM documents').pluck().all();
    const attachments = db.prepare('SELECT sha256 FROM attachments').pluck().all();
    const problems = [];
    for (const sha of new Set([...documents, ...attachments])) {
      const file = fileOf(dir, sha);
      if (!fs.existsSync(file)) problems.push(`falta ${sha}`);
      else if (hashes && sha256(file) !== sha) problems.push(`conteúdo alterado: ${sha}`);
    }
    if (problems.length) {
      throw new Error(`A cópia tem ${problems.length} problema(s): ${problems.slice(0, 5).join('; ')}`);
    }
    return { documents: documents.length, attachments: attachments.length };
  } finally {
    db.close();
  }
}
