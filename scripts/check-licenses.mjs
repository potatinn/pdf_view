// Confere se todas as dependências que vão para o app (servidor e site) usam
// licenças livres permitidas. Uso: node scripts/check-licenses.mjs
// As dependências de desenvolvimento (ferramentas de build e teste) não são
// distribuídas e ficam de fora, exceto as que o build embute no site.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ALLOWED = new Set([
  'MIT',
  'MIT-0',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  '0BSD',
  'OFL-1.1',
  'BlueOak-1.0.0',
  'CC0-1.0',
  'CC-BY-4.0',
  'Unlicense',
  'Zlib',
  'Python-2.0',
]);

const root = path.resolve(import.meta.dirname, '..');
// Dentro de "npm run", usa o mesmo npm; fora dele, o do PATH.
const npmArgs = ['ls', '--omit=dev', '--all', '--json', '--workspaces'];
const [command, args] = process.env.npm_execpath?.endsWith('.js')
  ? [process.execPath, [process.env.npm_execpath, ...npmArgs]]
  : ['npm', npmArgs];
const tree = JSON.parse(
  execFileSync(command, args, {
    cwd: root,
    encoding: 'utf8',
    shell: command === 'npm' && process.platform === 'win32',
    maxBuffer: 64 * 1024 * 1024,
  }),
);

/** Aceita expressões SPDX simples: "MIT", "(MIT OR Apache-2.0)", "MIT AND Zlib". */
function allowed(expression) {
  const clean = expression.replace(/[()]/g, '').trim();
  if (clean.includes(' OR ')) return clean.split(' OR ').some((part) => allowed(part));
  if (clean.includes(' AND ')) return clean.split(' AND ').every((part) => allowed(part));
  return ALLOWED.has(clean);
}

function licenseOf(dir) {
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  if (typeof pkg.license === 'string') return pkg.license;
  if (pkg.license?.type) return pkg.license.type;
  if (Array.isArray(pkg.licenses)) return pkg.licenses.map((l) => l.type ?? l).join(' OR ');
  return 'SEM LICENÇA';
}

const workspaces = new Map(
  JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).workspaces.map((dir) => [
    JSON.parse(fs.readFileSync(path.join(root, dir, 'package.json'), 'utf8')).name,
    path.join(root, dir),
  ]),
);

const seen = new Map();
function walk(deps, parentDir) {
  for (const [name, info] of Object.entries(deps ?? {})) {
    if (info.missing || info.extraneous) continue;
    const key = `${name}@${info.version}`;
    if (seen.has(key)) continue;
    // Procura a pasta do pacote como o Node faz: subindo a partir de quem depende dele.
    let dir = parentDir;
    let found = null;
    while (!found) {
      const candidate = path.join(dir, 'node_modules', name);
      if (fs.existsSync(path.join(candidate, 'package.json'))) found = candidate;
      else if (dir === root || path.dirname(dir) === dir) break;
      else dir = path.dirname(dir);
    }
    if (!found) continue;
    seen.set(key, licenseOf(found));
    walk(info.dependencies, found);
  }
}

for (const [name, info] of Object.entries(tree.dependencies ?? {})) {
  // As pastas do workspace aparecem como dependências da raiz.
  const workspaceDir = workspaces.get(name);
  if (workspaceDir) walk(info.dependencies, workspaceDir);
  else walk({ [name]: info }, root);
}

const bad = [...seen].filter(([, license]) => !allowed(license));
console.log(`${seen.size} pacotes conferidos.`);
if (bad.length) {
  console.error('Licenças fora da lista permitida:');
  for (const [pkg, license] of bad) console.error(`  ${pkg}: ${license}`);
  process.exit(1);
}
console.log('Todas as licenças são permitidas.');
