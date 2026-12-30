# Secretária com IA no WhatsApp

Assistente que atende os pacientes de uma clínica odontológica pelo WhatsApp: tira dúvidas, agenda, remarca, cancela e confirma consultas. Quando o caso pede uma pessoa, passa a conversa para a recepção.

Projeto de portfólio com uma clínica e dados fictícios (Clínica Demo Sorriso). O fluxo inteiro roda no seu computador, com um simulador de WhatsApp, sem conta na Meta.

## Como funciona

```mermaid
flowchart LR
  P[Paciente no WhatsApp] <--> API[API · Fastify]
  API --> F[Fila · BullMQ + Redis]
  F --> A[Agente · Python + Claude Agent SDK]
  A -->|ferramentas| API
  API --> PG[(PostgreSQL + pgvector)]
  API --> G[Google Agenda]
  R[Recepção] <--> PN[Painel · Next.js] <--> API
```

O agente nunca acessa o banco. Ele só age por ferramentas que chamam a API, e as regras de negócio ficam em um lugar só.

## Problemas que o projeto resolve

| Problema | Solução |
| --- | --- |
| Dois pacientes querem o mesmo horário | Uma constraint de exclusão no PostgreSQL impede o agendamento duplo, mesmo com pedidos simultâneos |
| O paciente manda várias mensagens curtas seguidas | A fila espera alguns segundos e responde a todas de uma vez, com uma trava por conversa |
| O modelo pode inventar horário ou preço | Só vale horário devolvido pela API, e preços vêm da base de conhecimento (RAG com embeddings locais) |
| A recepção assume enquanto o bot está respondendo | A resposta atrasada do bot é descartada, e as mensagens do paciente continuam pendentes |
| O agente falha em todas as tentativas | A conversa é transferida para a recepção com um resumo, em vez de ficar sem resposta |
| O WhatsApp reenvia o mesmo evento | Mensagens repetidas são ignoradas pelo identificador, e a assinatura do webhook é validada |
| A confirmação da véspera não pode sair duas vezes | Reserva atômica no banco, mesmo com mais de uma instância da API |

## Stack

- **API:** Node.js, TypeScript, Fastify, Zod, Drizzle, OpenAPI
- **Filas:** BullMQ e Redis, com novas tentativas e agendamento diário
- **Agente:** Python e Claude Agent SDK
- **Dados:** PostgreSQL 17 e pgvector
- **Painel:** Next.js, com atualização em tempo real por SSE
- **Infraestrutura:** Docker Compose, Caddy com HTTPS, backup diário do banco

## Rodar

Precisa de Node 22+, pnpm 10 e Docker.

```bash
cp .env.example .env
pnpm install
docker compose up -d postgres redis
pnpm --filter api db:migrate
pnpm --filter api db:seed
pnpm --filter api dev
```

Abra `http://localhost:3000/simulador` para conversar como paciente. O bot só responde com o worker do agente ligado e uma credencial do Claude: veja [`agent/README.md`](agent/README.md).

## Testes

```bash
pnpm --filter api test       # usa o Postgres e o Redis do Compose, com o seed aplicado
pnpm --filter painel test
```

O agente tem testes próprios em `agent/tests`, incluindo avaliações de conversas de agenda, confirmação e transferência.

## Limitações

- O painel em tempo real usa um barramento em processo, então a API roda em uma única instância.
- O envio do modelo de confirmação foi testado com respostas simuladas, ainda não com a Meta.

## Documentação

- [Arquitetura e decisões](docs/ARCHITECTURE.md)
- [Instalação completa, WhatsApp real, Google Agenda e deploy](docs/OPERACAO.md)
- [Agente](agent/README.md)
