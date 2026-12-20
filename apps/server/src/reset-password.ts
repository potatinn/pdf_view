/** Troca a senha pelo terminal do servidor. Uso: node src/reset-password.ts <usuario> */
import { randomBytes } from 'node:crypto';
import { loadConfig } from './config.ts';
import { openDb } from './db.ts';
import { hashPassword } from './password.ts';

const db = openDb(loadConfig().dataDir);
const user = db.prepare('SELECT id, username FROM users WHERE username = ?').get(process.argv[2] ?? '') as
  | { id: number; username: string }
  | undefined;

if (!user) {
  const names = (db.prepare('SELECT username FROM users').all() as { username: string }[]).map((u) => u.username);
  console.error(`Uso: node src/reset-password.ts <usuario>\nUsuários: ${names.join(', ') || '(nenhum)'}`);
  process.exit(1);
}
const password = randomBytes(9).toString('base64url');
const hash = await hashPassword(password);
db.transaction(() => {
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
  db.prepare('DELETE FROM login_attempts').run();
})();
db.close();
console.log(`Nova senha de ${user.username}: ${password}\nEntre com ela e troque em Menu > Trocar senha.`);
