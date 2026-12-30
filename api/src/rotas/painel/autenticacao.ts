import type { FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import { clinicas, usuarios } from '../../db/schema.js';
import type { Contexto } from '../../servicos/contexto.js';
import { lerCookie, NOME_COOKIE, verificarToken } from '../../servicos/sessao.js';

export interface SessaoPainel {
  usuario: { id: string; nome: string; email: string; papel: 'admin' | 'recepcao' };
  clinica: { id: string; nome: string };
  /** Sempre vem da sessão, nunca do cliente. */
  clinicaId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    sessao: SessaoPainel | null;
  }
}

/** Sessão do cookie, conferida no banco (usuário removido perde o acesso na hora); `null` se ausente ou inválida. */
export async function buscarSessao(ctx: Contexto, segredo: string, cabecalhoCookie: string | undefined): Promise<SessaoPainel | null> {
  const token = lerCookie(cabecalhoCookie, NOME_COOKIE);
  const usuarioId = token ? verificarToken(segredo, token, ctx.agora()) : null;
  if (!usuarioId) return null;
  const [u] = await ctx.db
    .select({
      id: usuarios.id,
      nome: usuarios.nome,
      email: usuarios.email,
      papel: usuarios.papel,
      clinicaId: usuarios.clinica_id,
      clinicaNome: clinicas.nome,
    })
    .from(usuarios)
    .innerJoin(clinicas, eq(clinicas.id, usuarios.clinica_id))
    .where(eq(usuarios.id, usuarioId));
  if (!u) return null;
  return {
    usuario: { id: u.id, nome: u.nome, email: u.email, papel: u.papel },
    clinica: { id: u.clinicaId, nome: u.clinicaNome },
    clinicaId: u.clinicaId,
  };
}

/** Hook onRequest que exige a sessão do painel (401 nao_autenticado) e preenche `req.sessao`. */
export function exigirSessao(ctx: Contexto, segredo: string) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    const sessao = await buscarSessao(ctx, segredo, req.headers.cookie);
    if (!sessao) return reply.code(401).send({ erro: 'nao_autenticado' });
    req.sessao = sessao;
  };
}
