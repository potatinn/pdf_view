# Checklist de testes manuais

## Etapa 1: base

### Servidor
- [ ] `sudo docker compose up -d --build` termina sem erro
- [ ] `sudo docker compose ps` mostra o serviço como `healthy`
- [ ] O código de criação aparece nos logs e permite criar o usuário
- [ ] Depois de `sudo reboot`, o app volta sozinho, com os PDFs e sem pedir login de novo
- [ ] O app abre por `http://IP-DA-VM:8080` e pelo endereço `https://….ts.net`

### Login
- [ ] Senha errada mostra o erro; na 6ª tentativa seguida aparece o aviso de espera

### Biblioteca
- [ ] Enviar pelo botão e arrastando um ou vários PDFs
- [ ] Enviar o mesmo PDF de novo avisa que ele já existe
- [ ] Criar, renomear, mover e excluir pastas
- [ ] Renomear, mover e mandar um PDF para a lixeira; desfazer; restaurar
- [ ] Buscar com e sem acento

### Leitor (repetir no computador, no celular e no tablet)
- [ ] Um PDF grande (mais de 200 páginas) rola sem travar
- [ ] Zoom com pinça, com `Ctrl` + roda e pelos botões
- [ ] Miniaturas abrem e levam à página certa
- [ ] Busca encontra texto, mostra a contagem e navega entre os resultados
- [ ] Ler até uma página, fechar e abrir em outro aparelho: volta ao mesmo ponto

## Etapa 2: anotações

### Caneta e marca-texto (tablet com stylus)
- [ ] O traço aparece sem atraso perceptível e fica mais grosso com mais pressão
- [ ] A palma da mão apoiada na tela enquanto escreve não risca nem rola
- [ ] Com a caneta detectada, um dedo rola a página e dois dedos ampliam
- [ ] Com **Dedo desenha** ligado, o dedo risca
- [ ] O botão de borracha da caneta, se houver, apaga
- [ ] Mudar cor e espessura vale para os próximos traços
- [ ] O marca-texto deixa o texto do PDF legível por baixo

### Borracha
- [ ] **Traço inteiro** some com o traço todo ao encostar
- [ ] **Só a parte tocada** corta o traço e mantém os dois lados
- [ ] Uma passada inteira volta com um único **Desfazer**

### Texto
- [ ] Tocar e digitar cria a caixa; tocar e sair sem digitar não cria nada
- [ ] Editar com toque duplo; mudar fonte, tamanho e cor; mover; mudar a largura pelas bolinhas
- [ ] Acentos e quebras de linha aparecem certos

### Seleção, desfazer e refazer
- [ ] Arrastar uma área seleciona vários itens; **Excluir** e a tecla `Delete` funcionam
- [ ] Botões e `Ctrl` `Z` / `Ctrl` `Y` desfazem e refazem traço, borracha, texto e movimento

### Salvamento automático
- [ ] O indicador passa de **Salvando…** para **Salvo** cerca de 1 s depois de parar
- [ ] Recarregar a página mantém tudo, no lugar certo e em qualquer zoom
- [ ] Desligar o Wi-Fi e anotar: aparece **Offline · N pendentes**
- [ ] Religar: volta a **Salvo** sozinho, sem recarregar
- [ ] Anotar offline, fechar o app, religar a rede e reabrir: nada se perdeu
- [ ] Anotar num aparelho e abrir o mesmo PDF em outro: as anotações aparecem (em até 30 s, ou ao voltar ao app)

## Etapa 3: anexos

- [ ] Com **Anexo**, tocar num ponto e escolher um arquivo: o clipe aparece exatamente ali
- [ ] Anexar de uma vez uma imagem, um PDF, uma planilha e um áudio
- [ ] No celular, a escolha de arquivo oferece câmera, galeria e arquivos
- [ ] Tocar no clipe abre o painel; imagem e áudio aparecem na prévia
- [ ] **Visualizar** mostra em tela cheia, sem baixar: imagem, PDF, Word (`.docx`), Excel (`.xlsx`), CSV, texto, áudio e vídeo; **Baixar** salva com o nome original
- [ ] Um `.zip` ou um `.doc` antigo só oferece **Baixar**
- [ ] Mover o clipe com **Selecionar**; excluir e desfazer
- [ ] No computador, arrastar um arquivo para a página cria o clipe no ponto solto
- [ ] Offline: anexar mostra o ponto laranja e o arquivo abre no próprio aparelho; ao reconectar, o ponto some
- [ ] Anexar num aparelho e abrir o arquivo em outro
- [ ] Recarregar a página e reiniciar a VM: os anexos continuam lá

## Etapa 4: exportação, app instalável, abrir .pdf, backup

### Exportar PDF

- [ ] Anotar (caneta, marca-texto, texto com acentos, anexo) e usar **⋮ → Exportar PDF → Anotações editáveis**
- [ ] Abrir a cópia no Acrobat Reader, no Edge ou no Firefox: traços, textos e clipe aparecem no lugar; o anexo abre pelo clipe
- [ ] No Acrobat, as anotações aparecem na lista de comentários e dá para movê-las ou apagá-las
- [ ] Exportar **Achatado**: o desenho fica fixo na página e o anexo aparece na lista de anexos do documento
- [ ] **Baixar original** continua devolvendo o PDF sem anotações (o original não muda)
- [ ] PDF com senha: a exportação pede a senha e avisa que a cópia sai sem ela

### App instalado e offline (pelo endereço HTTPS do Tailscale)

- [ ] Android (Chrome): **⋮ → Adicionar à tela inicial → Instalar**; o ícone aparece e o app abre sem barra do navegador
- [ ] Windows (Edge ou Chrome): ícone de instalar na barra de endereço; o app aparece no menu Iniciar
- [ ] Linux (Chrome ou Chromium): **⋮ → Transmitir, salvar e compartilhar → Instalar página como app**
- [ ] Abrir alguns PDFs, ligar o modo avião e abrir o app: a biblioteca aparece e os PDFs já abertos abrem e aceitam anotações
- [ ] Religar a rede: as anotações feitas offline são enviadas
- [ ] Depois de atualizar o servidor, o app mostra **Há uma versão nova do app → Atualizar**

### Abrir .pdf por padrão

- [ ] Windows: clicar com o botão direito num PDF → **Abrir com → Leitor PDF**; ele aparece na pasta **Recebidos** e abre
- [ ] Abrir de novo o mesmo arquivo: abre o documento existente, sem duplicar (e o tira da lixeira, se estiver lá)
- [ ] Linux: definir o Leitor PDF como aplicativo padrão para PDF no gerenciador de arquivos e abrir um PDF
- [ ] Chrome/Edge configurados para baixar PDFs: o PDF baixado abre no app pelo sistema
- [ ] Android, app instalado: num PDF do WhatsApp ou do Gmail, **Compartilhar → Leitor PDF** abre o documento

### App Android (APK)

- [ ] Gerar o APK (`bash scripts/android-apk.sh`) e baixar pelo menu da conta → **App Android → Baixar o app (APK)**
- [ ] Parear pelo link **Parear este celular** (aberto no próprio celular) e também digitando endereço e código
- [ ] Tocar num PDF no gerenciador de arquivos → **Leitor PDF → Sempre**: o PDF abre no navegador já na biblioteca
- [ ] Sem conexão: o app avisa que vai enviar depois; ao reconectar chega a notificação **Guardado na biblioteca**
- [ ] Revogar o aparelho no site: o próximo envio avisa que é preciso parear de novo

### Backup e atualização

- [ ] `sudo bash scripts/backup.sh` cria uma pasta em `backups/` com `leitor.db` e `files/`
- [ ] Rodar várias vezes: só ficam as últimas 7 cópias (ou `KEEP`)
- [ ] `sudo bash scripts/restore.sh backups/leitor-…`: pede confirmação, confere a cópia, restaura e religa o app
- [ ] Depois da restauração, os PDFs, as anotações e os anexos da data da cópia estão lá
- [ ] `sudo bash scripts/update.sh` faz uma cópia, atualiza e o app volta funcionando
- [ ] Agendar com o `scripts/cron.example` e conferir no dia seguinte a cópia nova
