import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { buscarConhecimento } from '../../servicos/conhecimento.js';
import { registrarBusca, registrarSemResposta } from '../../servicos/indicadores.js';
import type { OpcoesInternas } from './index.js';

const esquemaErro = z.object({ erro: z.string() });

export async function rotasInternasConhecimento(app: FastifyInstance, { ctx }: OpcoesInternas) {
  app.withTypeProvider<ZodTypeProvider>().post(
    '/conhecimento/buscar',
    {
      schema: {
        summary: 'Busca semântica na base de conhecimento (tool consultar_conhecimento)',
        tags: ['internal'],
        security: [{ internalToken: [] }],
        body: z.object({
          clinicaId: z.uuid(),
          pergunta: z.string().trim().min(1).max(1000),
          limite: z.number().int().min(1).max(8).default(4),
        }),
        response: {
          200: z.object({
            resultados: z.array(
              z.object({
                id: z.string(),
                titulo: z.string(),
                conteudo: z.string(),
                // similaridade de cosseno, 0..1
                similaridade: z.number(),
              }),
            ),
          }),
          401: esquemaErro,
        },
      },
    },
    async (req) => {
      const resultados = await buscarConhecimento(ctx.db, ctx.embedder, req.body.clinicaId, req.body.pergunta, req.body.limite);
      // Registro para o indicador de perguntas: sem aguardar (não atrasa a busca) e sem propagar erro
      void registrarBusca(ctx, req.body.clinicaId, req.body.pergunta, resultados);
      return { resultados };
    },
  );

  app.withTypeProvider<ZodTypeProvider>().post(
    '/conhecimento/sem-resposta',
    {
      schema: {
        summary: 'O FAQ não respondeu à pergunta do paciente (alimenta o tema "Sem resposta no FAQ" dos indicadores)',
        description:
          'Chamada pelo agente quando constata que o FAQ não respondeu. Grava uma linha sem documento marcada como sem resposta e, ' +
          'com `buscas` (texto exato das buscas feitas neste atendimento), desconsidera nos indicadores a busca mais recente da mesma ' +
          'clínica com exatamente cada texto nos últimos 10 minutos, para não inflar o tema do documento que veio em primeiro por acaso. ' +
          'Sem `buscas`, usa como fallback a `pergunta` normalizada (sem acento, caixa e pontuação).',
        tags: ['internal'],
        security: [{ internalToken: [] }],
        body: z.object({
          clinicaId: z.uuid(),
          pergunta: z.string().trim().min(1).max(500),
          buscas: z
            .array(z.string().trim().min(1).max(500))
            .max(5)
            .optional()
            .describe('Texto exato das perguntas enviadas a /internal/conhecimento/buscar neste atendimento que não trouxeram a resposta'),
        }),
        response: { 201: z.object({ registrada: z.literal(true) }), 401: esquemaErro },
      },
    },
    async (req, reply) => {
      await registrarSemResposta(ctx, req.body.clinicaId, req.body.pergunta, req.body.buscas);
      return reply.code(201).send({ registrada: true as const });
    },
  );
}
