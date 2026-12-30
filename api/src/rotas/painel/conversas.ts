import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Contexto } from '../../servicos/contexto.js';
import {
  assumirConversa,
  detalharConversa,
  devolverConversa,
  enviarMensagemHumana,
} from '../../servicos/painel-conversas.js';
import { listarResumos } from '../../servicos/resumo-conversa.js';
import { comumPainel, esquemaConversaResumo, esquemaErro, esquemaErroMensagem, esquemaMensagem } from './schemas.js';

const params = z.object({ id: z.uuid() });

export async function rotasPainelConversas(app: FastifyInstance, { ctx }: { ctx: Contexto }) {
  const rota = app.withTypeProvider<ZodTypeProvider>();

  rota.get(
    '/conversas',
    {
      schema: {
        ...comumPainel,
        summary: 'Lista as conversas da clínica (mais recente primeiro, máx. 100)',
        querystring: z.object({
          modo: z.enum(['bot', 'humano']).optional(),
          busca: z.string().trim().max(100).optional().describe('Filtra por nome ou telefone do paciente'),
        }),
        response: { 200: z.object({ conversas: z.array(esquemaConversaResumo) }), 401: esquemaErro },
      },
    },
    async (req) => ({
      conversas: await listarResumos(ctx.db, ctx.agora(), {
        clinicaId: req.sessao!.clinicaId,
        modo: req.query.modo,
        busca: req.query.busca,
        limite: 100,
      }),
    }),
  );

  rota.get(
    '/conversas/:id',
    {
      schema: {
        ...comumPainel,
        summary: 'Conversa com as últimas 200 mensagens (ordem cronológica)',
        params,
        response: {
          200: z.object({ conversa: esquemaConversaResumo, mensagens: z.array(esquemaMensagem) }),
          401: esquemaErro,
          404: esquemaErro,
        },
      },
    },
    async (req) => detalharConversa(ctx, req.sessao!.clinicaId, req.params.id),
  );

  rota.post(
    '/conversas/:id/assumir',
    {
      schema: {
        ...comumPainel,
        summary: 'Assume a conversa (modo humano, origem painel); idempotente',
        params,
        response: { 200: z.object({ conversa: esquemaConversaResumo }), 401: esquemaErro, 404: esquemaErro },
      },
    },
    async (req) => ({ conversa: await assumirConversa(ctx, req.sessao!.clinicaId, req.params.id) }),
  );

  rota.post(
    '/conversas/:id/devolver',
    {
      schema: {
        ...comumPainel,
        summary: 'Devolve a conversa ao bot; enfileira o agente se houver mensagens do paciente pendentes; idempotente',
        params,
        response: { 200: z.object({ conversa: esquemaConversaResumo }), 401: esquemaErro, 404: esquemaErro },
      },
    },
    async (req) => ({ conversa: await devolverConversa(ctx, req.sessao!.clinicaId, req.params.id) }),
  );

  rota.post(
    '/conversas/:id/mensagens',
    {
      schema: {
        ...comumPainel,
        summary: 'Envia uma mensagem da recepção ao paciente (a conversa precisa estar em modo humano)',
        params,
        body: z.object({ conteudo: z.string().trim().min(1).max(4000) }),
        response: {
          201: z.object({ mensagem: esquemaMensagem }),
          401: esquemaErro,
          404: esquemaErro,
          409: esquemaErroMensagem,
          502: esquemaErroMensagem,
        },
      },
    },
    async (req, reply) => {
      const mensagem = await enviarMensagemHumana(ctx, req.sessao!.clinicaId, req.params.id, req.body.conteudo);
      return reply.code(201).send({ mensagem });
    },
  );
}
