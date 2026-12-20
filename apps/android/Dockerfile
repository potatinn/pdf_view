# Compila o APK do mini app Android dentro de um contêiner (não precisa de Java
# nem do Android SDK na máquina). Uso, na raiz do projeto:
#   scripts/android-apk.sh
# ou diretamente:
#   docker build -f apps/android/Dockerfile -o apps/android/saida apps/android
FROM eclipse-temurin:17-jdk AS build

ARG GRADLE_VERSION=8.11.1
ARG CMDLINE_TOOLS=11076708
ENV ANDROID_HOME=/opt/android-sdk

RUN apt-get update && apt-get install -y --no-install-recommends unzip wget && rm -rf /var/lib/apt/lists/*
RUN wget -q "https://dl.google.com/android/repository/commandlinetools-linux-${CMDLINE_TOOLS}_latest.zip" -O /tmp/tools.zip \
 && mkdir -p "$ANDROID_HOME/cmdline-tools" && unzip -q /tmp/tools.zip -d "$ANDROID_HOME/cmdline-tools" \
 && mv "$ANDROID_HOME/cmdline-tools/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest" && rm /tmp/tools.zip
# Aceitar as licenças do Android SDK é exigido pelo Google para baixar a plataforma e as ferramentas de build.
RUN yes | "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" --licenses > /dev/null \
 && "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" "platforms;android-35" "build-tools;35.0.0" > /dev/null
RUN wget -q "https://services.gradle.org/distributions/gradle-${GRADLE_VERSION}-bin.zip" -O /tmp/gradle.zip \
 && unzip -q /tmp/gradle.zip -d /opt && rm /tmp/gradle.zip
ENV PATH="/opt/gradle-${GRADLE_VERSION}/bin:${PATH}"

WORKDIR /src
COPY . .
# Com a chave de assinatura (segredos do BuildKit), gera a versão final; sem ela, a de depuração.
RUN --mount=type=secret,id=keystore,required=false \
    --mount=type=secret,id=keystore_password,required=false \
    if [ -s /run/secrets/keystore ]; then \
      SIGNING_KEYSTORE=/run/secrets/keystore SIGNING_PASSWORD="$(cat /run/secrets/keystore_password)" \
        gradle --no-daemon assembleRelease && cp app/build/outputs/apk/release/app-release.apk /leitor-pdf.apk; \
    else \
      gradle --no-daemon assembleDebug && cp app/build/outputs/apk/debug/app-debug.apk /leitor-pdf.apk; \
    fi

FROM scratch
COPY --from=build /leitor-pdf.apk /
