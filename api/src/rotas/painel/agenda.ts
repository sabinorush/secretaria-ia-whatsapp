import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Contexto } from '../../servicos/contexto.js';
import { agendaDoPeriodo } from '../../servicos/painel-agenda.js';
import { comumPainel, esquemaErro, esquemaErroMensagem } from './schemas.js';

const data = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'use YYYY-MM-DD');

export async function rotasPainelAgenda(app: FastifyInstance, { ctx }: { ctx: Contexto }) {
  app.withTypeProvider<ZodTypeProvider>().get(
    '/agenda',
    {
      schema: {
        ...comumPainel,
        summary: 'Agenda da clínica no período (somente leitura; inclui consultas canceladas)',
        description: '`inicio` e `fim` são datas no fuso da clínica (inclusive); `fim - inicio` pode ser de até 31 dias.',
        querystring: z.object({ inicio: data, fim: data }),
        response: {
          200: z.object({
            fuso: z.string(),
            profissionais: z.array(z.object({ id: z.string(), nome: z.string() })),
            consultas: z.array(
              z.object({
                id: z.string(),
                inicio: z.string().describe('ISO 8601 com offset do fuso da clínica'),
                fim: z.string(),
                status: z.enum(['agendada', 'confirmada', 'cancelada', 'faltou']),
                profissionalId: z.string(),
                paciente: z.object({ id: z.string(), nome: z.string().nullable(), telefone: z.string() }),
                procedimento: z.object({ id: z.string(), nome: z.string() }),
                remarcacoes: z.number().int(),
                remarcadaDe: z.string().nullable(),
                confirmacao: z.object({
                  situacao: z.enum(['nao_enviada', 'aguardando', 'sem_resposta', 'confirmada', 'remarcacao_pedida']),
                  enviadaEm: z.string().nullable(),
                  respondidaEm: z.string().nullable(),
                }),
              }),
            ),
            feriados: z.array(z.object({ data: z.string(), descricao: z.string() })),
          }),
          401: esquemaErro,
          422: esquemaErroMensagem,
        },
      },
    },
    async (req) => agendaDoPeriodo(ctx.db, req.sessao!.clinicaId, req.query.inicio, req.query.fim, ctx.agora()),
  );
}
