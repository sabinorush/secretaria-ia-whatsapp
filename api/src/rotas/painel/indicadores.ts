import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Contexto } from '../../servicos/contexto.js';
import { calcularIndicadores } from '../../servicos/indicadores.js';
import { comumPainel, esquemaErro } from './schemas.js';

const taxa = z.number().min(0).max(1).nullable();

export async function rotasPainelIndicadores(app: FastifyInstance, { ctx }: { ctx: Contexto }) {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/indicadores',
    {
      schema: {
        ...comumPainel,
        summary: 'Indicadores dos últimos N dias (7, 30 ou 90) até hoje, no fuso da clínica',
        description:
          '`agendamentos.criados` conta as consultas criadas no período (hoje todas vêm do bot). `confirmacoes` considera as consultas com ' +
          'confirmação enviada no período. `conversas.ativas` = conversas com mensagem do paciente; `transferidas` = conversas com handoff ' +
          '(bot ou painel). `perguntas` agrupa as buscas do agente no FAQ pelo documento mais relevante; buscas sem resultado relevante ' +
          'entram em "Sem resposta no FAQ" (`documentoId: null`).',
        querystring: z.object({ dias: z.coerce.number().pipe(z.union([z.literal(7), z.literal(30), z.literal(90)])).default(30) }),
        response: {
          200: z.object({
            periodo: z.object({ inicio: z.string(), fim: z.string(), dias: z.number().int() }),
            agendamentos: z.object({
              criados: z.number().int(),
              cancelados: z.number().int(),
              porDia: z.array(z.object({ data: z.string(), criados: z.number().int() })),
            }),
            confirmacoes: z.object({
              enviadas: z.number().int(),
              confirmadas: z.number().int(),
              pedidosRemarcacao: z.number().int(),
              semResposta: z.number().int(),
              aguardando: z.number().int(),
              taxaConfirmacao: taxa,
            }),
            conversas: z.object({
              ativas: z.number().int(),
              transferidas: z.number().int(),
              taxaTransferencia: taxa,
              porMotivo: z.array(z.object({ motivo: z.string(), total: z.number().int() })),
            }),
            perguntas: z.array(
              z.object({ documentoId: z.string().nullable(), titulo: z.string(), total: z.number().int(), exemplos: z.array(z.string()) }),
            ),
          }),
          401: esquemaErro,
        },
      },
    },
    async (req) => calcularIndicadores(ctx, req.sessao!.clinicaId, req.query.dias),
  );
}
