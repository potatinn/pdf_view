import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { HttpError } from './errors.ts';

export interface TempFile {
  path: string;
  sha256: string;
  size: number;
  head: Buffer;
}

/** Arquivos imutáveis, nomeados pelo SHA-256 do próprio conteúdo. */
export class Storage {
  readonly filesDir: string;
  private tmpDir: string;

  constructor(dataDir: string) {
    this.filesDir = path.join(dataDir, 'files');
    this.tmpDir = path.join(dataDir, 'tmp');
    fs.mkdirSync(this.filesDir, { recursive: true });
    // Restos de envios interrompidos.
    fs.rmSync(this.tmpDir, { recursive: true, force: true });
    fs.mkdirSync(this.tmpDir, { recursive: true });
  }

  relativePath(sha256: string): string {
    return `${sha256.slice(0, 2)}/${sha256}`;
  }

  fullPath(sha256: string): string {
    return path.join(this.filesDir, this.relativePath(sha256));
  }

  async receive(stream: Readable, maxBytes: number): Promise<TempFile> {
    const tmp = path.join(this.tmpDir, randomUUID());
    const hash = createHash('sha256');
    const file = await open(tmp, 'wx');
    let size = 0;
    let head: Buffer = Buffer.alloc(0);
    try {
      for await (const chunk of stream as AsyncIterable<Buffer>) {
        size += chunk.length;
        if (size > maxBytes) {
          throw new HttpError(413, `Arquivo maior que o limite de ${Math.floor(maxBytes / 1048576)} MB.`);
        }
        if (head.length < 1024) head = Buffer.concat([head, chunk.subarray(0, 1024 - head.length)]);
        hash.update(chunk);
        await file.writeFile(chunk);
      }
      await file.sync();
    } catch (err) {
      await file.close();
      this.discard(tmp);
      throw err;
    }
    await file.close();
    return { path: tmp, sha256: hash.digest('hex'), size, head };
  }

  discard(tmp: string): void {
    fs.rmSync(tmp, { force: true });
  }

  /** Síncrono de propósito: roda junto com a gravação no banco, sem intercalar com exclusões. */
  commit(file: TempFile): void {
    const target = this.fullPath(file.sha256);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.renameSync(file.path, target);
  }

  remove(sha256: string): void {
    fs.rmSync(this.fullPath(sha256), { force: true });
  }
}
