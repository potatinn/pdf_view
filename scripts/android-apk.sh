#!/usr/bin/env bash
# Gera o APK do mini app Android num contêiner e o deixa disponível para
# download no site (menu da conta → App Android).
#
# Uso, na raiz do projeto:
#   scripts/android-apk.sh --criar-chave   # só na primeira vez: cria a chave de assinatura
#   scripts/android-apk.sh                 # gera o APK (assinado, se a chave existir)
#
# Guarde a pasta da chave (android-chave/) junto com os backups: sem ela, as
# próximas versões do app não instalam por cima da atual.
set -euo pipefail
cd "$(dirname "$0")/.."

KEYDIR="${ANDROID_KEY_DIR:-android-chave}"

if [ "${1:-}" = "--criar-chave" ]; then
  if [ -f "$KEYDIR/leitor.jks" ]; then
    echo "Já existe uma chave em $KEYDIR/. Apague-a antes se quiser outra." >&2
    exit 1
  fi
  mkdir -p "$KEYDIR"
  chmod 700 "$KEYDIR"
  read -rsp "Crie uma senha para a chave (mínimo 6 caracteres): " PASS
  echo
  printf '%s' "$PASS" > "$KEYDIR/senha"
  chmod 600 "$KEYDIR/senha"
  docker run --rm --user "$(id -u):$(id -g)" -v "$PWD/$KEYDIR:/chave" eclipse-temurin:17-jdk \
    keytool -genkeypair -keystore /chave/leitor.jks -alias leitor -keyalg RSA -keysize 4096 -validity 10000 \
    -storepass:file /chave/senha -keypass:file /chave/senha -dname "CN=Leitor PDF"
  echo "Chave criada em $KEYDIR/."
fi

secrets=()
if [ -f "$KEYDIR/leitor.jks" ]; then
  secrets=(--secret "id=keystore,src=$KEYDIR/leitor.jks" --secret "id=keystore_password,src=$KEYDIR/senha")
  echo "Gerando o APK assinado…"
else
  echo "Sem chave em $KEYDIR/: gerando o APK de depuração (veja --criar-chave)."
fi

DOCKER_BUILDKIT=1 docker build ${secrets[@]+"${secrets[@]}"} -f apps/android/Dockerfile -o apps/android/saida apps/android
echo "APK: apps/android/saida/leitor-pdf.apk"

# Se o app estiver rodando, publica o APK para download no site.
if docker compose ps --status running --quiet leitor 2>/dev/null | grep -q .; then
  docker compose exec -T leitor mkdir -p /data/android
  docker compose cp apps/android/saida/leitor-pdf.apk leitor:/data/android/leitor-pdf.apk
  echo "Disponível no site: menu da conta → App Android → Baixar o app (APK)."
fi
