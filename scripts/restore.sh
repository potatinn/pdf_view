#!/usr/bin/env bash
# Restaura uma cópia feita por scripts/backup.sh. Confere a cópia inteira antes
# de substituir qualquer coisa; os dados atuais ficam guardados numa pasta
# ".antes-da-restauracao-..." dentro do volume.
#
# Uso, na raiz do projeto:
#   scripts/restore.sh backups/leitor-20260101-033000
# Variáveis: VOLUME (padrão leitor-pdf-dados), IMAGE (padrão leitor-pdf).
set -euo pipefail
cd "$(dirname "$0")/.."

if [ $# -ne 1 ] || [ ! -f "$1/leitor.db" ]; then
  echo "Uso: scripts/restore.sh <pasta da cópia>  (a pasta contém leitor.db e files/)" >&2
  ls -1d backups/leitor-* 2>/dev/null | tail -n 5 | sed 's/^/  disponível: /' >&2 || true
  exit 1
fi
SNAP="$(cd "$1" && pwd)"
VOLUME="${VOLUME:-leitor-pdf-dados}"
IMAGE="${IMAGE:-leitor-pdf}"

echo "O app ficará fora do ar durante a restauração."
read -rp "Restaurar $(basename "$SNAP")? Digite SIM para continuar: " answer
[ "$answer" = "SIM" ] || { echo "Cancelado."; exit 1; }

docker compose stop leitor
# Volta a ligar o app no fim, mesmo se a conferência recusar a cópia.
trap 'docker compose start leitor > /dev/null && echo "App ligado de novo."' EXIT

docker run --rm --network none --user 0 \
  -v "$VOLUME:/data" -v "$SNAP:/restore:ro" -v "$PWD/scripts/lib:/scripts:ro" \
  -e SNAPSHOT=/restore -e OWNER=1000:1000 \
  --entrypoint node "$IMAGE" /scripts/restore.mjs

echo "Para apagar os dados antigos depois de conferir o app:"
echo "  docker run --rm -v $VOLUME:/data --entrypoint sh $IMAGE -c 'rm -rf /data/.antes-da-restauracao-*'"
