import { createHmac, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Env } from '../config.js';
import { resolverClinica } from '../servicos/clinicas.js';
import type { Contexto } from '../servicos/contexto.js';
import { receberMensagem } from '../servicos/mensagens.js';

declare module 'fastify' {
  interface FastifyRequest {
    /** Corpo bruto da requisição, preservado nas rotas do webhook para validar a assinatura. */
    rawBody?: Buffer;
  }
}

/** Compara strings em tempo constante (evita vazar o tamanho do prefixo correto). */
function iguaisSeguro(a: string, b: string): boolean {
  const ha = createHmac('sha256', 'cmp').update(a).digest();
  const hb = createHmac('sha256', 'cmp').update(b).digest();
  return timingSafeEqual(ha, hb);
}

/** Valida `X-Hub-Signature-256` = "sha256=" + HMAC-SHA256(corpo bruto, app secret). */
export function assinaturaValida(corpo: Buffer | undefined, cabecalho: unknown, segredo: string): boolean {
  if (!segredo || !corpo || typeof cabecalho !== 'string') return false;
  const esperado = createHmac('sha256', segredo).update(corpo).digest('hex');
  const recebido = cabecalho.startsWith('sha256=') ? cabecalho.slice('sha256='.length) : '';
  const bufEsperado = Buffer.from(esperado, 'utf8');
  const bufRecebido = Buffer.from(recebido, 'utf8');
  return bufEsperado.length === bufRecebido.length && timingSafeEqual(bufEsperado, bufRecebido);
}

export interface OpcoesWebhook {
  env: Env;
  ctx: Contexto;
  /** Processamentos em andamento (a resposta HTTP não espera por eles); útil para testes e encerramento. */
  emAndamento: Set<Promise<void>>;
}

const esquemaErro = z.object({ erro: z.string() });

export async function rotasWebhook(app: FastifyInstance, { env, ctx, emAndamento }: OpcoesWebhook) {
  const rota = app.withTypeProvider<ZodTypeProvider>();

  // Preserva o corpo bruto (Buffer) apenas neste escopo: o HMAC é calculado sobre os bytes originais.
  app.addContentTypeParser('application/json', { parseAs: 'buffer' }, (req, corpo, feito) => {
    req.rawBody = corpo as Buffer;
    try {
      feito(null, corpo.length > 0 ? JSON.parse((corpo as Buffer).toString('utf8')) : {});
    } catch {
      feito(Object.assign(new Error('JSON inválido'), { statusCode: 400 }), undefined);
    }
  });

  rota.get(
    '/webhook',
    {
      schema: {
        summary: 'Verificação do webhook (handshake da Meta)',
        tags: ['webhook'],
        querystring: z.object({
          'hub.mode': z.string().optional(),
          'hub.verify_token': z.string().optional(),
          'hub.challenge': z.string().optional(),
        }),
        response: { 200: z.string(), 403: esquemaErro },
      },
    },
    async (req, reply) => {
      const q = req.query;
      const ok =
        q['hub.mode'] === 'subscribe' &&
        env.WHATSAPP_VERIFY_TOKEN !== '' &&
        iguaisSeguro(q['hub.verify_token'] ?? '', env.WHATSAPP_VERIFY_TOKEN);
      if (!ok) return reply.code(403).send({ erro: 'Verificação recusada' });
      return reply.type('text/plain').send(q['hub.challenge'] ?? '');
    },
  );

  rota.post(
    '/webhook',
    {
      schema: {
        summary: 'Recebe eventos do WhatsApp Cloud API (assinados com X-Hub-Signature-256)',
        tags: ['webhook'],
        body: z.looseObject({}),
        response: { 200: z.object({ status: z.literal('ok') }), 401: esquemaErro },
      },
      // Antes da validação do corpo: assinatura inválida é sempre 401.
      preValidation: async (req, reply) => {
        if (!assinaturaValida(req.rawBody, req.headers['x-hub-signature-256'], env.WHATSAPP_APP_SECRET)) {
          return reply.code(401).send({ erro: 'Assinatura inválida' });
        }
      },
    },
    async (req, reply) => {
      const provider = ctx.providers('cloud');
      const recebidas = provider.receberWebhook(req.body);

      // Responde 200 já; o processamento segue em segundo plano (a Meta reenvia se demorarmos).
      const trabalho = (async () => {
        for (const mensagem of recebidas) {
          try {
            // Ponto de resolução da clínica: ver servicos/clinicas.ts
            const clinica = await resolverClinica(ctx.db, {
              phoneNumberId: mensagem.phoneNumberId,
              telefoneExibicao: mensagem.telefoneExibicao,
            });
            await receberMensagem(ctx, { clinicaId: clinica.id, provider: 'cloud', mensagem });
          } catch (erro) {
            ctx.log.error({ err: erro, whatsappMessageId: mensagem.whatsappMessageId }, 'Falha ao processar mensagem do webhook');
          }
        }
      })();
      emAndamento.add(trabalho);
      void trabalho.finally(() => emAndamento.delete(trabalho));

      return reply.code(200).send({ status: 'ok' as const });
    },
  );
}
