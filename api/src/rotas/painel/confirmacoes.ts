import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { clinicas } from '../../db/schema.js';
import { enviarConfirmacoes } from '../../servicos/confirmacao.js';
import type { Contexto } from '../../servicos/contexto.js';
import { ErroAgenda } from '../../servicos/erros.js';
import { dataLocal, somarDias } from '../../servicos/fuso.js';
import { comumPainel, esquemaErro, esquemaErroMensagem } from './schemas.js';

const dataReal = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && somarDias(v, 0) === v;

export async function rotasPainelConfirmacoes(app: FastifyInstance, { ctx }: { ctx: Contexto }) {
  app.withTypeProvider<ZodTypeProvider>().post(
    '/confirmacoes/enviar',
    {
      schema: {
        ...comumPainel,
        summary: 'Dispara agora as confirmações D-1 (demo); mesma rotina do agendador. Somente admin',
        description:
          '`data` (YYYY-MM-DD, fuso da clínica; de hoje em diante) padrão: amanhã. Envia só para consultas `agendada` ainda sem confirmação. ' +
          '`ignoradas` = consultas da data já enviadas ou não elegíveis.',
        body: z.object({ data: z.string().optional() }).nullish(),
        response: {
          200: z.object({ data: z.string(), enviadas: z.number().int(), ignoradas: z.number().int(), falhas: z.number().int() }),
          401: esquemaErro,
          403: z.object({ erro: z.literal('sem_permissao') }),
          422: esquemaErroMensagem,
        },
      },
    },
    async (req, reply) => {
      if (req.sessao!.usuario.papel !== 'admin') return reply.code(403).send({ erro: 'sem_permissao' as const });
      const clinicaId = req.sessao!.clinicaId;
      const [clinica] = await ctx.db.select({ fuso: clinicas.fuso }).from(clinicas).where(eq(clinicas.id, clinicaId));
      const hoje = dataLocal(ctx.agora(), clinica!.fuso);
      const data = req.body?.data ?? somarDias(hoje, 1);
      if (!dataReal(data) || data < hoje) {
        throw new ErroAgenda(422, 'data_invalida', 'Informe uma data válida (YYYY-MM-DD) de hoje em diante.');
      }
      return enviarConfirmacoes(ctx, clinicaId, data);
    },
  );
}
