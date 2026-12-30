import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { buscarPendentes } from '../../servicos/conversas.js';
import type { OpcoesInternas } from './index.js';

const esquemaErro = z.object({ erro: z.string() });
// Botões de resposta rápida da mensagem (confirmação D-1), ou null
const esquemaBotoes = z.array(z.object({ id: z.string(), titulo: z.string() })).nullable();

export async function rotasInternasConversas(app: FastifyInstance, { ctx }: OpcoesInternas) {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/conversas/:id/pendentes',
    {
      schema: {
        summary: 'Mensagens do paciente ainda não processadas (consumido pelo worker do agente)',
        tags: ['internal'],
        security: [{ internalToken: [] }],
        params: z.object({ id: z.uuid() }),
        // Identifica o dono da trava por conversa (id do job); opcional
        querystring: z.object({ jobId: z.string().min(1).max(200).optional() }),
        response: {
          200: z.object({
            clinica: z.object({ id: z.string(), nome: z.string() }),
            conversa: z.object({ id: z.string(), modo: z.enum(['bot', 'humano']) }),
            paciente: z.object({ id: z.string(), nome: z.string().nullable(), telefone: z.string() }),
            mensagens: z.array(z.object({ id: z.string(), conteudo: z.string(), criado_em: z.string(), botoes: esquemaBotoes })),
            historico: z.array(
              z.object({ autor: z.enum(['paciente', 'bot', 'humano']), conteudo: z.string(), criado_em: z.string(), botoes: esquemaBotoes }),
            ),
          }),
          401: esquemaErro,
          404: esquemaErro,
        },
      },
    },
    async (req) => {
      const r = await buscarPendentes(ctx.db, req.params.id);
      // Trava por conversa: se outro job já processa esta conversa, devolve lista vazia
      // (o worker conclui sem responder; a resposta do outro job re-enfileira o que sobrar).
      const trava = await ctx.fila.travaAdquirir(req.params.id, req.query.jobId ?? randomUUID());
      const base = {
        ...r,
        historico: r.historico.map((m) => ({ ...m, criado_em: m.criado_em.toISOString() })),
      };
      if (trava === 'ocupada') return { ...base, mensagens: [] };
      return { ...base, mensagens: r.mensagens.map((m) => ({ ...m, criado_em: m.criado_em.toISOString() })) };
    },
  );
}
