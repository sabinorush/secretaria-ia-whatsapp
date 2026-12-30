import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { registrarResposta } from '../../servicos/mensagens.js';
import type { OpcoesInternas } from './index.js';

const esquemaErro = z.object({ erro: z.string() });

export async function rotasInternasMensagens(app: FastifyInstance, { ctx }: OpcoesInternas) {
  app.withTypeProvider<ZodTypeProvider>().post(
    '/mensagens',
    {
      schema: {
        summary: 'Registra a resposta do bot, marca as pendentes como processadas e envia ao paciente',
        description:
          'Se a recepção assumiu a conversa pelo painel enquanto o job rodava, a resposta é DESCARTADA (não grava nem envia): ' +
          'responde 200 com `descartada: true` e a trava é liberada. Após um handoff do próprio bot a mensagem é gravada e enviada normalmente.',
        tags: ['internal'],
        security: [{ internalToken: [] }],
        body: z.object({
          conversaId: z.uuid(),
          conteudo: z.string().min(1).max(4096),
          // Última mensagem do paciente considerada pelo agente; as anteriores (por criado_em) viram processadas
          ateMensagemId: z.uuid(),
          toolCalls: z.unknown().optional(),
        }),
        response: { 200: z.object({ id: z.string(), descartada: z.boolean().optional() }), 401: esquemaErro, 404: esquemaErro, 422: esquemaErro },
      },
    },
    async (req) => registrarResposta(ctx, req.body),
  );
}
