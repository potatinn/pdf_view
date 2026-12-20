// Restaura uma cópia de segurança sobre a pasta de dados. O app precisa estar
// parado (scripts/restore.sh cuida disso). Antes de substituir, confere a cópia
// inteira, inclusive o conteúdo de cada arquivo; os dados atuais não são
// apagados, ficam numa pasta ".antes-da-restauracao-..." dentro dos dados.
//
// Variáveis: DATA (padrão /data), SNAPSHOT (pasta da cópia), OWNER (uid:gid dos
// dados restaurados, opcional), REQUIRE_BASE (de onde carregar o better-sqlite3).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { verifySnapshot } from './verify.mjs';

const Database = createRequire(process.env.REQUIRE_BASE ?? '/app/')('better-sqlite3');
const DATA = process.env.DATA ?? '/data';
const SNAPSHOT = process.env.SNAPSHOT;
if (!SNAPSHOT || !fs.existsSync(SNAPSHOT)) throw new Error(`Cópia não encontrada: ${SNAPSHOT}`);

console.log('Conferindo a cópia (banco e conteúdo de cada arquivo)…');
const report = verifySnapshot(SNAPSHOT, { Database, hashes: true });
console.log(`Cópia íntegra: ${report.documents} PDFs, ${report.attachments} anexos.`);

const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const aside = path.join(
  DATA,
  `.antes-da-restauracao-${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`,
);

fs.mkdirSync(DATA, { recursive: true });
const current = fs.readdirSync(DATA).filter((n) => !n.startsWith('.antes-da-restauracao-'));
if (current.length) {
  fs.mkdirSync(aside);
  for (const entry of current) fs.renameSync(path.join(DATA, entry), path.join(aside, entry));
}

fs.copyFileSync(path.join(SNAPSHOT, 'leitor.db'), path.join(DATA, 'leitor.db'));
for (const dir of ['files', 'android']) {
  const from = path.join(SNAPSHOT, dir);
  if (fs.existsSync(from)) fs.cpSync(from, path.join(DATA, dir), { recursive: true });
}
if (process.env.OWNER) {
  for (const entry of fs.readdirSync(DATA).filter((n) => !n.startsWith('.antes-da-restauracao-'))) {
    execFileSync('chown', ['-R', process.env.OWNER, path.join(DATA, entry)]);
  }
}

console.log(`Restaurado de ${path.basename(SNAPSHOT)}.`);
if (current.length) console.log(`Os dados anteriores ficaram em ${aside}.`);
