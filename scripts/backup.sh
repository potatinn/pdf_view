#!/usr/bin/env bash
# Cópia de segurança com o app rodando: primeiro o banco (cópia consistente pela
# API de backup do SQLite), depois os PDFs e anexos. Mantém as últimas N cópias;
# arquivos que não mudaram viram links para a cópia anterior e não ocupam espaço.
#
# Uso, na raiz do projeto:
#   scripts/backup.sh [pasta-de-destino]     (padrão: ./backups)
# Variáveis: KEEP (cópias mantidas, padrão 7), VOLUME (padrão leitor-pdf-dados),
#            IMAGE (padrão leitor-pdf).
set -euo pipefail
cd "$(dirname "$0")/.."

DEST="${1:-${BACKUP_DIR:-backups}}"
KEEP="${KEEP:-7}"
VOLUME="${VOLUME:-leitor-pdf-dados}"
IMAGE="${IMAGE:-leitor-pdf}"
TIMEZONE="${TZ:-$(cat /etc/timezone 2>/dev/null || echo UTC)}"

if ! docker volume inspect "$VOLUME" > /dev/null 2>&1; then
  echo "Volume $VOLUME não encontrado. O app já foi iniciado com 'docker compose up -d'?" >&2
  exit 1
fi
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd)"

# Contêiner temporário da mesma imagem: lê os dados sem parar o app.
docker run --rm --network none --user 0 \
  -v "$VOLUME:/data" -v "$DEST:/backup" -v "$PWD/scripts/lib:/scripts:ro" \
  -e KEEP="$KEEP" -e OWNER="$(id -u):$(id -g)" -e DATA_OWNER=1000:1000 -e TZ="$TIMEZONE" \
  --entrypoint node "$IMAGE" /scripts/backup.mjs
echo "Cópias em $DEST"
