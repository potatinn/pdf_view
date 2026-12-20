// Cópia de segurança dos dados, feita com o app rodando. Executado dentro de um
// contêiner da própria imagem por scripts/backup.sh (o banco é lido pelo
// better-sqlite3 do app). Também pode rodar direto com Node (usado nos testes).
//
// Variáveis: DATA (pasta dos dados, padrão /data), BACKUP (destino, padrão /backup),
// KEEP (quantas cópias manter, padrão 7), OWNER (uid:gid dono das cópias, opcional),
// DATA_OWNER (uid:gid dos dados do app), REQUIRE_BASE (de onde carregar o better-sqlite3, padrão /app/).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { verifySnapshot, SNAPSHOT_NAME } from './verify.mjs';

const Database = createRequire(process.env.REQUIRE_BASE ?? '/app/')('better-sqlite3');
const DATA = process.env.DATA ?? '/data';
const BACKUP = process.env.BACKUP ?? '/backup';
const KEEP = Math.max(1, Number(process.env.KEEP ?? 7) || 7);

// Data e hora locais (o contêiner recebe o fuso pela variável TZ).
const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const name = `leitor-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
const dest = path.join(BACKUP, name);
const partial = `${dest}.parcial`;

const snapshots = () => fs.readdirSync(BACKUP).filter((n) => SNAPSHOT_NAME.test(n)).sort();

/** Copia a árvore; arquivo igual na cópia anterior vira link (não ocupa espaço de novo). */
function copyTree(from, to, previous) {
  let copied = 0;
  let linked = 0;
  if (!fs.existsSync(from)) return { copied, linked };
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    const old = previous && path.join(previous, entry.name);
    if (entry.isDirectory()) {
      const r = copyTree(source, target, old);
      copied += r.copied;
      linked += r.linked;
    } else if (entry.isFile()) {
      // Os arquivos são nomeados pelo próprio conteúdo: mesmo nome e tamanho = mesmo arquivo.
      if (old && fs.statSync(old, { throwIfNoEntry: false })?.size === fs.statSync(source).size) {
        fs.linkSync(old, target);
        linked++;
      } else {
        fs.copyFileSync(source, target);
        copied++;
      }
    }
  }
  return { copied, linked };
}

fs.mkdirSync(BACKUP, { recursive: true });
fs.rmSync(partial, { recursive: true, force: true });
fs.mkdirSync(partial);

// 1. Banco: cópia consistente mesmo com gravações acontecendo (API de backup do SQLite).
const db = new Database(path.join(DATA, 'leitor.db'), { fileMustExist: true });
await db.backup(path.join(partial, 'leitor.db'));
db.close();

// 2. Arquivos (PDFs e anexos) e o APK, se houver.
const previous = snapshots().pop();
const files = copyTree(path.join(DATA, 'files'), path.join(partial, 'files'), previous && path.join(BACKUP, previous, 'files'));
copyTree(path.join(DATA, 'android'), path.join(partial, 'android'), null);

// 3. Confere antes de dar a cópia por concluída.
const report = verifySnapshot(partial, { Database, hashes: false });
fs.renameSync(partial, dest);

// 4. Mantém só as últimas cópias.
const all = snapshots();
for (const old of all.slice(0, Math.max(0, all.length - KEEP))) fs.rmSync(path.join(BACKUP, old), { recursive: true, force: true });

if (process.env.OWNER) execFileSync('chown', ['-R', process.env.OWNER, dest]);
// Rodando como root com o app parado, o SQLite pode ter criado estes arquivos: devolve ao dono dos dados.
if (process.env.DATA_OWNER) {
  for (const extra of ['leitor.db-wal', 'leitor.db-shm']) {
    const file = path.join(DATA, extra);
    if (fs.existsSync(file)) execFileSync('chown', [process.env.DATA_OWNER, file]);
  }
}

console.log(
  `Cópia criada: ${name} (${report.documents} PDFs, ${report.attachments} anexos; ` +
    `${files.copied} arquivos copiados, ${files.linked} reaproveitados da cópia anterior). ` +
    `Mantidas: ${Math.min(all.length, KEEP)}.`,
);
