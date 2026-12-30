# Arquitetura — Secretária IA para Clínica Odontológica

Case de portfólio: secretária virtual no WhatsApp que atende, agenda, remarca, cancela e confirma consultas de uma clínica fictícia (**Clínica Demo Sorriso**), com handoff para atendente humano e painel da clínica.

## Princípios

- **Só o worker do agente é Python.** Webhook, fila, regras de agenda, painel e envio de mensagens são TypeScript.
- **O agente só age por tools.** Toda ação que muda dado passa por uma tool, que chama a API interna (`/internal/*`). Regra de negócio vive em um lugar só (API Node).
- **Integrações atrás de interfaces:** `WhatsAppProvider` e `AgendaProvider`, para trocar fornecedor sem mexer no agente.
- **Multi-clínica desde o início:** toda tabela, exceto `clinicas`, tem `clinica_id`.
- **Postgres é a fonte de verdade da agenda.** Uma constraint de exclusão impede agendamento duplo; o Google Agenda é apenas um espelho.
- **Testável sem a Meta:** o `SimuladorProvider` e um chat web de teste permitem rodar o fluxo completo localmente.

## Estrutura do repositório

Monorepo pnpm:

```
clinicaCase/
  CLAUDE.md
  docs/ARCHITECTURE.md
  docker-compose.yml        # dev: postgres, redis; profile "app": api, agent, painel
  docker-compose.prod.yml   # produção: tudo + caddy e backup (ver "Deploy")
  deploy/                   # Caddyfile e scripts da VPS
  .env.example
  pnpm-workspace.yaml
  api/                      # TypeScript: Fastify, Zod, Drizzle
    src/
      index.ts  app.ts  config.ts
      db/schema.ts  db/seed.ts  db/migrations/
      providers/whatsapp/   # WhatsAppProvider, CloudApiProvider, SimuladorProvider
      rotas/                # webhook, simulador, internal/*, painel/*
      fila/                 # enfileirar com debounce
      servicos/
  agent/                    # Python: worker do agente (Claude Agent SDK)
  painel/                   # Next.js (etapa 4)
```

## Diagrama

```mermaid
flowchart LR
  Paciente[Paciente no WhatsApp] <--> WA[WhatsApp Cloud API - Meta]
  Teste[Chat web de teste] <--> Sim[SimuladorProvider]
  Recepcao[Recepção da clínica] <--> Painel[Painel - Next.js]

  subgraph Host[Docker Compose na VPS - Caddy com HTTPS]
    Caddy[Caddy - proxy reverso]
    API[API e webhook - Fastify/TypeScript]
    Fila[Fila e jobs - Redis/BullMQ/D-1]
    Agente[Agente - Python, Claude Agent SDK, 8 tools]
    Caddy --> API
    API --> Fila --> Agente
    Agente <-->|tools via /internal/* + Bearer token| API
  end

  WA <--> Caddy
  Sim <--> API
  Painel <--> Caddy
  API --> PG[(PostgreSQL + pgvector)]
  API --> Emb[Embeddings locais - multilingual-e5-small]
  API --> GCal[Google Agenda via AgendaProvider - espelho]
  Agente --> LLM[Claude - assinatura em testes, API key em produção]
```

## Stack

| Camada | Escolha |
| --- | --- |
| WhatsApp | WhatsApp Cloud API oficial (número de teste da Meta) via `CloudApiProvider`; `SimuladorProvider` para demo e testes; `EvolutionProvider` depois |
| Backend | Node.js + TypeScript com Fastify, Zod (`fastify-type-provider-zod`) e OpenAPI (`@fastify/swagger`); ORM Drizzle |
| Fila e jobs | Redis + BullMQ (debounce por conversa, retries, job de confirmação D-1) |
| Agente | Worker Python com **Claude Agent SDK**. Em testes usa o token da assinatura (`CLAUDE_CODE_OAUTH_TOKEN`); antes de expor a terceiros troca-se para `ANTHROPIC_API_KEY` por variável de ambiente |
| Banco e RAG | PostgreSQL 17 + pgvector; embeddings locais com `multilingual-e5-small` (384 dimensões) na API Node via `@huggingface/transformers`, sem chave externa (etapa 2) |
| Agenda | Google Calendar atrás de `AgendaProvider` como espelho (futuro: Clinicorp, Feegow) |
| Painel | Next.js, tempo real via SSE (etapa 4) |
| Deploy | Docker Compose + Caddy (HTTPS automático) na VPS (`docker-compose.prod.yml`, `deploy/`; ver "Deploy (etapa 6)"). Em dev, `cloudflared` expõe o webhook |

## Fluxo de uma mensagem

1. `POST /webhook` recebe o evento do WhatsApp, valida `X-Hub-Signature-256`, responde 200 imediatamente e normaliza o payload via `provider.receberWebhook`.
2. A API encontra ou cria o paciente (único por `clinica_id` + `telefone`) e a conversa, serializando o recebimento de cada paciente com `pg_advisory_xact_lock` (garante que "processadas até a mensagem X, por `criado_em`" nunca inclua mensagem não lida), grava a mensagem (duplicatas são ignoradas por `whatsapp_message_id`) e atualiza `conversas.janela_expira_em`.
3. A API enfileira o job `processar-conversa` com debounce por conversa (ver "Fila"). Conversas em modo `humano` não são enfileiradas.
4. O worker Python consome o job, chama `GET /internal/conversas/:id/pendentes`, carrega o histórico e roda o loop do agente.
5. Cada tool chama um endpoint `/internal/*` da API.
6. A resposta volta por `POST /internal/mensagens` com `ateMensagemId`; a API grava a resposta, marca as pendentes como processadas (`processada_em`) até aquele id, envia pelo provider ativo da conversa e **re-enfileira se chegaram mensagens novas durante o processamento**.

Contrato entre as linguagens: a API expõe OpenAPI (`/docs`); os modelos Pydantic do agente são gerados a partir dele.

## Fila (BullMQ) e debounce por conversa

Os grupos do BullMQ são recurso Pro, então o isolamento por conversa é feito assim:

- Fila `conversas`, job `processar-conversa`, payload `{ conversaId, clinicaId }`, Redis em `REDIS_URL`.
- Debounce (`DEBOUNCE_MS`, padrão ~3 s) sem `jobId` customizado (o BullMQ rejeita `:` e, com `jobId` fixo, o `replace` não substitui nada): cada `add` usa `delay: DEBOUNCE_MS` e `deduplication: { id: 'conversa-<id>', ttl: DEBOUNCE_MS, extend: true, replace: true }`. Cada nova mensagem substitui o job ainda atrasado, então o disparo ocorre `DEBOUNCE_MS` após a ÚLTIMA mensagem e existe um job por conversa.
- Lock por conversa no Redis (`processando:<conversaId>`, `SET NX PX`, TTL `TRAVA_TTL_MS`, padrão 120 s): a chave de deduplicação expira quando o job fica ativo, então sem o lock uma mensagem durante o processamento criaria um segundo job em paralelo (resposta duplicada). O worker adquire o lock ao chamar `GET /internal/conversas/:id/pendentes?jobId=<id do job>`; se o lock é de outro dono a API devolve `mensagens: []` (o worker conclui sem responder); se é do mesmo `jobId` (retry) devolve as pendentes e renova o TTL. Com o lock ativo, mensagens novas são gravadas mas não enfileiradas. `POST /internal/mensagens` libera o lock e então re-enfileira se restarem pendentes. Se o worker morrer, o lock expira pelo TTL e as pendentes voltam no retry ou na próxima mensagem.
- Retries com backoff; o job de confirmação D-1 também vive aqui.

## Contrato `/internal/*`

Autenticação: `Authorization: Bearer ${INTERNAL_TOKEN}` em todas as rotas; base da API em `API_URL`. Nunca exposto publicamente pelo Caddy.

| Rota | Descrição |
| --- | --- |
| `GET /internal/conversas/:id/pendentes?jobId=` | `jobId` opcional (dono do lock por conversa; ver "Fila"). Retorna `{ clinica: { id, nome }, conversa: { id, modo }, paciente: { id, nome, telefone }, mensagens: [{ id, conteudo, criado_em }], historico: [{ autor, conteudo, criado_em }] }`. `mensagens` são as pendentes; cada item de `mensagens` e de `historico` tem ainda `botoes: [{ id, titulo }] | null` (botões enviados junto, como na confirmação D-1); `historico` são as últimas 30 mensagens anteriores às pendentes (paciente já processadas, bot e humano), em ordem cronológica |
| `POST /internal/mensagens` | Recebe `{ conversaId, conteudo, ateMensagemId, toolCalls? }`, responde `{ id }` |
| `POST /internal/pacientes` | `{ clinicaId, telefone, nome? }` -> `{ id, nome, telefone, criado }`. Busca por clínica + telefone ou cria; `nome` preenchido grava/atualiza (`buscar_paciente`) |
| `POST /internal/conhecimento/buscar` | `{ clinicaId, pergunta, limite? }` (padrão 4, máx 8) -> `{ resultados: [{ id, titulo, conteudo, similaridade }] }`, por similaridade de cosseno decrescente (0..1) (`consultar_conhecimento`). Cada busca é registrada em `buscas_conhecimento` (indicador de perguntas), sem atrasar nem derrubar a resposta |
| `POST /internal/conhecimento/sem-resposta` | `{ clinicaId, pergunta, buscas? }` (pergunta de 1 a 500 caracteres; `buscas`: até 5 textos de até 500 caracteres, o texto exato das perguntas enviadas a `/internal/conhecimento/buscar` neste atendimento que não trouxeram a resposta) -> 201 `{ registrada: true }`. O agente chama quando constata que o FAQ não respondeu. Grava em `buscas_conhecimento` uma linha sem documento com `sem_resposta = true` (tema "Sem resposta no FAQ" dos indicadores) e desconsidera a busca original (ver "Indicadores") |
| `POST /internal/horarios/buscar` | `{ clinicaId, procedimento, dataPreferida?, periodo?, profissional?, horaPreferida? }` -> `{ procedimento: { id, nome, duracao_min }, horarios: [{ inicio, fim, profissional: { id, nome } }], observacao?, horaPreferidaDisponivel? }`. Sem `horaPreferida`: até 3 opções espaçadas (há outros horários além dos listados). Com `horaPreferida` (HH:MM, hora local; `periodo` ignorado): o horário exato vem primeiro se livre e válido, com até 2 vizinhos; senão as 3 opções mais próximas e `observacao` com o motivo real (`listar_horarios`) |
| `POST /internal/consultas` | `{ clinicaId, pacienteId, procedimentoId, profissionalId, inicio }` -> 201 `{ consulta }`; conflito -> 409 `horario_indisponivel` + `alternativas` (`agendar`) |
| `GET /internal/consultas?clinicaId=&pacienteId=` | `{ consultas }` futuras não canceladas, em ordem (`listar_consultas_paciente`) |
| `POST /internal/consultas/:id/remarcar` | `{ clinicaId, pacienteId, inicio, profissionalId? }` -> `{ consulta }` (mesma linha; `remarcada_de`, `remarcacoes`) (`remarcar`) |
| `POST /internal/consultas/:id/confirmar` | `{ clinicaId, pacienteId }` -> `{ consulta }` com `status: 'confirmada'`; idempotente; erros `consulta_nao_encontrada` (404), `consulta_cancelada` e `consulta_passada` (409) (`confirmar_consulta`, para quando o paciente escreve "confirmo" em vez de tocar no botão) |
| `POST /internal/consultas/:id/cancelar` | `{ clinicaId, pacienteId, motivo }` -> `{ consulta }` (`cancelar`) |
| `POST /internal/handoff` | `{ conversaId, clinicaId, motivo, resumo }` -> 200 `{ conversaId, modo: 'humano' }`; `motivo` ∈ `pedido_paciente`, `urgencia`, `reclamacao`, `duvida_clinica`, `nao_entendi`, `outro`; `resumo` de 1 a 1000 caracteres para a recepção. Marca a conversa como `humano` (origem `bot`), guarda motivo/resumo/momento e avisa o painel. Idempotente (se já está em modo humano nada é sobrescrito); conversa inexistente ou de outra clínica -> 404 `conversa_nao_encontrada` (`transferir_humano`) |

`POST /internal/mensagens` responde `{ id, descartada? }`: `descartada: true` (com `id` nulo `00000000-0000-0000-0000-000000000000`) quando a recepção assumiu a conversa pelo painel durante o job (ver "Handoff e a corrida do assumir"). Depois de `transferir_humano` o agente envia UMA última mensagem ao paciente por este endpoint; ela é gravada e enviada mesmo com a conversa em modo humano (origem `bot`).

## Contrato `/painel/*`

Consumido pelo painel (Next.js) pelo mesmo domínio, via proxy `/api/*` -> API (sem CORS). JSON em camelCase, datas ISO 8601 (conversas em UTC; agenda com offset do fuso da clínica). Documentação OpenAPI em `/docs`.

**Sessão.** `POST /painel/login` valida e-mail e senha (bcrypt) e define o cookie `sessao`: httpOnly, `SameSite=Lax`, `Secure` quando `NODE_ENV=production`, validade de 12 h. O cookie é um token **sem estado** assinado com HMAC-SHA256 (`base64url({ u: usuarioId, exp }) + '.' + assinatura`) com o segredo `SESSAO_SEGREDO` (obrigatório, 32+ caracteres, com `NODE_ENV=production`; em desenvolvimento, se vazio, a API gera um aleatório a cada boot e avisa no log, e as sessões caem ao reiniciar). Não existe tabela de sessões. Toda rota `/painel/*` (exceto `login` e `logout`) exige sessão válida: sem cookie, assinatura inválida, expirado ou usuário removido -> 401 `{ erro: 'nao_autenticado' }`. O `clinicaId` vem **sempre** do usuário da sessão (relido do banco a cada requisição), nunca do cliente, e toda consulta filtra por ele; recurso de outra clínica responde como inexistente (404). Login: limite de 5 tentativas falhas por IP + e-mail a cada 15 min (em memória, por instância; excedeu -> 429 `muitas_tentativas`, inclusive com a senha certa), e e-mail inexistente paga o mesmo custo do bcrypt e recebe a mesma resposta 401 `credenciais_invalidas`. Atrás do proxy o IP visto pela API é o do proxy, então o limite na prática é por e-mail, a menos que `CONFIAR_PROXY=true` (ver "Produção: endurecimento da API").

| Rota | Descrição |
| --- | --- |
| `POST /painel/login` | `{ email, senha }` -> 200 `{ usuario: { id, nome, email, papel } }` + cookie; 401 `credenciais_invalidas`; 429 `muitas_tentativas` |
| `POST /painel/logout` | 204 e apaga o cookie (aberto de propósito, idempotente) |
| `GET /painel/eu` | `{ usuario, clinica: { id, nome } }` |
| `GET /painel/conversas?modo=bot\|humano&busca=` | `{ conversas: ConversaResumo[] }`, da última mensagem mais recente para a mais antiga, máx. 100; `busca` filtra por nome ou telefone do paciente |
| `GET /painel/conversas/:id` | `{ conversa: ConversaResumo, mensagens: Mensagem[] }` (últimas 200, cronológico); 404 `conversa_nao_encontrada` |
| `POST /painel/conversas/:id/assumir` | `{ conversa }`; modo humano, origem `painel`; idempotente |
| `POST /painel/conversas/:id/devolver` | `{ conversa }`; volta ao modo bot e, se há mensagens do paciente não processadas, enfileira o job; idempotente (só a transição enfileira) |
| `POST /painel/conversas/:id/mensagens` | `{ conteudo }` (1 a 4000) -> 201 `{ mensagem }`. Envia pelo provider da conversa, grava com autor `humano` e marca as pendentes do paciente como processadas. 409 `conversa_em_modo_bot`; 409 `fora_da_janela` (cloud fora das 24h; não grava nem envia); 502 `falha_no_envio` (o provider falhou; nada é gravado) |
| `GET /painel/eventos` | SSE (ver abaixo) |
| `GET /painel/agenda?inicio=YYYY-MM-DD&fim=YYYY-MM-DD` | Somente leitura; datas no fuso da clínica, `fim - inicio` até 31 dias (senão 422 `periodo_invalido`). `{ fuso, profissionais: [{ id, nome }], consultas: [{ id, inicio, fim, status, profissionalId, paciente: { id, nome, telefone }, procedimento: { id, nome }, remarcacoes, remarcadaDe, confirmacao: { situacao, enviadaEm, respondidaEm } }], feriados: [{ data, descricao }] }`, incluindo canceladas |
| `POST /painel/confirmacoes/enviar` | `{ data?: 'YYYY-MM-DD' }` (padrão: amanhã no fuso da clínica; de hoje em diante, senão 422 `data_invalida`); só papel `admin` (403 `sem_permissao`) -> `{ data, enviadas, ignoradas, falhas }`. Mesma rotina do agendador (disparo manual para a demo) |
| `GET /painel/indicadores?dias=7\|30\|90` | Padrão 30; período = últimos N dias até hoje, no fuso da clínica. Ver "Indicadores" abaixo |
| `GET /painel/conhecimento` | `{ documentos: [{ id, titulo, conteudo, origem: 'faq'\|'procedimento', indexado, atualizadoEm }] }` |
| `POST /painel/conhecimento` | `{ titulo, conteudo }` -> 201 `{ documento }`, já indexado; 409 `titulo_duplicado`; 422 `titulo_reservado` (título começando com `Procedimento:`) |
| `PUT /painel/conhecimento/:id` | `{ titulo, conteudo }` -> `{ documento }`, reindexado antes de responder; documento gerado -> 409 `documento_gerado` |
| `DELETE /painel/conhecimento/:id` | 204; documento gerado -> 409 `documento_gerado`; 404 `documento_nao_encontrado` |

Tipos: `ConversaResumo = { id, modo, provider, paciente: { id, nome, telefone }, ultimaMensagem: { conteudo, autor, criadoEm } | null, ultimaMensagemEm, aguardandoHumano, janelaAberta, handoff: { origem: 'bot'|'painel', motivo, resumo, em } | null }` e `Mensagem = { id, autor, conteudo, criadoEm, toolCalls, botoes: [{ id, titulo }] | null }` (`botoes` também em `GET /simulador/conversas/:telefone/mensagens` e no SSE). `aguardandoHumano` = modo humano e a última mensagem é do paciente. `confirmacao.situacao` (agenda): `nao_enviada`; `aguardando` (enviada, sem resposta, faltam mais de 2 h); `sem_resposta` (enviada, sem resposta, faltam 2 h ou menos ou já passou, ainda `agendada`); `confirmada`; `remarcacao_pedida` (respondeu pedindo para remarcar e ainda não remarcou). Consulta cancelada é sempre `nao_enviada` e `faltou` é `sem_resposta`. `janelaAberta` = sempre `true` no `simulador`; na `cloud`, `janela_expira_em` no futuro. `handoff` só existe em modo humano; `motivo` e `resumo` são nulos quando a origem é `painel`. Erros de regra: `{ erro, mensagem }`.

**Tempo real (SSE).** `GET /painel/eventos` (`text/event-stream`, `X-Accel-Buffering: no`) entrega só os eventos da clínica da sessão: `event: mensagem` com `{ conversaId, mensagem }` para toda mensagem nova (paciente, bot ou humano, inclusive com a conversa em modo humano) e `event: conversa` com `{ conversa }` quando modo, handoff ou última mensagem mudam (inclusive conversa nova), mais um comentário `: ping` a cada 25 s. Os eventos são emitidos **depois do commit**. O barramento é um `EventEmitter` em processo (`servicos/eventos.ts`): **só funciona com uma única instância da API**; com várias réplicas seria preciso trocá-lo por Redis pub/sub mantendo a mesma interface. As conexões são encerradas quando o cliente sai e, no shutdown, por um hook `preClose` (sem ele `app.close()` ficaria pendurado esperando o stream). Ao trocar de aba ou reconectar, o cliente deve recarregar a lista, pois eventos perdidos não são reenviados.

## RAG e indexação

- Embeddings locais com `@huggingface/transformers` e `Xenova/multilingual-e5-small` (384 dimensões, vetores normalizados). O E5 exige prefixos: `passage: ` ao indexar e `query: ` ao buscar (aplicados pelo `Embedder`). Precisão padrão `q8` (`EMBEDDINGS_DTYPE`); cache do modelo em `EMBEDDINGS_CACHE_DIR` (volume nomeado `modelos` no compose).
- Carregamento preguiçoso: o modelo só é carregado na primeira busca/indexação, sem atrasar o boot nem o `/health`. O `Embedder` é injetável em `construirApp` (testes usam um falso determinístico).
- Texto indexado = título + conteúdo. `documentos_conhecimento.embedding_hash` = sha256(modelo + texto): a indexação (`pnpm --filter api db:indexar`, idempotente) só recalcula documentos novos, alterados ou de outro modelo. Índice HNSW (cosine) na migração `0003_rag_indice`.
- Fonte de verdade única de preço, duração e orientações: a tabela `procedimentos`. A indexação gera/atualiza um documento por procedimento (título `Procedimento: <nome>`), sem duplicar, e remove os de procedimentos excluídos. O FAQ do seed não repete valores desses procedimentos.
- O seed **só insere** os documentos do FAQ que ainda não existem (por título) e nunca sobrescreve os existentes, então rodar o seed não desfaz edições feitas pelo painel (idempotente).
- O painel edita o FAQ (`/painel/conhecimento`) e **reindexa o documento na hora**, com o mesmo embedder, o mesmo texto (título + conteúdo) e o mesmo hash da indexação em lote; `db:indexar` não encontra nada pendente depois de salvar. Documentos `Procedimento: <nome>` são gerados e somente leitura no painel.
- No compose a indexação roda como serviço one-shot `indexar` depois do `seed` e antes da `api`.

## Agenda: horários, consultas e espelho no Google

Datas-hora trafegam em ISO 8601 com offset do fuso da clínica (`clinicas.fuso`), ex.: `2026-10-13T09:00:00-03:00`. `consulta` = `{ id, status, inicio, fim, procedimento: { id, nome, orientacoes }, profissional: { id, nome }, remarcacoes }`. Erros de regra: HTTP 409/422 com `{ erro: <codigo>, mensagem (pt-BR, pronta para o agente), ...extras }`; consulta que não é do paciente/clínica -> 404 `consulta_nao_encontrada`.

Regras (todas na API, `servicos/horarios.ts` e `servicos/consultas.ts`):

- **Slot válido:** início na grade (`AGENDA_GRADE_MIN`, 30 min), duração inteira do procedimento dentro do expediente do profissional E do horário de funcionamento da clínica, fora do intervalo de almoço e de feriados, sem sobrepor consulta não cancelada do profissional, e no futuro com antecedência mínima (`AGENDA_ANTECEDENCIA_MIN`, 120 min). Busca até `AGENDA_DIAS_BUSCA` (14) dias a partir da data preferida e devolve até 3 opções variando horário e profissional. Sem vaga: `horarios: []` + `observacao` (feriado, clínica fechada, sem vagas no período...).
- **Quem faz o quê:** `procedimentos.especialidade_exigida` (texto) é casada com `profissionais.especialidades`; nulo = qualquer profissional. Exemplo do seed: Limpeza, Avaliação inicial e Extração -> Clínica geral; Clareamento -> Clareamento; Restauração -> Dentística; Canal -> Endodontia; Ortodontia -> Ortodontia; Implante -> Implantodontia. Profissional que não atende -> 422 `profissional_nao_atende`.
- **Concorrência:** a constraint de exclusão em `consultas` é a garantia final; sua violação (23P01) vira 409 `horario_indisponivel` com alternativas, nunca 500. Duas transações que inserem horários sobrepostos do mesmo profissional também podem ser abortadas pelo Postgres com deadlock (40P01) no índice da constraint (medido: cerca de 1 em 300 disputas simultâneas); `agendar` e `remarcar` refazem a transação (até 3 tentativas) e o perdedor cai no 23P01 normal. O mesmo paciente não pode ter duas consultas sobrepostas (409 `paciente_com_consulta_no_horario`, serializado por `pg_advisory_xact_lock` do paciente).
- **Ciclo de vida:** remarcar move a mesma linha (`remarcada_de`, `remarcacoes + 1`, status volta a `agendada`); cancelar guarda `motivo_cancelamento` e `cancelada_em`. Consulta já cancelada -> 409 `consulta_cancelada`; passada -> 409 `consulta_passada`.
- **Códigos de erro:** `procedimento_nao_encontrado` (com `opcoes`), `profissional_nao_encontrado`, `profissional_nao_atende`, `horario_no_passado`, `antecedencia_minima`, `data_invalida`, `horario_indisponivel`, `paciente_com_consulta_no_horario`, `mesmo_horario`, `paciente_nao_encontrado`, `consulta_nao_encontrada`, `consulta_cancelada`, `consulta_passada`.

**Espelho (Google Agenda).** O Postgres é a fonte de verdade; os horários livres saem só do banco. Toda mutação marca `consultas.agenda_pendente = true` e enfileira um job `sincronizar-agenda` (fila BullMQ `AGENDA_FILA_NOME`, 6 tentativas, backoff exponencial) processado por um worker dentro do processo da API. `sincronizarConsulta` é idempotente: cria (guarda `evento_externo_id`), move ou remove o evento e só então baixa `agenda_pendente`. Falha do Google nunca falha o agendamento: a consulta fica com `agenda_pendente = true` e `evento_externo_id` nulo, e é reprocessada pelo retry do job ou pelo varrimento (ao subir a API e a cada 5 min). `AgendaProvider` (`GoogleCalendarProvider` com conta de serviço; `AgendaNula` sem credenciais) e só profissionais com `calendario_id` são espelhados (no seed, só o primeiro profissional, via `GOOGLE_CALENDARIO_ID`). Limitação: ao remarcar para outro profissional com outro calendário o evento antigo não é migrado entre calendários.

## Interfaces

- `WhatsAppProvider`: `enviarTexto`, `enviarTemplate`, `receberWebhook`. Implementações: `CloudApiProvider` (Meta) e `SimuladorProvider` (grava o envio no banco sem chamar a Meta).
- `AgendaProvider`: listar horários livres, criar, mover e cancelar evento (espelho no Google Agenda).

## Tools do agente

| Tool | Entrada | O que faz |
| --- | --- | --- |
| `buscar_paciente` | telefone | Retorna paciente existente ou cria um novo |
| `consultar_conhecimento` | pergunta | Busca no RAG (preços, convênios, procedimentos, endereço) |
| `listar_horarios` | procedimento, data preferida, dentista? | Até 3 horários livres respeitando a duração do procedimento |
| `agendar` | paciente, horário, procedimento | Cria a consulta no banco (constraint contra conflito) e espelha no calendário |
| `remarcar` | consulta, novo horário | Move a mesma linha de `consultas` e o evento; registra `remarcada_de` e incrementa `remarcacoes` |
| `cancelar` | consulta, motivo | Cancela e libera o horário |
| `listar_consultas_paciente` | paciente | Próximas consultas para remarcar ou cancelar |
| `transferir_humano` | motivo, resumo | Pausa o bot na conversa e notifica a recepção no painel |

## Regras do agente (system prompt)

- Nunca confirmar horário sem chamar `listar_horarios` antes; nunca inventar preço fora do RAG.
- Transferir para humano quando: o paciente pedir, houver dor ou urgência, reclamação, dúvida clínica ou 2 falhas seguidas de entendimento.
- Uma pergunta por mensagem, mensagens curtas, sem diagnóstico.

## Fluxos

**Agendamento:** mensagem chega → `buscar_paciente` (se novo, pergunta o nome) → identifica procedimento → `listar_horarios` oferece 3 opções → paciente escolhe → `agendar` → confirmação com data, endereço e orientações.

**Confirmação D-1:** ver "Confirmação D-1 (agendador, template e botões)" abaixo. Resumo: às `CONFIRMACAO_HORA` (18h, fuso da clínica) a API envia, para as consultas `agendada` de amanhã, o template com os botões Confirmar e Remarcar; o toque no botão é tratado sem LLM; sem resposta até 2h antes → destaque `sem_resposta` na agenda do painel.

**Handoff:** `transferir_humano` (`POST /internal/handoff`) marca a conversa como `humano` (origem `bot`, com motivo e resumo); o agente ainda envia uma última mensagem ao paciente avisando que a recepção continua; o bot para de responder (a API não enfileira, mas continua gravando e publicando as mensagens do paciente); a recepcionista responde pelo painel; "Devolver ao bot" retoma o agente com o histórico (enfileira o job se houver mensagens do paciente não processadas). A recepção também pode "Assumir" qualquer conversa (origem `painel`).

### Handoff e a corrida do assumir

Modelo: `conversas.modo` + `handoff_origem` (`bot` | `painel`), `handoff_motivo`, `handoff_resumo` e `handoff_em`, preenchidos enquanto a conversa está em modo humano e limpos ao devolver. O "assumir" e o handoff do bot só atuam sobre conversas em modo `bot` (`UPDATE ... WHERE modo = 'bot'`), então ambos são idempotentes e o primeiro a chegar define a origem.

Corrida: a recepcionista clica em "Assumir" enquanto um job do bot está em andamento (a trava Redis `processando:<id>` está ativa). Quando o worker chama `POST /internal/mensagens`, a API verifica a conversa sob `SELECT ... FOR NO KEY UPDATE` (serializado com o `UPDATE` do assumir):

- modo humano com origem `painel` -> a resposta é **descartada**: não é gravada, não é enviada ao paciente e as mensagens do paciente continuam pendentes (a recepção as vê e responde, ou, ao devolver, o bot as retoma). A trava é liberada e a resposta é `200 { id: '0000…', descartada: true }`, nunca erro, para o worker não repetir o job (o retry só geraria outra resposta descartada);
- modo humano com origem `bot` (handoff feito pelo próprio agente) -> **não descarta**: a última mensagem ao paciente é gravada e enviada;
- modo bot -> fluxo normal.

Limitações conhecidas: (1) se a recepção assumir, responder e devolver ao bot enquanto o mesmo job ainda roda, a resposta atrasada do bot é aceita (a conversa voltou ao modo bot); (2) a resposta pode ter sido decidida milissegundos antes do assumir e enviada logo depois do commit (janela mínima entre a verificação e o envio); (3) "Devolver" não libera à força a trava de um job realmente ativo (evitaria processamento paralelo): se o worker morrer, a trava expira pelo `TRAVA_TTL_MS`.

## Janela de 24h e limitações da Meta

- A resposta livre só é permitida dentro de 24h após a última mensagem do paciente (`conversas.janela_expira_em`). Fora da janela, só **template aprovado**. A API checa a janela antes de enviar.
- O template de confirmação D-1 precisa de **aprovação prévia** da Meta.
- O número de teste da Meta fala com no máximo **5 destinatários** cadastrados; por isso o `SimuladorProvider` é a base da demonstração pública.

## Segurança

- **Webhook:** validar `X-Hub-Signature-256` (HMAC SHA-256 do corpo bruto com `WHATSAPP_APP_SECRET`) e comparar em tempo constante; assinatura inválida → 401. A verificação GET usa `WHATSAPP_VERIFY_TOKEN`.
- **Rotas `/internal/*`:** `Authorization: Bearer INTERNAL_TOKEN`; só acessíveis na rede interna do Compose, não publicadas pelo Caddy.
- **Painel:** login por e-mail e senha (`usuarios`, hash bcrypt); sessão em cookie httpOnly/SameSite=Lax (Secure em produção) assinado e sem estado, `SESSAO_SEGREDO` obrigatório em produção, limite de tentativas de login e `clinicaId` sempre da sessão (ver "Contrato `/painel/*`"). Sem CORS: o painel fala com a API pelo mesmo domínio via proxy.
- **Idempotência:** `mensagens.whatsapp_message_id` único evita processar a mesma entrega duas vezes.
- **Segredos** só em variáveis de ambiente (`.env` fora do git); `.env.example` documenta todas.
- **Agente:** sem acesso direto a banco ou agenda; só tools via API.

## Produção: endurecimento da API

Só o Caddy é público: `/webhook` vai para a API e o resto para o painel, cujo proxy `/api/*` repassa apenas `/painel/*` e `/simulador/*`. Com `NODE_ENV=production` a API muda assim (variáveis em `.env.example`):

| Variável | Padrão (dev / produção) | Efeito |
| --- | --- | --- |
| `INTERNAL_TOKEN` | exigido: 8+ / **32+** (e diferente do placeholder) | A API recusa subir em produção com token fraco |
| `SESSAO_SEGREDO` | aleatório no boot / **obrigatório, 32+** | Assina o cookie de sessão |
| `WHATSAPP_APP_SECRET` | vazio | Com `WHATSAPP_PROVIDER=cloud` é obrigatório em produção; vazio, o webhook responde sempre 401 (fechado) |
| `ADMIN_EMAIL`, `ADMIN_SENHA` | ignoradas / **obrigatórias no seed** | O seed recusa sem elas, com senha de menos de 12 caracteres ou igual à de desenvolvimento. Com o admin já existente, a senha **não** é sobrescrita (o seed roda em todo deploy) a menos que `ADMIN_REDEFINIR_SENHA=true`. O usuário de desenvolvimento do README não é removido: o seed avisa se ele existir |
| `SIMULADOR_EXIGE_LOGIN` | `false` / `true` | Com `true`, `POST /simulador/mensagens` e `GET /simulador/conversas/:telefone/mensagens` exigem a sessão do painel (401 `nao_autenticado`), a clínica vem da sessão e a página `GET /simulador` responde 404. Motivo: o simulador aciona o agente e consome a cota do Claude do dono |
| `SIMULADOR_LIMITE_MENSAGENS`, `SIMULADOR_LIMITE_JANELA_MIN` | `0` (sem limite), 10 / **30**, 10 | Máximo de mensagens do simulador por sessão (por IP, sem login) na janela; excedido: 429 `muitas_mensagens`. O polling do histórico não conta. Em memória, por instância |
| `DOCS_ATIVO` | `true` / `false` | Swagger em `/docs` (404 quando desligado) |
| `CONFIAR_PROXY` | `false` | Liga o `trustProxy` do Fastify: o IP real vem de `X-Forwarded-For` e o limite de tentativas de login volta a ser por IP + e-mail atrás do proxy. **Só ligue quando a API não é acessível diretamente** (senão o cabeçalho é falsificável); o Caddy sobrescreve o `X-Forwarded-For` que o cliente envia |
| `LIMITE_CORPO_KB` | 256 | Tamanho máximo do corpo em todas as rotas (413), inclusive o webhook |

- **Webhook.** A assinatura `X-Hub-Signature-256` é calculada sobre o corpo bruto (`Buffer`) lido do socket, sem nenhum re-parse; funciona com qualquer espaçamento, escapes `\uXXXX` e `Content-Type` com `charset`. Basta o proxy repassar os bytes sem alterá-los (o Caddy não reescreve o corpo); um proxy que minifique o JSON quebraria a assinatura (a API recusa com 401, nunca aceita).
- **Cookie de sessão.** O atributo `Secure` depende de `NODE_ENV=production`, não do protocolo da requisição: a API recebe HTTP puro do Next/Caddy e o cookie (e o logout) saem `Secure; HttpOnly; SameSite=Lax`; o navegador o guarda porque fala HTTPS com o Caddy.
- **Encerramento (SIGTERM/SIGINT).** `encerramento.ts`: cancela os temporizadores, fecha o HTTP (os streams SSE são encerrados no hook `preClose`), as três filas/workers do BullMQ e por fim o pool do Postgres, com prazo de 8 s (o Compose espera 10 s antes do SIGKILL). Sinais repetidos reutilizam a mesma execução; passo que falha ou prazo estourado vira log e saída com código 1. Um job do worker em andamento atrasa o fechamento daquele worker (limitado pelo prazo).
- **Padrões que ficam por conta da infraestrutura** (fora de `api/`): Postgres e Redis sem senha nem porta publicada no Compose de produção; `/health` é público e só informa ok/indisponível; `/internal/*` só deve ser alcançável na rede interna (o Caddy não o roteia).

## Modelo de dados (PostgreSQL)

Todas as tabelas, exceto `clinicas`, têm `clinica_id`. Ids uuid; timestamps `timestamptz`.

| Tabela | Campos principais |
| --- | --- |
| `clinicas` | id, nome, telefone_whatsapp, endereco, horario_funcionamento (jsonb), fuso, config_agente (jsonb) |
| `profissionais` | id, clinica_id, nome, especialidades, calendario_id, ativo |
| `expedientes_profissional` | id, clinica_id, profissional_id, dia_semana (0-6), hora_inicio, hora_fim |
| `procedimentos` | id, clinica_id, nome, duracao_min, preco_texto, orientacoes |
| `pacientes` | id, clinica_id, telefone, nome, criado_em; único (clinica_id, telefone) |
| `consultas` | id, clinica_id, paciente_id, profissional_id, procedimento_id, inicio, fim, status (agendada, confirmada, cancelada, faltou), evento_externo_id, confirmacao_enviada_em, confirmacao_respondida_em, remarcada_de, remarcacoes, motivo_cancelamento, cancelada_em, agenda_pendente, criado_em (`confirmacao_enviada_em` também é a reserva atômica do envio D-1) |
| `conversas` | id, clinica_id, paciente_id, modo (bot, humano), provider, ultima_mensagem_em, janela_expira_em, resumo, handoff_origem (bot, painel), handoff_motivo, handoff_resumo, handoff_em (migração `0005_handoff`; preenchidos só em modo humano) |
| `mensagens` | id, clinica_id, conversa_id, autor (paciente, bot, humano), conteudo, tool_calls (jsonb), whatsapp_message_id (único), processada_em, botoes (jsonb anulável: `[{ id, titulo }]` da confirmação D-1), criado_em |
| `documentos_conhecimento` | id, clinica_id, titulo, conteudo, embedding vector(384) anulável |
| `usuarios` | id, clinica_id, email, senha_hash, nome, papel — login do painel |
| `feriados` | id, clinica_id, data, descricao |
| `confirmacoes_enviadas` | id, clinica_id, consulta_id, inicio_consulta (data da consulta na época do envio), enviada_em, resposta (`confirmada` \| `remarcacao_pedida` \| nula; vale a última), respondida_em: histórico da confirmação D-1 (migração `0007`), gravado no envio e atualizado na resposta (botão ou `/internal/consultas/:id/confirmar`). As colunas `confirmacao_*` de `consultas` são zeradas ao remarcar e só valem para a `situacao` da agenda |
| `handoffs` | id, clinica_id, conversa_id, origem (bot, painel), motivo, resumo, iniciado_em, encerrado_em: histórico (migração `0006`), uma linha por transferência, aberta no handoff/assumir e encerrada ao devolver; as colunas `handoff_*` de `conversas` seguem mostrando só o estado atual |
| `buscas_conhecimento` | id, clinica_id, pergunta, documento_id (sem FK), documento_titulo, similaridade, sem_resposta (o agente avisou que o FAQ não respondeu), desconsiderada (busca original substituída por um sem_resposta), criado_em: uma linha por busca do agente no FAQ (migrações `0006` e `0007`) |

Regras do modelo:

- **Sem agendamento duplo:** constraint de exclusão em `consultas` (`profissional_id` com `tstzrange(inicio, fim)`, via `btree_gist`), ignorando consultas com status `cancelada`.
- **Remarcar move a mesma linha:** não existe status `remarcada`; o horário anterior fica em `remarcada_de` e `remarcacoes` conta as remarcações.
- `tool_calls` em `mensagens` é logado para o painel mostrar por que o agente tomou cada decisão.
- `embedding` fica nulo até a etapa 2 (indexação do FAQ).

## Confirmação D-1 (agendador, template e botões)

- **Agendador.** Fila BullMQ própria (`CONFIRMACAO_FILA_NOME`, padrão `confirmacoes`) com um *job scheduler* `confirmacao-d1-horaria` (`0 * * * *`, idempotente) e worker dentro da API (`CONFIRMACAO_ATIVA`, padrão `true`, liga/desliga). A cada hora, para cada clínica cuja hora local (no seu fuso, `servicos/fuso.ts`) é `CONFIRMACAO_HORA` (padrão 18), envia a confirmação das consultas de **amanhã** com status `agendada` e `confirmacao_enviada_em` nulo. Falha na rodada lança erro e o BullMQ refaz o job (5 tentativas, backoff exponencial de 5 min); as novas tentativas valem até 3 h depois da hora. Toda falha é registrada em log (por consulta e por rodada).
- **Sem envio duplicado.** Antes de enviar, a consulta é reservada de forma atômica: `UPDATE consultas SET confirmacao_enviada_em = agora WHERE id = ? AND status = 'agendada' AND confirmacao_enviada_em IS NULL RETURNING id`. Só quem recebe a linha envia, então execuções concorrentes (retry do job, disparo manual junto com o agendador, duas instâncias da API no mesmo banco) nunca reservam a mesma consulta. Se o envio falha, a reserva é desfeita (só se ainda for a própria) e a consulta volta a ser elegível. É uma garantia "no máximo uma vez": se o processo morrer entre a reserva e o envio, aquela confirmação se perde (a agenda a mostra como `aguardando`/`sem_resposta`), mas nunca duplica.
- **Envio.** Pelo provider da conversa mais recente do paciente (se não houver conversa, cria uma com `WHATSAPP_PROVIDER`), por `WhatsAppProvider.enviarTemplate(para, template, idioma, parametros, botoes)`. Parâmetros do corpo: nome, procedimento, data e hora (no fuso da clínica), profissional. Botões `confirmar:<consultaId>` ("Confirmar") e `remarcar:<consultaId>` ("Remarcar"). `CloudApiProvider`: template `WHATSAPP_TEMPLATE_CONFIRMACAO` (padrão `confirmacao_consulta`, idioma `WHATSAPP_TEMPLATE_IDIOMA`, padrão `pt_BR`), componente `body` com os parâmetros e um componente `button` `quick_reply` por botão com `payload` igual ao id (template pode ser enviado fora da janela de 24h). `SimuladorProvider`: não chama a Meta. Nos dois casos a mensagem é gravada em `mensagens` (autor `bot`, `botoes`) e emite os eventos SSE normais, aparecendo no histórico do painel e no contexto do agente.
- **Resposta por botão (sem LLM).** Webhook: `type: button` (`button.payload`) e `type: interactive` (`button_reply.id`); simulador: `POST /simulador/mensagens { telefone, botaoId, nome? }` no lugar de `texto` (o texto gravado é o título do botão). **Confirmar**: consulta `confirmada` + `confirmacao_respondida_em` (o primeiro horário de resposta é preservado), mensagem do paciente já processada (o agente não é acionado, nem em modo humano) e resposta fixa confirmando data e hora. **Remarcar**: grava `confirmacao_respondida_em`, volta o status a `agendada` e registra a mensagem do paciente "Quero remarcar minha consulta de <procedimento> de <data e hora>" pelo fluxo normal (enfileira o agente em modo bot; em modo humano fica para a recepção). Consulta cancelada, passada, de outro paciente ou inexistente: texto fixo adequado e nada é alterado. Remarcar uma consulta (`/internal/consultas/:id/remarcar`) zera `confirmacao_enviada_em` e `confirmacao_respondida_em`, para a nova data receber a própria confirmação. O espelho do Google só usa o status `cancelada`, então confirmar não enfileira sincronização.
- **Disparo manual.** `POST /painel/confirmacoes/enviar` (admin) usa a mesma rotina.
- **Limitações.** (1) Consulta marcada depois da `CONFIRMACAO_HORA` para o dia seguinte não recebe confirmação automática (use o disparo manual). (2) O agendador roda em cada instância da API que o ativa; é seguro por causa da reserva atômica e do agendador idempotente do BullMQ, mas a hora é checada em ponto cheio (fusos com meia hora não casam). (3) Não há filtro de feriado: a consulta existe, então é confirmada. (4) Enquanto a Meta não aprovar o template, o envio para conversas `cloud` falha e é repetido pelo retry; o README descreve o cadastro.

## Indicadores

`GET /painel/indicadores?dias=7|30|90` (padrão 30; outro valor responde 400). Período: os últimos N dias até hoje (inclusive), no fuso da clínica. Resposta: `{ periodo: { inicio, fim, dias }, agendamentos: { criados, cancelados, porDia: [{ data, criados }] }, confirmacoes: { enviadas, confirmadas, pedidosRemarcacao, semResposta, aguardando, taxaConfirmacao }, conversas: { ativas, transferidas, taxaTransferencia, porMotivo: [{ motivo, total }] }, perguntas: [{ documentoId, titulo, total, exemplos }] }`.

- `agendamentos.criados`: consultas criadas no período (`consultas.criado_em`); hoje todas vêm do bot, pois o painel não cria consultas. `cancelados`: por `cancelada_em`. `porDia` traz todos os dias do período, inclusive zeros.
- `confirmacoes`: calculadas a partir do HISTÓRICO `confirmacoes_enviadas` (envios no período), e não das colunas da consulta, que a remarcação zera. `enviadas` = envios; `confirmadas` / `pedidosRemarcacao` = última resposta `confirmada` / `remarcacao_pedida` (confirmar e depois pedir remarcação conta como pedido de remarcação); `semResposta` / `aguardando` = sem resposta, conforme faltem 2 h ou menos / mais de 2 h para a data da consulta registrada no envio. `taxaConfirmacao` = confirmadas / enviadas (0..1) ou `null` se não houve envio.
- `conversas.ativas`: conversas distintas com mensagem do paciente no período. `transferidas`: conversas distintas com handoff (tabela `handoffs`) iniciado no período; `porMotivo` usa os 6 motivos do bot mais `assumida_painel` (conversas distintas por motivo). `taxaTransferencia` = transferidas / ativas, ou `null` sem conversas ativas.
- `perguntas`: cada busca do agente em `/internal/conhecimento/buscar` é registrada em `buscas_conhecimento` e agregada pelo documento mais relevante (até 8 temas, em ordem decrescente, com até 3 exemplos distintos e recentes). O tema "Sem resposta no FAQ" (`documentoId: null`) agrega as linhas gravadas por `POST /internal/conhecimento/sem-resposta` (o agente avisa quando o FAQ não respondeu) e as buscas que não trouxeram nenhum documento. **Não se usa similaridade para decidir isso**: medido com o multilingual-e5-small real, uma pergunta fora do FAQ (botox) teve 0,874 e uma respondida corretamente (criptomoeda, em "Formas de pagamento") 0,859, então nenhum limiar separa os casos. `RAG_SIMILARIDADE_MINIMA` é opcional (padrão 0 = desligado); se > 0, buscas abaixo dele também entram no tema. **Vínculo do aviso com as buscas:** o agente reescreve a pergunta entre a busca e o aviso, então o vínculo é explícito: com `buscas`, para cada texto a busca mais recente da mesma clínica com EXATAMENTE esse texto nos últimos 10 minutos é marcada `desconsiderada` e deixa de contar nos indicadores (para não inflar o tema do documento que veio em primeiro por acaso); sem correspondência, nada além do registro novo. Sem o campo `buscas` vale um fallback: a busca mais recente com a `pergunta` igual após normalizar (sem acento, caixa e pontuação). Analisa até as 5000 buscas mais recentes do período.

## Painel (Next.js)

1. **Conversas:** lista com selo Bot/Humano; chat com "Assumir conversa" / "Devolver ao bot"; log das tools recolhível; atualização em tempo real via SSE.
2. **Agenda:** visão semanal por profissional, cor por status.
3. **Conhecimento:** editor do FAQ; salvar reindexa o RAG.
4. **Indicadores:** agendamentos pelo bot, taxa de confirmação D-1, conversas transferidas, perguntas mais frequentes.

Login simples por e-mail e senha; multiusuário fora do MVP. O chat de teste do simulador migra para o painel.

## Deploy (etapa 6)

Docker Compose + Caddy direto numa VPS Linux, sem painel de deploy (`docker-compose.prod.yml`, pasta `deploy/`, `.env.producao.example`; passo a passo no README). Alvo: 2 vCPU / 4 GB de RAM.

- **Topologia.** `caddy` é o único serviço com portas publicadas (80, 443/TCP, 443/UDP). Rede interna: `postgres` (pgvector pg17), `redis` 7 (AOF e `maxmemory-policy noeviction`, exigido pelo BullMQ), one-shots `migrate` -> `seed` -> `indexar`, depois `api`, `agent`, `painel` e `backup`. Todos com `restart: unless-stopped` (menos os one-shot), healthchecks, logs `json-file` 10 MB x 3 e `mem_limit` (postgres 768 MB, redis 256 MB, api 1 GB, agent 768 MB, painel 512 MB, caddy e backup 128 MB; `indexar` 1 GB só enquanto roda).
- **Roteamento (`deploy/Caddyfile`).** Site `{$DOMINIO}` (padrão `203-0-113-10.sslip.io`, que resolve para o IP e permite certificado Let's Encrypt real; um domínio próprio só exige trocar a variável). `/webhook*` -> `api:3000` (corpo bruto intacto para a assinatura HMAC); `/internal*` e `/api/internal*` -> 404 no Caddy; `/api/painel/eventos` (SSE) -> painel com `flush_interval -1`, sem compressão e sem timeouts de resposta; todo o resto -> `painel:3001` (que repassa `/api/*` à API). Cabeçalhos: HSTS, `nosniff`, `Referrer-Policy`, `X-Frame-Options` e `frame-ancestors`, sem `Server`.
- **Segredos e variáveis.** `.env` na raiz do deploy; `POSTGRES_PASSWORD`, `INTERNAL_TOKEN`, `SESSAO_SEGREDO`, `ADMIN_EMAIL`, `ADMIN_SENHA` e `DOMINIO` são obrigatórios (`${VAR:?}`: o compose recusa subir sem eles). Em produção a API roda com `NODE_ENV=production`, `SIMULADOR_EXIGE_LOGIN=true`, `DOCS_ATIVO=false` e `CONFIAR_PROXY=true` (atrás do Caddy e do Next); o seed cria o admin a partir de `ADMIN_EMAIL`/`ADMIN_SENHA`. `ANTHROPIC_API_KEY` tem precedência sobre `CLAUDE_CODE_OAUTH_TOKEN` (e cobra créditos).
- **Google Agenda opcional.** Override `docker-compose.prod.google.yml`, escolhido sozinho pelo `deploy/subir.sh` quando `GOOGLE_CREDENCIAIS_ARQUIVO_HOST` está no `.env` (monta o JSON somente leitura).
- **Backup.** Serviço `backup` (loop interno, sem cron do host): `pg_dump` diário em `.sql.gz` em `BACKUP_DIR`, retenção de 7 dias; `deploy/restaurar-backup.sh` restaura na produção ou num banco de teste.
- **Operação.** `preparar-vps.sh` (Docker, UFW 22/80/443, swap; aborta se 80/443 estiverem em uso), `enviar.ps1` (tar + scp; opção `-ConstruirLocal` com `docker save/load`), `subir.sh` (valida, constrói, sobe, espera saúde; reexecutável para atualizar), `gerar-segredos.sh`, `estado.sh`.
- **Limitações.** Instância única (SSE em processo, limite de login em memória); backups na mesma máquina; `agent` sem healthcheck HTTP.

## Etapas de construção

1. **Base:** monorepo, Compose (Postgres + Redis), schema Drizzle com migrações e seed da Clínica Demo Sorriso; depois webhook com assinatura, `CloudApiProvider`, `SimuladorProvider` com chat web de teste, fila com debounce, rotas `/internal/*` e worker de eco em Python.
2. **Agente + RAG:** Claude Agent SDK, system prompt, tools de paciente e conhecimento via API interna, embeddings locais e FAQ indexado, histórico por conversa, modelos Pydantic gerados do OpenAPI, suíte pequena de avaliação de conversas.
3. **Agenda:** `listar_horarios`, `agendar`, `remarcar`, `cancelar` com Google Calendar como espelho; casos de borda (horário ocupado, fora do expediente, feriado).
4. **Painel:** Conversas com handoff e SSE, Agenda, Conhecimento, login.
5. **Confirmação D-1 + indicadores.**
6. **Deploy e demo:** Docker Compose + Caddy na VPS, domínio, dados fictícios realistas.
7. **Depois do MVP:** `EvolutionProvider`, versão n8n, áudio transcrito, relatório semanal, adaptador Clinicorp/Feegow.
