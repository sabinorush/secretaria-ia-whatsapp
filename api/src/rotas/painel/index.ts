import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import bcrypt from 'bcryptjs';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Env } from '../../config.js';
import { usuarios } from '../../db/schema.js';
import type { Contexto } from '../../servicos/contexto.js';
import {
  cookieSessao,
  cookieSessaoExpirado,
  criarToken,
  LimitadorLogin,
} from '../../servicos/sessao.js';
import { exigirSessao } from './autenticacao.js';
import { rotasPainelAgenda } from './agenda.js';
import { rotasPainelConfirmacoes } from './confirmacoes.js';
import { rotasPainelIndicadores } from './indicadores.js';
import { rotasPainelConhecimento } from './conhecimento.js';
import { rotasPainelConversas } from './conversas.js';
import { rotasPainelEventos } from './eventos.js';
import { esquemaErro, esquemaUsuario } from './schemas.js';

export interface OpcoesPainel {
  env: Env;
  ctx: Contexto;
  /** Segredo de assinatura da sessão (resolvido uma vez em app.ts, compartilhado com o simulador). */
  segredo: string;
}

export type { SessaoPainel } from './autenticacao.js';

// Hash descartável: o e-mail inexistente também paga o custo do bcrypt, para o tempo não revelar se o e-mail existe
const HASH_FALSO = bcrypt.hashSync('senha-que-nunca-sera-valida', 10);

/** Rotas `/painel/*`: login por e-mail e senha, sessão em cookie assinado e rotas protegidas da clínica da sessão. */
export async function rotasPainel(app: FastifyInstance, { env, ctx, segredo }: OpcoesPainel) {
  const rota = app.withTypeProvider<ZodTypeProvider>();
  const seguro = env.NODE_ENV === 'production';
  const limitador = new LimitadorLogin();

  // ---------- públicas ----------
  rota.post(
    '/login',
    {
      schema: {
        summary: 'Login do painel (e-mail e senha); define o cookie de sessão `sessao`',
        tags: ['painel'],
        body: z.object({ email: z.string().trim().min(1).max(255), senha: z.string().min(1).max(200) }),
        response: {
          200: z.object({ usuario: esquemaUsuario }),
          401: z.object({ erro: z.literal('credenciais_invalidas') }),
          429: z.object({ erro: z.literal('muitas_tentativas') }),
        },
      },
    },
    async (req, reply) => {
      const email = req.body.email.toLowerCase();
      const chave = `${req.ip}|${email}`;
      const agora = ctx.agora();
      if (limitador.bloqueado(chave, agora.getTime())) {
        return reply.code(429).header('retry-after', '900').send({ erro: 'muitas_tentativas' as const });
      }
      const [u] = await ctx.db.select().from(usuarios).where(eq(sql`lower(${usuarios.email})`, email)).limit(1);
      const confere = await bcrypt.compare(req.body.senha, u?.senha_hash ?? HASH_FALSO);
      if (!u || !confere) {
        limitador.registrarFalha(chave, agora.getTime());
        return reply.code(401).send({ erro: 'credenciais_invalidas' as const });
      }
      limitador.registrarSucesso(chave);
      reply.header('set-cookie', cookieSessao(criarToken(segredo, u.id, agora), seguro));
      return { usuario: { id: u.id, nome: u.nome, email: u.email, papel: u.papel } };
    },
  );

  // Aberto de propósito: sair com a sessão já expirada também precisa apagar o cookie (idempotente, sem efeito colateral)
  rota.post(
    '/logout',
    { schema: { summary: 'Encerra a sessão e apaga o cookie', tags: ['painel'], response: { 204: z.null() } } },
    async (_req, reply) => {
      return reply.code(204).header('set-cookie', cookieSessaoExpirado(seguro)).send(null);
    },
  );

  // ---------- protegidas ----------
  await app.register(async (protegidas) => {
    protegidas.addHook('onRequest', exigirSessao(ctx, segredo));

    protegidas.withTypeProvider<ZodTypeProvider>().get(
      '/eu',
      {
        schema: {
          summary: 'Usuário logado e sua clínica',
          tags: ['painel'],
          security: [{ cookieSessao: [] }],
          response: {
            200: z.object({ usuario: esquemaUsuario, clinica: z.object({ id: z.string(), nome: z.string() }) }),
            401: esquemaErro,
          },
        },
      },
      async (req) => ({ usuario: req.sessao!.usuario, clinica: req.sessao!.clinica }),
    );

    await protegidas.register(rotasPainelConversas, { ctx });
    await protegidas.register(rotasPainelEventos, { ctx });
    await protegidas.register(rotasPainelAgenda, { ctx });
    await protegidas.register(rotasPainelConhecimento, { ctx });
    await protegidas.register(rotasPainelConfirmacoes, { ctx });
    await protegidas.register(rotasPainelIndicadores, { ctx });
  });
}
