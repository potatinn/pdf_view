import path from 'node:path';

export interface Config {
  host: string;
  port: number;
  dataDir: string;
  webDir: string;
  maxUploadBytes: number;
  sessionDays: number;
  /** Dias na lixeira antes da exclusão definitiva. 0 = nunca excluir sozinho. */
  trashDays: number;
  /** Proxies cujos cabeçalhos X-Forwarded-* são aceitos. */
  trustProxy: string[];
}

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) throw new Error(`Valor inválido para ${name}: "${raw}"`);
  return value;
}

export function loadConfig(): Config {
  const root = path.resolve(import.meta.dirname, '../../..');
  return {
    host: process.env.HOST || '0.0.0.0',
    port: num('PORT', 8080),
    dataDir: path.resolve(process.env.DATA_DIR || path.join(root, 'data')),
    webDir: path.resolve(process.env.WEB_DIR || path.join(root, 'apps/web/dist')),
    maxUploadBytes: num('MAX_UPLOAD_MB', 500) * 1024 * 1024,
    sessionDays: num('SESSION_DAYS', 90),
    trashDays: num('TRASH_DAYS', 30),
    // Loopback e a faixa usada pelas redes do Docker: é de lá que chega o "tailscale serve".
    trustProxy: (process.env.TRUST_PROXY || '127.0.0.1,::1,172.16.0.0/12')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  };
}
