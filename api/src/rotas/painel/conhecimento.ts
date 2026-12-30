import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Contexto } from '../../servicos/contexto.js';
import { atualizarDocumento, criarDocumento, excluirDocumento, listarDocumentos } from '../../servicos/painel-conhecimento.js';
import { comumPainel, esquemaErro, esquemaErroMensagem } from './schemas.js';

const documento = z.object({
  id: z.string(),
  titulo: z.string(),
  conteudo: z.string(),
  origem: z.enum(['faq', 'procedimento']),
  indexado: z.boolean(),
  atualizadoEm: z.string(),
});

const corpo = z.object({ titulo: z.string().trim().min(1).max(200), conteudo: z.string().trim().min(1).max(10000) });

export async function rotasPainelConhecimento(app: FastifyInstance, { ctx }: { ctx: Contexto }) {
  const rota = app.withTypeProvider<ZodTypeProvider>();

  rota.get(
    '/conhecimento',
    {
      schema: {
        ...comumPainel,
        summary: 'Documentos da base de conhecimento (FAQ e procedimentos gerados)',
        response: { 200: z.object({ documentos: z.array(documento) }), 401: esquemaErro },
      },
    },
    async (req) => ({ documentos: await listarDocumentos(ctx.db, ctx.embedder, req.sessao!.clinicaId) }),
  );

  rota.post(
    '/conhecimento',
    {
      schema: {
        ...comumPainel,
        summary: 'Cria um documento do FAQ e o indexa na hora',
        body: corpo,
        response: { 201: z.object({ documento }), 401: esquemaErro, 409: esquemaErroMensagem, 422: esquemaErroMensagem },
      },
    },
    async (req, reply) => {
      const d = await criarDocumento(ctx.db, ctx.embedder, req.sessao!.clinicaId, req.body);
      return reply.code(201).send({ documento: d });
    },
  );

  rota.put(
    '/conhecimento/:id',
    {
      schema: {
        ...comumPainel,
        summary: 'Edita um documento do FAQ e o reindexa na hora (documentos gerados dos procedimentos são somente leitura)',
        params: z.object({ id: z.uuid() }),
        body: corpo,
        response: {
          200: z.object({ documento }),
          401: esquemaErro,
          404: esquemaErroMensagem,
          409: esquemaErroMensagem,
          422: esquemaErroMensagem,
        },
      },
    },
    async (req) => ({ documento: await atualizarDocumento(ctx.db, ctx.embedder, req.sessao!.clinicaId, req.params.id, req.body) }),
  );

  rota.delete(
    '/conhecimento/:id',
    {
      schema: {
        ...comumPainel,
        summary: 'Exclui um documento do FAQ',
        params: z.object({ id: z.uuid() }),
        response: { 204: z.null(), 401: esquemaErro, 404: esquemaErroMensagem, 409: esquemaErroMensagem },
      },
    },
    async (req, reply) => {
      await excluirDocumento(ctx.db, req.sessao!.clinicaId, req.params.id);
      return reply.code(204).send(null);
    },
  );
}
