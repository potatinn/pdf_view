import { buildApp } from './app.ts';
import { loadConfig } from './config.ts';

const config = loadConfig();
const { app, auth } = await buildApp(config);

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  });
}

await app.listen({ host: config.host, port: config.port });
console.log(`Leitor PDF no ar na porta ${config.port}.`);
if (auth.setupCode) {
  const line = '='.repeat(52);
  console.log(
    `\n${line}\n  PRIMEIRO ACESSO: crie o usuário no navegador.\n  Código de criação: ${auth.setupCode}\n${line}\n`,
  );
}
