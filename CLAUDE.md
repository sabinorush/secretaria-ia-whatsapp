# CLAUDE.md

Projeto: secretária IA no WhatsApp para clínica odontológica (case de portfólio, Clínica Demo Sorriso).

Antes de qualquer tarefa, leia `docs/ARCHITECTURE.md`. Ele é a fonte de verdade da arquitetura, stack, tools do agente, contrato `/internal/*` e modelo de dados.

## Regras do projeto

- Só o worker do agente (`agent/`) é Python. Todo o resto é TypeScript.
- O agente nunca acessa banco ou agenda direto: toda ação passa pelos endpoints `/internal/*` da API, protegidos por `Authorization: Bearer INTERNAL_TOKEN`.
- Integrações externas sempre atrás de `WhatsAppProvider` e `AgendaProvider`. O `SimuladorProvider` permite testar tudo sem a Meta.
- Toda tabela nova tem `clinica_id` (exceto `clinicas`).
- A fonte de verdade da agenda é o Postgres (constraint de exclusão contra agendamento duplo); o Google Agenda é apenas espelho.
- Siga as etapas de construção na ordem do `docs/ARCHITECTURE.md`; não adiante funcionalidades de etapas futuras nem de "Depois do MVP".
- Responda e comente o código em português; nomes de tabelas, colunas e documentação também em português.
- Não faça commits sem pedido explícito.

## Estrutura do monorepo (pnpm)

```
api/        # Fastify + Zod + Drizzle (TypeScript)
agent/      # worker do agente (Python, Claude Agent SDK) — etapa 2
painel/     # Next.js — etapa 4
docs/       # ARCHITECTURE.md
docker-compose.yml   # postgres, redis (+ profile "app": api, agent)
.env.example
```

## Comandos úteis

- `docker compose up -d postgres redis`
- `pnpm --filter api db:migrate` / `db:seed` / `dev` / `test` / `typecheck`
- A API usa o `.env` da raiz do repositório.
