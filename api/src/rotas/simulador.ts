import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import type { Env } from '../config.js';
import { resolverClinica } from '../servicos/clinicas.js';
import type { Contexto } from '../servicos/contexto.js';
import { historicoSimulador } from '../servicos/conversas.js';
import { ErroNegocio } from '../servicos/erros.js';
import { interpretarBotao, tituloDoBotao } from '../servicos/confirmacao.js';
import { receberMensagem } from '../servicos/mensagens.js';
import { LimitadorJanela } from '../servicos/sessao.js';
import { exigirSessao } from './painel/autenticacao.js';
import { PAGINA_SIMULADOR } from './simulador-pagina.js';

/** Normaliza o telefone digitado: só dígitos, 8 a 15 (padrão E.164 sem o "+"). */
const telefoneSimulado = z
  .string()
  .transform((v) => v.replace(/\D/g, ''))
  .refine((v) => v.length >= 8 && v.length <= 15, 'Telefone deve ter de 8 a 15 dígitos');

const esquemaErro = z.object({ erro: z.string() });

/**
 * Simulador. Com `SIMULADOR_EXIGE_LOGIN` (padrão em produção) as rotas exigem a sessão do painel (401 nao_autenticado),
 * a clínica vem da sessão e a página HTML antiga responde 404: o simulador aciona o agente, que consome a cota do Claude
 * do dono da clínica. Com ou sem login, `SIMULADOR_LIMITE_MENSAGENS` limita as mensagens por sessão (ou por IP, sem
 * login) em `SIMULADOR_LIMITE_JANELA_MIN` minutos (429 muitas_mensagens).
 */
export async function rotasSimulador(app: FastifyInstance, { ctx, env, segredo }: { ctx: Contexto; env: Env; segredo: string }) {
  const rota = app.withTypeProvider<ZodTypeProvider>();
  const exigeLogin = env.SIMULADOR_EXIGE_LOGIN;
  const limitador = new LimitadorJanela(env.SIMULADOR_LIMITE_MENSAGENS, env.SIMULADOR_LIMITE_JANELA_MIN * 60_000);
  const sessao = exigirSessao(ctx, segredo);
  const preHandlerSessao = exigeLogin ? { onRequest: sessao } : {};
  const clinicaDe = async (req: { sessao: { clinicaId: string } | null }) => req.sessao?.clinicaId ?? (await resolverClinica(ctx.db)).id;

  rota.get('/simulador', { schema: { hide: true } }, async (_req, reply) => {
    if (exigeLogin) return reply.code(404).send({ erro: 'Não encontrado' });
    return reply.type('text/html; charset=utf-8').send(PAGINA_SIMULADOR);
  });

  rota.post(
    '/simulador/mensagens',
    {
      ...preHandlerSessao,
      schema: {
        summary: 'Envia uma mensagem como paciente pelo simulador (mesmo fluxo do webhook)',
        tags: ['simulador'],
        description: 'Envie exatamente um entre `texto` e `botaoId` (toque num botão da confirmação D-1, ex.: `confirmar:<consultaId>`).',
        body: z
          .object({
            telefone: telefoneSimulado,
            nome: z.string().trim().max(80).optional(),
            texto: z.string().trim().min(1).max(4000).optional(),
            botaoId: z.string().trim().min(1).max(200).optional(),
          })
          .refine((b) => (b.texto === undefined) !== (b.botaoId === undefined), 'Informe exatamente um entre texto e botaoId')
          .refine((b) => b.botaoId === undefined || interpretarBotao(b.botaoId) !== null, 'botaoId inválido (use confirmar:<id> ou remarcar:<id>)'),
        response: {
          200: z.object({
            conversaId: z.string(),
            mensagemId: z.string(),
            enfileirada: z.boolean(),
          }),
          401: esquemaErro,
          429: z.object({ erro: z.literal('muitas_mensagens') }),
        },
      },
    },
    async (req, reply) => {
      if (!limitador.consumir(req.sessao?.usuario.id ?? req.ip, ctx.agora().getTime())) {
        return reply.code(429).send({ erro: 'muitas_mensagens' as const });
      }
      const { telefone, nome, texto, botaoId } = req.body;
      const acao = interpretarBotao(botaoId);
      const clinicaId = await clinicaDe(req);
      const r = await receberMensagem(ctx, {
        clinicaId,
        provider: 'simulador',
        nomePaciente: nome || undefined,
        mensagem: acao
          ? { telefone, texto: tituloDoBotao(acao.tipo), whatsappMessageId: null, tipoOriginal: 'button', botaoId }
          : { telefone, texto: texto!, whatsappMessageId: null, tipoOriginal: 'text' },
      });
      if (!r.conversaId || !r.mensagemId) throw new ErroNegocio(500, 'Falha ao gravar a mensagem');
      return { conversaId: r.conversaId, mensagemId: r.mensagemId, enfileirada: r.enfileirada };
    },
  );

  rota.get(
    '/simulador/conversas/:telefone/mensagens',
    {
      ...preHandlerSessao,
      schema: {
        summary: 'Histórico da conversa do simulador para um telefone',
        tags: ['simulador'],
        params: z.object({ telefone: telefoneSimulado }),
        response: {
          200: z.object({
            conversaId: z.string().nullable(),
            modo: z.enum(['bot', 'humano']).nullable(),
            mensagens: z.array(
              z.object({
                id: z.string(),
                autor: z.enum(['paciente', 'bot', 'humano']),
                conteudo: z.string(),
                criado_em: z.string(),
                processada: z.boolean(),
                botoes: z.array(z.object({ id: z.string(), titulo: z.string() })).nullable(),
              }),
            ),
          }),
          400: esquemaErro,
          401: esquemaErro,
        },
      },
    },
    async (req) => {
      const h = await historicoSimulador(ctx.db, await clinicaDe(req), req.params.telefone);
      return { ...h, mensagens: h.mensagens.map((m) => ({ ...m, criado_em: m.criado_em.toISOString() })) };
    },
  );
}
