# Operação: instalar, configurar e publicar

Guia prático do projeto. A visão geral está no [README](../README.md) e a arquitetura em [`ARCHITECTURE.md`](ARCHITECTURE.md).

## Requisitos

Node 22+, pnpm 10, Docker com Compose. (Python 3.12 e `uv` só a partir da etapa do agente.)

## Como subir

```bash
cp .env.example .env              # ajuste portas e segredos se necessário
pnpm install
docker compose up -d postgres redis
pnpm --filter api db:migrate      # extensões, tabelas e constraint de exclusão
pnpm --filter api db:seed         # Clínica Demo Sorriso (idempotente)
pnpm --filter api dev             # API em http://localhost:3000
```

- Saúde: `GET http://localhost:3000/health`
- Documentação OpenAPI: `http://localhost:3000/docs`
- Testes e tipos: `pnpm --filter api test` e `pnpm --filter api typecheck`
- Nova migração após mudar o schema: `pnpm --filter api db:generate`

Se alguma porta do host estiver ocupada, altere `POSTGRES_PORT`, `REDIS_PORT` ou `API_PORT` no `.env` e mantenha `DATABASE_URL`/`REDIS_URL` coerentes com elas.

Para rodar tudo em containers, veja "Rodando tudo em containers" abaixo.

## Credencial de desenvolvimento (painel)

Criada pelo seed, apenas para uso local:

- E-mail: `admin@demosorriso.com.br`
- Senha: `demo1234`

Troque antes de qualquer deploy.

### Login do painel e handoff

- A API expõe as rotas `/painel/*` (OpenAPI em `/docs`). `POST /painel/login` com `{ "email", "senha" }` (as credenciais acima) devolve o cookie de sessão `sessao` (httpOnly, 12 h); as demais rotas exigem esse cookie. Exemplo: `curl -c cj -X POST localhost:3000/painel/login -H 'content-type: application/json' -d '{"email":"admin@demosorriso.com.br","senha":"demo1234"}'` e depois `curl -b cj localhost:3000/painel/conversas`.
- `SESSAO_SEGREDO` assina o cookie: **obrigatório** (32+ caracteres, ex.: `openssl rand -hex 32`) com `NODE_ENV=production` (os containers do compose); em desenvolvimento, se vazio, a API gera um segredo aleatório a cada boot e avisa no log (as sessões caem ao reiniciar). O painel fala com a API pelo mesmo domínio, via proxy do Next, por isso não há CORS.
- Handoff: o agente chama `POST /internal/handoff` (tool `transferir_humano`) e a conversa passa para o modo humano; a recepção também pode "Assumir" e "Devolver ao bot" pelo painel. Em modo humano o bot não responde. O tempo real do painel usa SSE (`GET /painel/eventos`) com barramento em processo: vale para uma única instância da API. Detalhes em `docs/ARCHITECTURE.md`.

## Simulador (demo sem a Meta)

Com a API no ar, abra `http://localhost:3000/simulador`: é um chat com aparência de WhatsApp que conversa com a API pelo `SimuladorProvider`, passando pelo mesmo serviço de recebimento do webhook.

- Informe um telefone (e, se quiser, um nome) e envie mensagens como paciente. O telefone é a chave da conversa; trocar o número abre outra conversa.
- O histórico é atualizado a cada ~1,5 s. Cada mensagem mostra o autor (paciente, bot ou recepção) e `✓` (recebida) / `✓✓` (processada pelo agente).
- O bot só responde quando o worker (`agent/`) está rodando. Para testar sem ele, use a API interna:

```bash
curl -s -X POST localhost:3000/simulador/mensagens -H 'content-type: application/json' \
  -d '{"telefone":"5511999990001","nome":"Maria","texto":"Oi!"}'
# -> { conversaId, mensagemId, enfileirada }
curl -s -H "Authorization: Bearer $INTERNAL_TOKEN" "localhost:3000/internal/conversas/<conversaId>/pendentes?jobId=teste"
curl -s -X POST localhost:3000/internal/mensagens -H "Authorization: Bearer $INTERNAL_TOKEN" -H 'content-type: application/json' \
  -d '{"conversaId":"<conversaId>","conteudo":"Olá!","ateMensagemId":"<mensagemId>"}'
```

Variáveis da fila: `FILA_NOME` (padrão `conversas`), `DEBOUNCE_MS` (padrão 3000) e `TRAVA_TTL_MS` (lock por conversa, padrão 120000). Os testes de integração usam Postgres e Redis reais do compose (com seed aplicado) e uma fila própria de teste.

## WhatsApp real (Cloud API da Meta)

1. Em <https://developers.facebook.com/apps>, crie um app do tipo **Business** (ou "Outro" > "Business").
2. No app, adicione o produto **WhatsApp**. Em *WhatsApp > Configuração da API* a Meta cria um **número de teste** e mostra o `Phone number ID` (vai em `WHATSAPP_PHONE_NUMBER_ID`).
3. Em *Enviar e receber mensagens*, cadastre seu número em **Para** (destinatários) e confirme o código recebido. O número de teste fala com no máximo 5 destinatários.
4. **Token permanente:** o token da tela expira em 24 h. Em *Business Settings > Usuários > Usuários do sistema* crie um System User (Admin), atribua o app e a conta do WhatsApp Business com controle total, e gere um token com as permissões `whatsapp_business_messaging` e `whatsapp_business_management` (validade "Nunca"). Coloque em `WHATSAPP_TOKEN`.
5. **App Secret:** em *Configurações do app > Básico > Chave secreta do app* e coloque em `WHATSAPP_APP_SECRET` (usado para validar `X-Hub-Signature-256`).
6. Defina um `WHATSAPP_VERIFY_TOKEN` qualquer (você o informa também na Meta). Reinicie a API.
7. Exponha a API local: `cloudflared tunnel --url http://localhost:3000` (anote a URL `https://...trycloudflare.com`).
8. Em *WhatsApp > Configuração*, clique em **Editar** no webhook: URL de callback `https://<tunel>/webhook` e o mesmo verify token. A Meta chama `GET /webhook` para verificar.
9. Em *Campos do webhook*, **assine o campo `messages`**.
10. Mande uma mensagem do seu WhatsApp para o número de teste; ela deve aparecer em `mensagens` com `provider = cloud`.

Observações: respostas livres só são enviadas dentro de 24 h da última mensagem do paciente (fora disso a API apenas registra e avisa no log; só template é permitido). Mensagens de áudio/imagem viram um texto marcador, por exemplo `[mensagem de áudio não suportada]`. A URL do `cloudflared` muda a cada execução; atualize o webhook na Meta.

## Base de conhecimento (RAG)

A busca semântica usa embeddings locais (`Xenova/multilingual-e5-small`, sem chave externa). Depois do seed, gere os embeddings:

```bash
pnpm --filter api db:indexar   # baixa o modelo na 1a vez (~130 MB em api/.cache/modelos) e indexa FAQ + procedimentos
```

É idempotente: só reindexa o que mudou. O `db:seed` só insere os documentos do FAQ que ainda não existem (nunca sobrescreve os existentes), então não desfaz edições feitas pelo painel; salvar um documento no painel o reindexa na hora. Os procedimentos (preço, duração, orientações) são espelhados em documentos `Procedimento: <nome>` a partir da tabela `procedimentos`; edite lá, não no FAQ. Variáveis: `EMBEDDINGS_MODELO`, `EMBEDDINGS_DTYPE` (`q8` padrão, `fp32` para precisão total) e `EMBEDDINGS_CACHE_DIR`. Teste: `POST /internal/conhecimento/buscar` com `{ "clinicaId": "...", "pergunta": "quanto custa a limpeza?" }`.

## Confirmação D-1 e indicadores

Todo dia às `CONFIRMACAO_HORA` (padrão 18h, no fuso da clínica) a API envia a confirmação das consultas **de amanhã** com status `agendada` que ainda não receberam (job agendado do BullMQ na fila `CONFIRMACAO_FILA_NOME`, worker dentro da API; `CONFIRMACAO_ATIVA=false` desliga). O envio nunca duplica, nem com duas instâncias da API no mesmo banco (reserva atômica no Postgres). Consulta marcada depois dessa hora para o dia seguinte não recebe confirmação automática.

- **Disparar na demo:** logado como `admin`, `POST /painel/confirmacoes/enviar` (corpo opcional `{ "data": "YYYY-MM-DD" }`, padrão amanhã): `curl -b cj -X POST localhost:3000/painel/confirmacoes/enviar -H 'content-type: application/json' -d '{}'` (cookie `cj` do login acima). Responde `{ data, enviadas, ignoradas, falhas }`.
- **Simulador:** a confirmação aparece no chat do paciente (`/simulador`) como mensagem do bot com os botões **Confirmar** e **Remarcar**; clicar chama `POST /simulador/mensagens` com `{ telefone, botaoId }`. Confirmar muda a consulta para `confirmada` sem chamar o agente; Remarcar registra o pedido e o agente conduz a remarcação.
- **Indicadores:** `GET /painel/indicadores?dias=7|30|90` (agendamentos, confirmações, conversas transferidas e perguntas mais frequentes). Os agendamentos hoje vêm todos do bot.
- **Template da Cloud API** (necessário só para o provider `cloud`; o app da Meta ainda precisa ser criado). Em *WhatsApp Manager > Modelos de mensagem*, crie um modelo da categoria **Utilidade**, idioma **Português (BR)**, com o nome igual a `WHATSAPP_TEMPLATE_CONFIRMACAO` (padrão `confirmacao_consulta`):
  - Corpo: `Olá, {{1}}! Lembrete da sua consulta de {{2}} em {{3}}, com {{4}}. Você confirma a sua presença?` (variáveis: 1 nome do paciente, 2 procedimento, 3 data e hora, ex. "terça-feira, 13/10 às 09:00", 4 profissional).
  - Botões do tipo **Resposta rápida**, nesta ordem: `Confirmar` e `Remarcar`. A API envia o payload de cada botão como `confirmar:<id da consulta>` e `remarcar:<id da consulta>`, e o webhook trata `type: button` (`button.payload`) e `type: interactive` (`button_reply.id`).
  - Depois de aprovado o modelo pode ser enviado fora da janela de 24h. O formato do payload foi testado só contra um `fetch` falso, não contra a Meta.

## Agenda e Google Agenda (espelho)

As regras de horário, agendamento, remarcação e cancelamento ficam na API (`/internal/horarios/buscar`, `/internal/consultas...`; veja `docs/ARCHITECTURE.md`). Variáveis: `AGENDA_ANTECEDENCIA_MIN` (120), `AGENDA_GRADE_MIN` (30), `AGENDA_DIAS_BUSCA` (14).

O espelho no Google Agenda é opcional:

1. No Google Cloud, crie uma conta de serviço, ative a Google Calendar API e gere uma chave JSON. **Esse arquivo é um segredo**: guarde-o fora do repositório (o `.gitignore` bloqueia padrões comuns como `clinica-case-*.json`, `google*.json`, `secrets/`).
2. No Google Agenda, compartilhe a agenda com o `client_email` da conta de serviço com a permissão "Fazer alterações em eventos".
3. No `.env`: `GOOGLE_CREDENCIAIS_ARQUIVO` (caminho do JSON) e `GOOGLE_CALENDARIO_ID` (id da agenda do primeiro profissional do seed, Dra. Helena Duarte; os outros ficam sem espelho). Rode `pnpm --filter api db:seed` para gravar o `calendario_id`.
4. Em containers: `GOOGLE_CREDENCIAIS_HOST=<caminho do JSON> docker compose -f docker-compose.yml -f docker-compose.google.yml --profile app up -d` (monta o arquivo somente leitura).

Sem credenciais nada é espelhado e o agendamento funciona normalmente; ao configurá-las depois, o varrimento sincroniza o que ficou pendente. Atenção: o seed passa a gravar `procedimentos.especialidade_exigida` (quem atende o quê) a cada execução.

## Painel da recepção (Next.js)

Conversas com handoff e tempo real (SSE), Agenda semanal (com a situação da confirmação D-1 e o disparo manual das confirmações de amanhã, só para `admin`), Indicadores (agendamentos, confirmação D-1, transferências por motivo e perguntas mais frequentes), Conhecimento (editor do FAQ que reindexa o RAG) e Simulador (o chat de teste dentro do painel, com botões clicáveis da confirmação). Código em `painel/`.

```bash
pnpm --filter painel dev          # http://localhost:3001 (a API precisa estar em API_URL, padrão http://localhost:3000)
pnpm --filter painel typecheck && pnpm --filter painel lint && pnpm --filter painel test && pnpm --filter painel build
```

- Login com a credencial de desenvolvimento acima. O navegador só fala com o painel: o Next repassa `/api/*` para `${API_URL}/*` (route handler em `painel/src/app/api/[...caminho]/route.ts`, que repassa o stream do SSE sem buffer e encaminha o cookie `sessao`).
- Sem a API real (rotas `/painel/*`), use a API falsa: `node painel/dev/api-falsa.mjs` (porta 3290) e `API_URL=http://localhost:3290 pnpm --filter painel dev`. Login: `admin@demosorriso.com.br` / `demo1234` (admin) ou `recepcao@demosorriso.com.br` / `demo1234` (sem permissão de enviar confirmações, para testar o 403).
- Em container: `docker compose --profile app up -d --build` sobe também o `painel` em `http://localhost:${PAINEL_PORT:-3001}` (com `API_URL=http://api:3000`).

## Rodando tudo em containers

```bash
docker compose --profile app up -d --build   # postgres, redis, migrate, seed, indexar, api e agent
```

Ordem de subida: `postgres`/`redis` saudáveis, `migrate` (one-shot, aplica `dist/db/migrations`), `seed` (one-shot, idempotente), `indexar` (one-shot: embeddings do RAG; o modelo fica no volume `modelos`), `api` (com healthcheck em `/health`) e por fim `agent`, que só inicia com a API saudável. A API fica em `http://localhost:${API_PORT:-3000}` (simulador em `/simulador`).

- O build usa a raiz do repositório como contexto (`api/Dockerfile`), pois o lockfile e o `pnpm-workspace.yaml` ficam nela. A imagem final contém só dependências de produção, roda como usuário `node` e inclui as migrações (com `meta/`).
- Rodar o seed de novo: `docker compose --profile app run --rm seed`; reindexar: `docker compose --profile app run --rm indexar`. Rodar as migrações de novo: `docker compose --profile app run --rm migrate`.
- Os containers não leem o `.env` por arquivo; o compose repassa as variáveis (`INTERNAL_TOKEN`, `WHATSAPP_*`, `FILA_NOME`, `DEBOUNCE_MS`, `TRAVA_TTL_MS`). Dentro da rede do compose, a API usa `postgres:5432` e `redis:6379`.
- Para testar sem tocar no seu volume de dev, use outro projeto e portas: `API_PORT=3100 POSTGRES_PORT=5532 REDIS_PORT=6479 docker compose -p clinica-teste --profile app up -d --build` e, ao final, `docker compose -p clinica-teste --profile app down -v`.

## Deploy (produção na VPS)

Docker Compose + Caddy direto na máquina, sem painel de deploy. Arquivos: `docker-compose.prod.yml`, `docker-compose.prod.google.yml` (opcional), `.env.producao.example` e a pasta `deploy/`. Alvo de dimensionamento: **2 vCPU / 4 GB de RAM** (os limites de memória somam ~3,6 GB com tudo rodando).

### Passo a passo

1. **Preparar a VPS** (uma vez, como root; Ubuntu/Debian): `scp deploy/preparar-vps.sh root@203.0.113.10:/root/ && ssh root@203.0.113.10 bash /root/preparar-vps.sh`. Instala Docker + compose se faltar, cria `/opt/clinica-case`, libera no UFW só 22, 80 e 443 e cria 2 GB de swap se a RAM for pequena. **Se as portas 80/443 já estiverem em uso** (Dokploy/Traefik, nginx, outro projeto) ele para com uma mensagem, sem derrubar nada.
2. **Enviar o código** (da sua máquina Windows, PowerShell 7): `pwsh deploy/enviar.ps1 -Servidor 203.0.113.10 [-Usuario root] [-Chave ~/.ssh/id_ed25519]`. Empacota com `tar` (sem `node_modules`, `.next`, `dist`, `.venv`, `.git`, `.env*`, `secrets/`, JSONs de credenciais, logs), envia por `scp` para `/opt/clinica-case/app` e roda o `subir.sh`. O `.env` local nunca é enviado. Na primeira vez o `subir.sh` para por falta do `.env`: faça o passo 3 e rode o `enviar.ps1` de novo (ou só `bash deploy/subir.sh` na VPS).
3. **Criar o `.env` na VPS**: `cd /opt/clinica-case/app && cp .env.producao.example .env && chmod 600 .env`. Gere segredos com `bash deploy/gerar-segredos.sh` e cole no `.env` (`POSTGRES_PASSWORD`, `INTERNAL_TOKEN`, `SESSAO_SEGREDO`, `ADMIN_SENHA`); preencha `ADMIN_EMAIL`, `DOMINIO` (padrão `203-0-113-10.sslip.io`) e o token do Claude (`CLAUDE_CODE_OAUTH_TOKEN` **ou** `ANTHROPIC_API_KEY`).
4. **Subir**: `bash deploy/subir.sh`. Valida o `.env` sem imprimir valores, constrói as imagens, sobe a pilha e espera API, painel e Caddy ficarem saudáveis; em falha mostra os logs. É o mesmo comando para atualizar. Abra `https://<DOMINIO>` e entre com `ADMIN_EMAIL`/`ADMIN_SENHA`.
5. **Webhook da Meta** (só com `WHATSAPP_PROVIDER=cloud`): em *WhatsApp > Configuração* use a URL `https://<DOMINIO>/webhook` e o `WHATSAPP_VERIFY_TOKEN`; assine o campo `messages` (passo a passo da Meta na seção "WhatsApp real"). Depois de mudar o `.env`, rode `bash deploy/subir.sh` de novo.
6. **Atualizar**: rode `pwsh deploy/enviar.ps1 -Servidor ...` de novo (o `.env`, os volumes e os backups da VPS são preservados).
7. **Estado e logs**: `bash deploy/estado.sh` (serviços, disco, memória, últimos erros); `docker compose -f docker-compose.prod.yml logs -f api` (ou `agent`, `painel`, `caddy`). Os logs de cada container têm rotação (10 MB x 3).
8. **Domínio próprio**: aponte o registro A do domínio para o IP, troque `DOMINIO` no `.env` e rode `bash deploy/subir.sh`; o Caddy emite o novo certificado sozinho. Atualize o webhook na Meta.

### Backup e restauração

O serviço `backup` faz `pg_dump` compactado a cada 24 h (e um na subida, se o último tem mais de 20 h) em `BACKUP_DIR` (padrão `./backups`, no host), apagando os com mais de `BACKUP_RETENCAO_DIAS` (7); não depende de cron. Os arquivos são `clinica-AAAAMMDD-HHMMSS.sql.gz`.

- Testar um backup sem tocar na produção: `bash deploy/restaurar-backup.sh backups/clinica-....sql.gz clinica_teste` (cria o banco `clinica_teste`; remova depois).
- Restaurar a produção: `bash deploy/restaurar-backup.sh backups/clinica-....sql.gz` (pede confirmação, para os serviços, recria o banco, restaura e sobe de novo).
- Os backups ficam na mesma máquina: copie-os para fora (`scp`) de vez em quando; se o disco da VPS morrer, eles vão junto.

### O que fica exposto

Só o **Caddy** publica portas (80, 443 TCP e 443 UDP). Postgres, Redis, API e painel ficam apenas na rede interna do Compose. Pela internet chegam o painel (`/`) e o webhook (`/webhook`, direto na API, com o corpo bruto intacto para a assinatura). **Não** ficam expostos: `/internal/*` (404 no Caddy, inclusive `/api/internal/*`), `/docs`, `/simulador` e `/health` da API (a API só é alcançada pelo proxy do painel, `/api/*`, com as travas de produção `DOCS_ATIVO=false` e `SIMULADOR_EXIGE_LOGIN=true`). O Caddy adiciona HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `X-Frame-Options`/`frame-ancestors`, remove o cabeçalho `Server` e não faz buffer nem compressão do SSE (`/api/painel/eventos`).

### Google Agenda (opcional)

Copie o JSON da conta de serviço para a VPS fora de `app/` (ex.: `/opt/clinica-case/segredos/google.json`, `chmod 600`) e defina `GOOGLE_CREDENCIAIS_ARQUIVO_HOST` (esse caminho) e `GOOGLE_CALENDARIO_ID` no `.env`. O `subir.sh` inclui sozinho o `docker-compose.prod.google.yml`. Sem isso nada é espelhado e a agenda funciona normalmente.

### Autenticação do agente

`ANTHROPIC_API_KEY`, se definida, tem precedência sobre `CLAUDE_CODE_OAUTH_TOKEN` e **cobra créditos da API**. O token de assinatura serve para teste pessoal; confira os termos da Anthropic antes de abrir o bot a terceiros. O `subir.sh` avisa se os dois estiverem definidos ou nenhum.

### Limitações

- **Instância única**: o SSE do painel usa barramento em processo e o limite de login é em memória; não escale a API em réplicas.
- **Build na VPS** pede ~2 GB de RAM livre e alguns GB de disco, e a primeira construção leva vários minutos; a swap de 2 GB criada pelo `preparar-vps.sh` ajuda. Em VPS menor, construa as imagens na sua máquina e envie: `pwsh deploy/enviar.ps1 -Servidor ... -ConstruirLocal` (constrói com `docker compose build`, envia com `docker save` + `scp` + `docker load` e roda o `subir.sh` com `SEM_BUILD=1`).
- O modelo de embeddings (~130 MB) é baixado na primeira indexação e fica no volume `modelos`.
- O número de teste da Meta fala com no máximo 5 destinatários; a demonstração pública usa o simulador (exige login do painel em produção).
- O worker `agent` não tem healthcheck HTTP (só reinício automático).
