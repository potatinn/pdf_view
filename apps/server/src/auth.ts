import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Config } from './config.ts';
import type { DB } from './db.ts';
import { HttpError } from './errors.ts';
import { hashPassword, verifyPassword } from './password.ts';

const COOKIE = 'leitor_sessao';
const DAY = 86_400_000;
const WINDOW = 15 * 60_000;
const MAX_PER_IP = 5;
// Mais alto que o limite por IP: freia um ataque distribuído sem deixar
// que um único aparelho bloqueie o dono da conta.
const MAX_PER_USER = 30;

export interface User {
  id: number;
  username: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: User | null;
  }
}

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

export class Auth {
  private db: DB;
  private config: Config;
  private dummyHash = hashPassword(randomBytes(16).toString('hex'));
  /** Código exigido para criar o primeiro usuário; nulo quando ele já existe. */
  setupCode: string | null = null;

  constructor(db: DB, config: Config) {
    this.db = db;
    this.config = config;
    if (!this.hasUser()) this.setupCode = String(randomInt(0, 1e8)).padStart(8, '0');
  }

  hasUser(): boolean {
    return this.db.prepare('SELECT 1 FROM users LIMIT 1').get() !== undefined;
  }

  private takeAttempt(key: string, max: number): void {
    const now = Date.now();
    this.db.prepare('DELETE FROM login_attempts WHERE at < ?').run(now - WINDOW);
    const { n, oldest } = this.db
      .prepare('SELECT count(*) n, min(at) oldest FROM login_attempts WHERE key = ?')
      .get(key) as { n: number; oldest: number | null };
    if (n >= max) {
      const minutes = Math.max(1, Math.ceil((oldest! + WINDOW - now) / 60_000));
      throw new HttpError(429, `Muitas tentativas. Tente de novo em ${minutes} min.`);
    }
    // Conta antes de verificar a senha, para que pedidos simultâneos não furem o limite.
    this.db.prepare('INSERT INTO login_attempts (key, at) VALUES (?, ?)').run(key, now);
  }

  private clearAttempts(...keys: string[]): void {
    for (const key of keys) this.db.prepare('DELETE FROM login_attempts WHERE key = ?').run(key);
  }

  async setup(ip: string, code: string, username: string, password: string): Promise<User> {
    if (!this.setupCode) throw new HttpError(409, 'O usuário já foi criado. Entre com seu login.');
    this.takeAttempt(`setup:${ip}`, MAX_PER_IP);
    const a = Buffer.from(sha256(code.trim()));
    const b = Buffer.from(sha256(this.setupCode));
    if (!timingSafeEqual(a, b)) throw new HttpError(403, 'Código incorreto. Confira o código nos logs do servidor.');
    const hash = await hashPassword(password);
    if (this.hasUser()) throw new HttpError(409, 'O usuário já foi criado. Entre com seu login.');
    const { lastInsertRowid } = this.db
      .prepare('INSERT INTO users (username, password_hash, created_at) VALUES (?, ?, ?)')
      .run(username, hash, Date.now());
    this.setupCode = null;
    this.clearAttempts(`setup:${ip}`);
    return { id: Number(lastInsertRowid), username };
  }

  async login(ip: string, username: string, password: string): Promise<User> {
    const ipKey = `ip:${ip}`;
    const userKey = `user:${username.toLowerCase()}`;
    this.takeAttempt(ipKey, MAX_PER_IP);
    this.takeAttempt(userKey, MAX_PER_USER);
    const row = this.db.prepare('SELECT id, username, password_hash FROM users WHERE username = ?').get(username) as
      | (User & { password_hash: string })
      | undefined;
    // Sempre calcula um hash, para o tempo de resposta não revelar se o usuário existe.
    const ok = await verifyPassword(password, row?.password_hash ?? (await this.dummyHash));
    if (!row || !ok) throw new HttpError(401, 'Usuário ou senha incorretos.');
    this.clearAttempts(ipKey, userKey);
    return { id: row.id, username: row.username };
  }

  createSession(request: FastifyRequest, reply: FastifyReply, user: User): void {
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    this.db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
    this.db
      .prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(sha256(token), user.id, now, now + this.config.sessionDays * DAY);
    this.setCookie(request, reply, token);
  }

  private setCookie(request: FastifyRequest, reply: FastifyReply, token: string): void {
    reply.setCookie(COOKIE, token, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: request.protocol === 'https',
      maxAge: this.config.sessionDays * 86_400,
    });
  }

  /** Identifica o usuário pelo cookie e renova a sessão quando ela já tem mais de um dia. */
  authenticate(request: FastifyRequest, reply: FastifyReply): User | null {
    const token = request.cookies[COOKIE];
    if (!token) return null;
    const now = Date.now();
    const row = this.db
      .prepare(
        `SELECT u.id, u.username, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(sha256(token), now) as (User & { expires_at: number }) | undefined;
    if (!row) return null;
    const fresh = now + this.config.sessionDays * DAY;
    if (fresh - row.expires_at > DAY) {
      this.db.prepare('UPDATE sessions SET expires_at = ? WHERE token_hash = ?').run(fresh, sha256(token));
      this.setCookie(request, reply, token);
    }
    return { id: row.id, username: row.username };
  }

  logout(request: FastifyRequest, reply: FastifyReply): void {
    const token = request.cookies[COOKIE];
    if (token) this.db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256(token));
    reply.clearCookie(COOKIE, { path: '/' });
  }

  async changePassword(request: FastifyRequest, user: User, current: string, next: string): Promise<void> {
    await this.login(request.ip, user.username, current);
    const hash = await hashPassword(next);
    const token = sha256(request.cookies[COOKIE] ?? '');
    this.db.transaction(() => {
      this.db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
      // Desconecta os outros aparelhos.
      this.db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?').run(user.id, token);
    })();
  }
}

const username = { type: 'string', minLength: 1, maxLength: 60, pattern: '^\\S(.*\\S)?$' };
const newPassword = { type: 'string', minLength: 8, maxLength: 200 };
const anyPassword = { type: 'string', minLength: 1, maxLength: 200 };
const body = (properties: Record<string, object>) => ({
  schema: { body: { type: 'object', required: Object.keys(properties), properties } },
});

export function publicAuthRoutes(app: FastifyInstance, auth: Auth, config: Config): void {
  app.get('/api/auth/state', async (request, reply) => ({
    needsSetup: !auth.hasUser(),
    maxUploadBytes: config.maxUploadBytes,
    user: auth.authenticate(request, reply),
  }));

  app.post<{ Body: { code: string; username: string; password: string } }>(
    '/api/auth/setup',
    body({ code: { type: 'string', maxLength: 20 }, username, password: newPassword }),
    async (request, reply) => {
      const { code, username, password } = request.body;
      const user = await auth.setup(request.ip, code, username, password);
      auth.createSession(request, reply, user);
      return { user };
    },
  );

  app.post<{ Body: { username: string; password: string } }>(
    '/api/auth/login',
    body({ username, password: anyPassword }),
    async (request, reply) => {
      const user = await auth.login(request.ip, request.body.username, request.body.password);
      auth.createSession(request, reply, user);
      return { user };
    },
  );
}

export function privateAuthRoutes(app: FastifyInstance, auth: Auth): void {
  app.post('/api/auth/logout', async (request, reply) => {
    auth.logout(request, reply);
    return { ok: true };
  });

  app.post<{ Body: { current: string; next: string } }>(
    '/api/auth/password',
    body({ current: anyPassword, next: newPassword }),
    async (request) => {
      await auth.changePassword(request, request.user!, request.body.current, request.body.next);
      return { ok: true };
    },
  );
}
