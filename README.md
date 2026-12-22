# Leitor PDF

Biblioteca e leitor de PDF que roda no seu próprio servidor. Gratuito, de código aberto (MIT), sem telemetria e sem serviços externos. Cada instalação atende um único usuário.

Recursos: biblioteca com pastas e lixeira, leitor com busca e miniaturas, anotações com caneta (com pressão), marca-texto, texto e anexos, salvamento automático com funcionamento offline, exportação em PDF padrão, app instalável (Android, Windows e Linux) que pode abrir os arquivos `.pdf` do aparelho, mini app Android e backup.

## Instalar

Você precisa de uma máquina com Ubuntu Server (x64 ou ARM64) e acesso a ela por SSH. Os comandos abaixo rodam nela.

### 1. Docker

```bash
sudo apt update && sudo apt install -y curl
curl -fsSL https://get.docker.com -o get-docker.sh
sudo sh get-docker.sh
sudo systemctl enable --now docker
```

### 2. Subir o app

**Com Git (mais simples):**

```bash
git clone https://github.com/potatinn/pdf_view.git ~/leitor-pdf && cd ~/leitor-pdf
cp .env.example .env        # opcional: ajuste porta, limites e lixeira
sudo docker compose up -d --build
```

**Pelo Portainer:** em *Stacks → Add stack*, escolha *Repository*, cole o endereço deste repositório, deixe o caminho do compose como `docker-compose.yml` e clique em *Deploy the stack*. O Portainer monta a imagem na própria VM. O código de criação do usuário aparece em *Containers → leitor-pdf-leitor-1 → Logs*.

**Sem Git:** copie o projeto para a VM. Por exemplo, a partir do computador onde ele está (Windows, Linux ou macOS):

```bash
tar --exclude=node_modules --exclude=dist --exclude=.git --exclude=data -czf leitor-pdf.tgz -C "PASTA-DO-PROJETO" .
scp leitor-pdf.tgz USUARIO@IP-DA-VM:~
```

Na VM, extraia o projeto e suba o app:

```bash
mkdir -p ~/leitor-pdf && tar -xzf ~/leitor-pdf.tgz -C ~/leitor-pdf && cd ~/leitor-pdf
```

Dentro da pasta `~/leitor-pdf`:

```bash
cp .env.example .env        # opcional: ajuste porta, limites e lixeira
sudo docker compose up -d --build
```

O app volta sozinho se cair ou se a VM reiniciar.

### 3. Criar o usuário

Na primeira execução, o servidor mostra um código de criação. Ele impede que outra pessoa da rede crie a conta antes de você.

```bash
sudo docker compose logs leitor
```

Abra o app no navegador, digite o código e escolha usuário e senha.

## Acessar

### Pela rede local

`http://IP-DA-VM:8080`. Para descobrir o IP, rode `hostname -I` na VM.

Esse endereço não é criptografado: use-o só em uma rede de confiança. Além disso, o navegador só permite instalar o app, usá-lo offline e abrir arquivos `.pdf` por ele em endereços HTTPS: para isso, use o Tailscale.

> O Docker abre a porta mesmo que o `ufw` esteja bloqueando. Para aceitar só o acesso pelo Tailscale, coloque `BIND_ADDRESS=127.0.0.1` no `.env` e rode `sudo docker compose up -d`.

### Pelo Tailscale (recomendado)

Funciona em casa e fora dela, com HTTPS. A VM e os aparelhos precisam estar na mesma conta do Tailscale.

1. No [painel do Tailscale](https://login.tailscale.com/admin/dns), ative **MagicDNS** e **HTTPS Certificates**.
2. Na VM:

   ```bash
   sudo tailscale serve --bg 8080
   ```

3. Abra o endereço mostrado, no formato `https://nome-da-vm.sua-rede.ts.net`.

A configuração continua valendo depois de reiniciar. Para desfazer, use `sudo tailscale serve reset`, que remove **todas** as configurações do `serve` nessa máquina.

> Ao ativar o HTTPS, o nome da máquina e o da sua rede Tailscale entram em registros públicos de certificados. O app não fica acessível por isso, mas prefira nomes que não identifiquem você.

## Usar o leitor

| Ação | Como |
|---|---|
| Zoom | Pinça, `Ctrl` + roda do mouse, `Ctrl` `+` / `-`, ou os botões |
| Ajustar à largura | Toque na porcentagem do zoom, ou `Ctrl` `0` |
| Buscar no texto | Lupa ou `Ctrl` `F`; `Enter` avança e `Shift` `Enter` volta |
| Ir para uma página | Toque no número da página e digite |

A última posição de leitura é compartilhada entre os aparelhos. Enviar um PDF que já existe não cria uma cópia.

## Anotar

| Ferramenta | Atalho | Uso |
|---|---|---|
| Ler | `L` | Rolar, selecionar e copiar texto |
| Caneta | `P` | Desenho livre; com stylus, a espessura acompanha a pressão |
| Marca-texto | `M` | Traço largo e translúcido |
| Borracha | `B` | Apaga o traço inteiro ou só a parte tocada (escolha na barra) |
| Texto | `T` | Toque na página e digite; `Esc` termina |
| Anexo | `A` | Toque num ponto da página e escolha um ou mais arquivos |
| Selecionar | `S` | Toque ou arraste para selecionar; arraste para mover; puxe as bolinhas para mudar a largura do texto; toque duas vezes num texto para editar; `Delete` exclui |

Para desfazer e refazer, use os botões da barra, `Ctrl` `Z` e `Ctrl` `Y`.

**Caneta stylus:** quando o app percebe uma caneta, o dedo passa a só rolar e ampliar, e toques enquanto a caneta encosta na tela são ignorados (palma da mão). Para desenhar também com o dedo, ligue **Dedo desenha**. O botão de borracha da caneta, quando existe, apaga.

**Salvamento:** cada alteração fica guardada no aparelho na hora e vai para o servidor cerca de 1 segundo depois. O indicador no topo mostra **Salvando…**, **Salvo** ou **Offline · N pendentes**. Sem conexão, as alterações esperam no aparelho e são enviadas quando a conexão volta, mesmo que o app tenha sido fechado. Só se perdem se os dados do navegador forem apagados antes disso.

Se dois aparelhos mudarem a mesma anotação, vale a última alteração que chegar ao servidor; a versão anterior fica guardada no histórico do banco. Se um aparelho excluir uma anotação que outro acabou de alterar, a alteração prevalece.

## Anexos

Com a ferramenta **Anexo**, toque no ponto da página e escolha um ou mais arquivos de qualquer tipo. No computador, também dá para arrastar arquivos direto para a página. Cada anexo vira um clipe nesse ponto.

- **Abrir o anexo:** toque no clipe. O painel mostra o nome e o tamanho, com prévia de imagens, áudios e vídeos, e tem os botões **Visualizar**, **Baixar** e **Excluir**. Excluir pode ser desfeito.
- **Visualizar sem baixar:** o arquivo abre em tela cheia dentro do app. Funciona com imagens (PNG, JPG, GIF, WebP, SVG…), PDF, Word (`.docx`), Excel (`.xlsx`), CSV, texto e código (`.txt`, `.md`, `.json`…), áudio e vídeo nos formatos que o navegador reproduz. Word e Excel aparecem de forma simplificada: o Excel mostra os valores, sem cores nem gráficos, e tabelas grandes mostram só as primeiras 1000 linhas. Arquivos sem extensão, como os recebidos pelo WhatsApp, são reconhecidos pelo conteúdo. Os outros tipos, como `.doc`, `.xls` e PowerPoint, só podem ser baixados.
- **Mover:** use **Selecionar** e arraste o clipe. Com ele selecionado, **Abrir anexo** aparece na barra.
- **Sem conexão:** o arquivo fica guardado no aparelho, o clipe ganha um ponto laranja e o envio acontece quando a conexão volta. Enquanto isso, o arquivo já pode ser visualizado nesse aparelho.
- **Segurança:** HTML aparece como texto, SVG como imagem e documentos do Word num quadro isolado, sem scripts. Nenhum anexo consegue executar código dentro do app.
- **Armazenamento:** os arquivos ficam no servidor, no mesmo volume dos PDFs, e o limite de tamanho é o mesmo (`MAX_UPLOAD_MB`). O arquivo de um clipe excluído é apagado do servidor 30 dias depois, prazo que permite desfazer e sincronizar aparelhos que estavam offline. Excluir um PDF de vez apaga também os anexos dele.

## Exportar PDF

No leitor, **⋮ → Exportar PDF** baixa uma cópia do documento com as anotações. O PDF guardado na biblioteca nunca muda.

- **Anotações editáveis (padrão PDF):** traços, textos e clipes viram anotações comuns do formato PDF (Ink, FreeText e FileAttachment). O Acrobat Reader, o Edge, o Firefox e outros leitores mostram e deixam mover ou apagar. Os textos levam as fontes Noto embutidas, e cada anexo vai dentro do próprio clipe.
- **Achatado:** o desenho passa a fazer parte da página e não pode mais ser editado. Os anexos vão para a lista de anexos do documento.
- **PDF com senha:** o app pede a senha e avisa que a cópia sai sem a senha e sem as restrições do original.

Um anexo que ainda não chegou ao servidor e não está neste aparelho fica de fora; o app avisa quando isso acontece.

## Instalar como app

Use o endereço HTTPS do Tailscale: pelo endereço `http://` o navegador não oferece a instalação.

| Sistema | Como instalar |
|---|---|
| Android (Chrome) | **⋮ → Adicionar à tela inicial → Instalar** |
| Windows (Edge ou Chrome) | Ícone de instalar na barra de endereço, ou **⋯ → Aplicativos → Instalar este site como aplicativo** |
| Linux (Chrome ou Chromium) | Ícone de instalar na barra de endereço, ou **⋮ → Transmitir, salvar e compartilhar → Instalar página como app** |

O app instalado abre em janela própria e funciona **sem conexão**: a biblioteca mostra a última lista vista, e os PDFs já abertos neste aparelho (até os 60 mais recentes) abrem e aceitam anotações, que são enviadas quando a conexão volta. O app pede ao navegador que não apague esses dados para liberar espaço. Quando o servidor recebe uma versão nova, o app mostra **Há uma versão nova do app → Atualizar**.

Ao sair da conta, as cópias offline da biblioteca e dos PDFs são apagadas do aparelho.

## Abrir arquivos .pdf no app

Um PDF aberto pelo aparelho é guardado na pasta **Recebidos** (criada na primeira vez) e abre no leitor. Se o mesmo arquivo já estiver na biblioteca, o app abre o que existe, sem duplicar, e o tira da lixeira se for preciso. Sem conexão, o arquivo espera no aparelho e é enviado quando a conexão volta.

### Windows

1. Instale o app pelo Edge ou pelo Chrome (veja acima).
2. Clique com o botão direito num PDF → **Abrir com → Escolher outro aplicativo → Leitor PDF**, marque **Sempre usar este aplicativo** e confirme. Na primeira vez, o navegador pergunta se o app pode abrir arquivos `.pdf`: escolha **Permitir**.

### Linux

1. Instale o app pelo Chrome ou pelo Chromium.
2. No gerenciador de arquivos, clique com o botão direito num PDF → **Abrir com outro aplicativo → Leitor PDF** e marque como padrão. Pelo terminal:

   ```bash
   ls ~/.local/share/applications/ | grep -i chrome     # procure o arquivo do Leitor PDF
   xdg-mime default NOME-DO-ARQUIVO.desktop application/pdf
   ```

### Navegador baixando os PDFs

Para que um PDF de um site chegue ao app, o navegador precisa baixá-lo em vez de abri-lo:

- **Chrome:** Configurações → Privacidade e segurança → Configurações do site → Configurações de conteúdo adicionais → Documentos PDF → **Fazer o download de PDFs**.
- **Edge:** Configurações → Cookies e permissões de site → Documentos PDF → ative **Sempre baixar arquivos PDF**.

Depois, abra o arquivo baixado: ele vai para o app padrão do sistema.

### Android

O app instalado pelo Chrome aparece em **Compartilhar** (por exemplo, num PDF do WhatsApp, do Gmail ou do gerenciador de arquivos). O Android não deixa um app instalado pelo navegador virar o app padrão de PDF; para isso existe o mini app Android, a seguir.

## App Android

Um app pequeno que só recebe PDFs: ao tocar num PDF, ele o envia ao servidor (para **Recebidos**, sem duplicar) e abre o documento no navegador, ou no app instalado. Sem conexão, guarda o arquivo e envia sozinho quando a conexão volta, avisando por notificação.

### Baixar pronto

**[Baixar o APK](https://github.com/potatinn/pdf_view/raw/main/apk/leitor-pdf.apk)** (`apk/leitor-pdf.apk`, Android 8 ou mais novo). É uma versão de depuração, compilada pelo GitHub Actions a partir deste código. Ela serve para usar, mas uma versão futura pode exigir desinstalar esta e parear de novo. Para ter atualizações que instalam por cima, gere o APK com a sua própria chave, como abaixo.

### Gerar o APK

Na VM, dentro da pasta do projeto (o build roda num contêiner; não precisa instalar Java nem Android SDK):

```bash
sudo bash scripts/android-apk.sh --criar-chave   # só na primeira vez
sudo bash scripts/android-apk.sh
```

A chave de assinatura fica em `android-chave/`. **Guarde essa pasta com os backups:** sem ela, as versões novas do app não instalam por cima da atual (seria preciso desinstalar e parear de novo). Sem chave, o script gera uma versão de depuração, que serve para testar.

Com o app rodando, o APK fica disponível no site: menu da conta → **App Android → Baixar o app (APK)**. Outra opção é o workflow **App Android** do GitHub Actions, que gera o APK como artefato (assinado se os segredos `ANDROID_KEYSTORE_BASE64` e `ANDROID_KEYSTORE_PASSWORD` existirem).

### Instalar e parear

1. No celular, baixe o APK pelo link acima ou, se você o gerou na VM, pelo site: menu da conta → **App Android**. Ao abrir o arquivo, o Android pede para permitir a instalação de apps desta origem.
2. No site, abra o menu da conta → **App Android**, toque em **Parear novo aparelho**, dê um nome e toque em **Parear este celular**: o app abre já pareado. Outra opção é digitar no app o endereço do servidor e o código mostrado.
3. Toque num PDF em qualquer lugar (gerenciador de arquivos, downloads, anexos de e-mail) → **Leitor PDF → Sempre**.

Se outro app já for o padrão, o Android não pergunta: em Configurações → Apps → *app que abre PDFs hoje* → **Abrir por padrão → Limpar padrões**, e toque num PDF de novo. No Chrome do Android, se o PDF abrir dentro do navegador, use **⋮ → Abrir com**.

Cada aparelho tem um código próprio, que só permite enviar PDFs (não lê a biblioteca). O site lista os aparelhos pareados, com a data do último envio, e permite **revogar** cada um. O servidor guarda só o hash do código.

## Backup, restauração e atualização

Os scripts rodam na VM, dentro da pasta do projeto.

### Cópia de segurança

```bash
sudo bash scripts/backup.sh                      # cópias em ./backups
sudo bash scripts/backup.sh /mnt/hd-externo/leitor
```

Funciona com o app rodando: primeiro copia o banco (de forma consistente, pela API de backup do SQLite), depois os PDFs e anexos, e confere a cópia. Cada cópia é uma pasta `leitor-AAAAMMDD-HHMMSS` com `leitor.db`, `files/` e o APK, se houver. Ficam as últimas 7 (mude com `KEEP=14`). Os arquivos que não mudaram desde a cópia anterior viram links e não ocupam espaço de novo.

Guarde cópias **fora da VM** (outro disco ou outra máquina): uma cópia no mesmo disco não protege contra a perda do disco.

Para agendar, veja `scripts/cron.example` (use `sudo crontab -e`).

### Restaurar

```bash
sudo bash scripts/restore.sh backups/leitor-20260101-033000
```

O script pede confirmação, para o app, confere a cópia inteira (o banco e o conteúdo de cada arquivo) e só então restaura. Se a conferência falhar, nada é alterado. Os dados que existiam ficam guardados numa pasta `.antes-da-restauracao-…` dentro do volume; o script mostra como apagá-la depois de conferir o app.

### Atualizar

```bash
sudo bash scripts/update.sh
```

Faz uma cópia de segurança, baixa o código novo (se a pasta for um clone do Git), reconstrói a imagem e reinicia o app, conferindo se ele voltou a responder.

## Manutenção

```bash
sudo docker compose logs -f leitor      # acompanhar os logs
sudo docker compose restart leitor      # reiniciar
sudo docker compose up -d --build       # aplicar uma versão nova do código

# Esqueci a senha: gera uma nova e desconecta todos os aparelhos
sudo docker compose exec leitor node apps/server/src/reset-password.ts SEU_USUARIO
```

Os dados ficam no volume `leitor-pdf-dados`. **Nunca** rode `docker compose down -v`: o `-v` apaga o volume com todos os PDFs.

## Desenvolvimento

Requer Node.js 24 ou mais novo.

```bash
npm install
npm run dev:server     # API em http://localhost:8080
npm run dev:web        # site em http://localhost:5173
npm test               # testes de unidade (servidor e site)
npm run test:e2e       # testes no navegador
npm run typecheck
npm run check:licenses # confere as licenças das dependências
```

O CI do GitHub (`.github/workflows`) roda os testes, a checagem de licenças, o gitleaks (procura senhas e chaves no histórico) e o build da imagem Docker. Outro workflow gera o APK do app Android.

Os ícones PNG do app saem de `apps/web/public/icon.svg`: depois de mudar o desenho, rode `node apps/web/scripts/gerar-icones.mjs`.

Os testes no navegador usam o Chromium do Playwright (`npx playwright install chromium`). Para usar o Chrome já instalado, defina `PW_CHANNEL=chrome`.

| Pasta | Conteúdo |
|---|---|
| `apps/server` | API em Fastify, SQLite e armazenamento dos arquivos |
| `apps/web` | Interface em React, leitor com PDF.js, exportação e service worker |
| `apps/android` | Mini app Android (Kotlin) que envia PDFs ao servidor |
| `scripts` | Backup, restauração, atualização, APK e checagem de licenças |
| `e2e` | Testes no navegador |
| `docs/CHECKLIST.md` | Testes manuais |

## Licença

[MIT](LICENSE). As dependências usam licenças livres.
