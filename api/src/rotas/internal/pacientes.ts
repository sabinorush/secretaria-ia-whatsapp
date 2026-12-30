import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { buscarOuCriarPaciente } from '../../servicos/pacientes.js';
import type { OpcoesInternas } from './index.js';

const esquemaErro = z.object({ erro: z.string() });

export async function rotasInternasPacientes(app: FastifyInstance, { ctx }: OpcoesInternas) {
  app.withTypeProvider<ZodTypeProvider>().post(
    '/pacientes',
    {
      schema: {
        summary: 'Busca o paciente por clínica + telefone ou cria (tool buscar_paciente)',
        tags: ['internal'],
        security: [{ internalToken: [] }],
        body: z.object({
          clinicaId: z.uuid(),
          telefone: z.string().min(8).max(30),
          nome: z.string().trim().min(1).max(120).nullish(),
        }),
        response: {
          200: z.object({
            id: z.string(),
            nome: z.string().nullable(),
            telefone: z.string(),
            criado: z.boolean(),
          }),
          401: esquemaErro,
          404: esquemaErro,
          422: esquemaErro,
        },
      },
    },
    async (req) => buscarOuCriarPaciente(ctx.db, req.body),
  );
}
