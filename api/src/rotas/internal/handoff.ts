import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { MOTIVOS_HANDOFF, registrarHandoff } from '../../servicos/painel-conversas.js';
import type { OpcoesInternas } from './index.js';

const esquemaErro = z.object({ erro: z.string() });

export async function rotasInternasHandoff(app: FastifyInstance, { ctx }: OpcoesInternas) {
  app.withTypeProvider<ZodTypeProvider>().post(
    '/handoff',
    {
      schema: {
        summary: 'Transfere a conversa para a recepção (tool transferir_humano)',
        description:
          'Marca a conversa como `humano` (origem `bot`), guarda motivo, resumo e momento e avisa o painel em tempo real. ' +
          'Idempotente. Depois de chamar, o agente ainda envia UMA última mensagem ao paciente por `POST /internal/mensagens`, ' +
          'que é gravada e enviada mesmo com a conversa em modo humano.',
        tags: ['internal'],
        security: [{ internalToken: [] }],
        body: z.object({
          conversaId: z.uuid(),
          clinicaId: z.uuid(),
          motivo: z.enum(MOTIVOS_HANDOFF),
          resumo: z.string().trim().min(1).max(1000).describe('Resumo para a recepção'),
        }),
        response: { 200: z.object({ conversaId: z.string(), modo: z.literal('humano') }), 401: esquemaErro, 404: esquemaErro },
      },
    },
    async (req) => registrarHandoff(ctx, req.body),
  );
}
