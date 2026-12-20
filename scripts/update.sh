#!/usr/bin/env bash
# Atualiza o app: cópia de segurança, código novo, imagem nova e reinício.
# Uso, na raiz do projeto: scripts/update.sh
set -euo pipefail
cd "$(dirname "$0")/.."

if docker volume inspect "${VOLUME:-leitor-pdf-dados}" > /dev/null 2>&1; then
  echo "== 1/4 Cópia de segurança"
  bash scripts/backup.sh
fi

echo "== 2/4 Código"
if [ -d .git ]; then
  git pull --ff-only
else
  echo "(não é um clone do Git: usando os arquivos desta pasta)"
fi

echo "== 3/4 Imagem"
docker compose build --pull

echo "== 4/4 Reinício"
docker compose up -d
for _ in $(seq 1 30); do
  status="$(docker inspect --format '{{.State.Health.Status}}' "$(docker compose ps -q leitor)" 2>/dev/null || true)"
  if [ "$status" = "healthy" ]; then
    docker image prune -f > /dev/null
    echo "Atualizado e funcionando."
    exit 0
  fi
  sleep 2
done
echo "O app não respondeu em 60 s. Veja: docker compose logs --tail 50 leitor" >&2
exit 1
