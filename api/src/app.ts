import Fastify from 'fastify';
import swagger from '@fastify/swagger';
import swaggerUi from '@fastify/swagger-ui';
import { sql } from 'drizzle-orm';
import {
  jsonSchemaTransform,
  serializerCompiler,
  validatorCompiler,
  type ZodTypeProvider,
} from 'fastify-type-provider-zod';
import { z } from 'zod';
import { validarProducao, type Env } from './config.js';
import type { Db } from './db/conexao.js';
import { criarEmbedderLocal, type Embedder } from './embeddings/embedder.js';
import type { Fila } from './fila/fila.js';
import { criarFabricaProviders, type FabricaProviders } from './providers/whatsapp/fabrica.js';
import { rotasPainel } from './rotas/painel/index.js';
import { rotasInternas } from './rotas/internal/index.js';
import { rotasSimulador } from './rotas/simulador.js';
import { rotasWebhook } from './rotas/webhook.js';
import type { Contexto, FilaAgenda } from './servicos/contexto.js';
import { ErroAgenda, ErroNegocio } from './servicos/erros.js';
import { BarramentoEventos } from './servicos/eventos.js';
import { resolverSegredoSessao } from './servicos/sessao.js';

export interface DependenciasApp {
  env: Env;
  db: Db;
  fila: Fila;
  /** Injetável para testes; por padrão resolve pelo `conversas.provider`. */
  providers?: FabricaProviders;
  /** Injetável para testes (o padrão carrega o modelo local só na primeira busca). */
  embedder?: Embedder;
  /** Relógio injetável para testes. */
  agora?: () => Date;
  /** Fila de sincronização com o Google Agenda; o padrão não faz nada. */
  filaAgenda?: FilaAgenda;
  /** Barramento de eventos do painel (SSE); o padrão é em processo. */
  eventos?: BarramentoEventos;
}

declare module 'fastify' {
  interface FastifyInstance {
    /** Aguarda os processamentos de webhook em segundo plano (testes e encerramento). */
    aguardarProcessamentos(): Promise<void>;
    /** Contexto dos serviços (usado por index.ts para o worker da confirmação D-1). */
    contexto: Contexto;
  }
}

export async function construirApp({ env, db, fila, providers, embedder, agora, filaAgenda, eventos }: DependenciasApp) {
  // Em produção recusa subir com configuração insegura (token interno fraco etc.); o segredo da sessão tem checagem própria
  validarProducao(env);
  const app = Fastify({
    logger: process.env.NODE_ENV !== 'test',
    // IP real pelos cabeçalhos X-Forwarded-* do Caddy/Next: só com a API inacessível diretamente (senão é falsificável)
    trustProxy: env.CONFIAR_PROXY,
    bodyLimit: env.LIMITE_CORPO_KB * 1024,
  }).withTypeProvider<ZodTypeProvider>();
  const segredoSessao = resolverSegredoSessao(env, app.log);
  app.decorateRequest('sessao', null);

  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);

  app.setErrorHandler((erro: Error & { statusCode?: number }, req, reply) => {
    if (erro instanceof ErroAgenda) {
      return reply.code(erro.status).send({ ...erro.extras, erro: erro.codigo, mensagem: erro.message });
    }
    if (erro instanceof ErroNegocio) return reply.code(erro.status).send({ erro: erro.message });
    const status = typeof erro.statusCode === 'number' && erro.statusCode >= 400 ? erro.statusCode : 500;
    if (status >= 500) {
      req.log.error(erro);
      return reply.code(status).send({ erro: 'Erro interno' });
    }
    return reply.code(status).send({ erro: erro.message });
  });

  // Swagger (/docs) só com DOCS_ATIVO: em produção fica desligado por padrão
  if (env.DOCS_ATIVO) {
    await app.register(swagger, {
      openapi: {
        info: {
          title: 'API - Secretária IA da Clínica Demo Sorriso',
          version: '0.1.0',
        },
        components: {
          securitySchemes: {
            internalToken: { type: 'http', scheme: 'bearer' },
            cookieSessao: { type: 'apiKey', in: 'cookie', name: 'sessao' },
          },
        },
      },
      transform: jsonSchemaTransform,
    });
    await app.register(swaggerUi, { routePrefix: '/docs' });
  }

  app.get(
    '/health',
    {
      schema: {
        summary: 'Verifica a saúde da API e a conexão com o banco',
        response: {
          200: z.object({ status: z.literal('ok'), banco: z.literal('ok') }),
          503: z.object({ status: z.literal('erro'), banco: z.literal('indisponivel') }),
        },
      },
    },
    async (_req, reply) => {
      try {
        await db.execute(sql`select 1`);
        return { status: 'ok' as const, banco: 'ok' as const };
      } catch (erro) {
        app.log.error(erro, 'Falha na verificação do banco');
        return reply.code(503).send({ status: 'erro' as const, banco: 'indisponivel' as const });
      }
    },
  );

  const ctx: Contexto = { db, fila, providers: providers ?? criarFabricaProviders(env),
    embedder: embedder ?? criarEmbedderLocal(env),
    agora: agora ?? (() => new Date()),
    agenda: { antecedenciaMin: env.AGENDA_ANTECEDENCIA_MIN, gradeMin: env.AGENDA_GRADE_MIN, diasBusca: env.AGENDA_DIAS_BUSCA },
    filaAgenda: filaAgenda ?? { enfileirar: async () => {}, fechar: async () => {} },
    eventos: eventos ?? new BarramentoEventos(),
    confirmacao: { template: env.WHATSAPP_TEMPLATE_CONFIRMACAO, idioma: env.WHATSAPP_TEMPLATE_IDIOMA, providerPadrao: env.WHATSAPP_PROVIDER },
    similaridadeMinima: env.RAG_SIMILARIDADE_MINIMA,
    log: app.log };
  const emAndamento = new Set<Promise<void>>();
  app.decorate('contexto', ctx);
  app.decorate('aguardarProcessamentos', async () => {
    await Promise.allSettled([...emAndamento]);
  });

  await app.register(rotasWebhook, { env, ctx, emAndamento });
  await app.register(rotasInternas, { prefix: '/internal', env, ctx });
  await app.register(rotasSimulador, { ctx, env, segredo: segredoSessao });
  await app.register(rotasPainel, { prefix: '/painel', env, ctx, segredo: segredoSessao });

  return app;
}
