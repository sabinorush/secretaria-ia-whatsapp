# Worker do agente

Worker Python que consome a fila BullMQ (`processar-conversa`) e responde ao paciente com um
agente do **Claude Agent SDK**. Fala com a API só via `/internal/*`; nunca acessa o banco.

## Estrutura

- `src/agente/prompt_sistema.md`: system prompt (edite aqui; `{clinica_nome}` vem do contexto).
- `src/agente/processamento.py`: `processar(conversa, api, motor)` é o ponto único de geração da resposta; o `motor` é injetável (testes usam um motor falso).
- `src/agente/contexto.py`: montagem do contexto (histórico + pendentes + paciente/clínica) e a lógica das tools (`buscar_paciente`, `consultar_conhecimento`), com registro de `toolCalls`. `clinicaId` e telefone vêm do job, nunca do modelo.
- `src/agente/agenda.py`: tools de agenda (`listar_horarios`, `agendar`, `remarcar`, `cancelar`, `listar_consultas_paciente`). `agendar`/`remarcar` só aceitam horário devolvido pela API (reconsultada no próprio turno); erros 404/409/422 de regra de negócio voltam ao modelo como resultado da tool.
- `src/agente/motor_claude.py`: motor com o SDK, isolado do Claude Code da máquina (sem settings, sem tools nativas, sem MCP externo, `cwd` e `CLAUDE_CONFIG_DIR` dedicados) e com checagem das tools recebidas na inicialização da sessão.
- Tool 8, `transferir_humano(motivo, resumo)` (em `contexto.py`): chama `POST /internal/handoff` com `conversaId`/`clinicaId` do job. Só conta como transferido com 200 e `modo: humano`; rede/5xx devolvem erro ao modelo e o job vai para retry (o bot não diz que transferiu). Depois do sucesso `agendar`/`remarcar`/`cancelar` recusam no mesmo job, e a resposta final sempre sai (mensagem padrão se o modelo não escrever ou se o motor falhar depois de transferir).
- Tool 9, `confirmar_consulta(consulta_id)` (em `agenda.py`): `POST /internal/consultas/:id/confirmar` com `clinicaId`/`pacienteId` do job. O id precisa ter vindo de uma tool neste job (`listar_consultas_paciente`, `agendar`, `remarcar`), senão é recusado; bloqueada depois de `transferir_humano`; 404/409 voltam ao modelo como erro de negócio. É para o paciente que confirma por texto; os botões da mensagem D-1 são tratados pela API. O histórico pode trazer `botoes` por mensagem (opcional) e o contexto mostra "[mensagem enviada com os botões: ...]".
- Tool 10, `registrar_sem_resposta(pergunta)`: `POST /internal/conhecimento/sem-resposta` com `clinicaId` do job (pergunta de 1 a 500 caracteres, truncada se maior; vazia não chama a API). Quem sabe se o FAQ respondeu é o agente. O contexto guarda as perguntas exatas feitas a `consultar_conhecimento` e envia em `buscas` (até 5, as feitas desde o último registro) para a API não contá-las como tema. Falha de rede/5xx é tolerada: só aviso no log e retorno neutro ao modelo, sem `erro_infra`.
- Rede de segurança (`worker.py`, `processamento.transferir_por_falha_definitiva`): na última tentativa do job (`attemptsMade + 1 >= opts.attempts`, como em `Job.moveToFailed` do bullmq) uma falha faz o worker chamar o handoff com motivo `outro` e um resumo técnico. Não envia mensagem ao paciente; se o handoff falhar só registra no log. Tentativas intermediárias não transferem.
- Resposta descartada: se `POST /internal/mensagens` devolve `descartada: true` (recepção assumiu durante o job), o log diz isso em vez de "resposta enviada".
- Filtro de saudação (`contexto.remover_saudacao_repetida`): se a conversa tem resposta do bot nas últimas 6 horas, remove "Olá/Oi/Bom dia..." (e o primeiro nome) do início da resposta. Primeira resposta e retomada depois de 6 horas mantêm a saudação; nesse caso o contexto diz "RETOMADA DE CONVERSA" em vez de proibir o cumprimento.

## Variáveis de ambiente

`REDIS_URL`, `API_URL`, `INTERNAL_TOKEN` (obrigatória), `FILA_NOME` (`conversas`), `CONCORRENCIA` (2),
`API_TIMEOUT`, `LOG_NIVEL`, `AGENTE_MODELO` (`claude-haiku-5-5`), `AGENTE_TIMEOUT` (90 s),
`AGENTE_MAX_TURNOS` (12), `FUSO_CLINICA` (`America/Sao_Paulo`), `AGENTE_WORKDIR`, e a credencial: `CLAUDE_CODE_OAUTH_TOKEN` (assinatura,
testes) ou `ANTHROPIC_API_KEY` (produção; tem prioridade, o worker avisa se as duas existirem).
Em dev lê `../.env`.

## Rodar localmente

```
cd agent
uv sync            # ou: python -m venv .venv && .venv/Scripts/pip install -e . pytest pytest-asyncio ruff
uv run python -m agente.worker
uv run pytest                   # padrão: sem Claude; a integração usa o Redis em localhost:6379
uv run pytest -m avaliacao -s   # avaliação com o Claude REAL (gasta cota)
uv run ruff check
```

Em container: `docker compose --profile app up -d --build agent`. O wheel do SDK já embute o
binário do Claude Code; não é preciso Node.
