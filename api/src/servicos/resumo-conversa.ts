import { and, desc, eq, ilike, inArray, or, sql, type SQL } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { conversas, mensagens, pacientes } from '../db/schema.js';
import type { Contexto } from './contexto.js';

export interface MensagemDto {
  id: string;
  autor: 'paciente' | 'bot' | 'humano';
  conteudo: string;
  criadoEm: string;
  toolCalls: unknown | null;
  /** Botões de resposta rápida enviados junto (confirmação D-1), ou null. */
  botoes: { id: string; titulo: string }[] | null;
}

export interface ConversaResumo {
  id: string;
  modo: 'bot' | 'humano';
  provider: 'cloud' | 'simulador';
  paciente: { id: string; nome: string | null; telefone: string };
  ultimaMensagem: { conteudo: string; autor: 'paciente' | 'bot' | 'humano'; criadoEm: string } | null;
  ultimaMensagemEm: string | null;
  aguardandoHumano: boolean;
  janelaAberta: boolean;
  handoff: { origem: 'bot' | 'painel'; motivo: string | null; resumo: string | null; em: string } | null;
}

export function paraMensagemDto(m: {
  id: string;
  autor: 'paciente' | 'bot' | 'humano';
  conteudo: string;
  criado_em: Date;
  tool_calls: unknown;
  botoes: unknown;
}): MensagemDto {
  return {
    id: m.id,
    autor: m.autor,
    conteudo: m.conteudo,
    criadoEm: m.criado_em.toISOString(),
    toolCalls: m.tool_calls ?? null,
    botoes: (m.botoes as MensagemDto['botoes']) ?? null,
  };
}

const colunasMensagem = {
  id: mensagens.id,
  autor: mensagens.autor,
  conteudo: mensagens.conteudo,
  criado_em: mensagens.criado_em,
  tool_calls: mensagens.tool_calls,
  botoes: mensagens.botoes,
};

/** Escapa os curingas do LIKE para a busca por texto literal. */
const escaparLike = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);

export interface FiltrosConversas {
  clinicaId: string;
  conversaId?: string;
  modo?: 'bot' | 'humano';
  busca?: string;
  limite?: number;
}

/** Instante da última mensagem (qualquer autor), ou a criação da conversa se ainda não tem mensagens. */
const ultimaAtividade = sql`coalesce((select max(m.criado_em) from mensagens m where m.conversa_id = ${conversas.id}), ${conversas.criado_em})`;

/**
 * Resumos de conversas da clínica, da mais recente para a mais antiga. Toda consulta filtra por `clinica_id`
 * (vindo da sessão, nunca do cliente).
 */
export async function listarResumos(
  db: Db,
  agora: Date,
  { clinicaId, conversaId, modo, busca, limite = 100 }: FiltrosConversas,
): Promise<ConversaResumo[]> {
  const condicoes: (SQL | undefined)[] = [eq(conversas.clinica_id, clinicaId)];
  if (conversaId) condicoes.push(eq(conversas.id, conversaId));
  if (modo) condicoes.push(eq(conversas.modo, modo));
  const termo = busca?.trim();
  if (termo) {
    const digitos = termo.replace(/\D/g, '');
    condicoes.push(
      or(
        ilike(pacientes.nome, `%${escaparLike(termo)}%`),
        digitos ? ilike(pacientes.telefone, `%${digitos}%`) : undefined,
      ),
    );
  }

  const linhas = await db
    .select({
      id: conversas.id,
      modo: conversas.modo,
      provider: conversas.provider,
      janelaExpiraEm: conversas.janela_expira_em,
      ultimaMensagemEmColuna: conversas.ultima_mensagem_em,
      criadoEm: conversas.criado_em,
      handoffOrigem: conversas.handoff_origem,
      handoffMotivo: conversas.handoff_motivo,
      handoffResumo: conversas.handoff_resumo,
      handoffEm: conversas.handoff_em,
      pacienteId: pacientes.id,
      pacienteNome: pacientes.nome,
      pacienteTelefone: pacientes.telefone,
    })
    .from(conversas)
    .innerJoin(pacientes, eq(pacientes.id, conversas.paciente_id))
    .where(and(...condicoes))
    .orderBy(desc(ultimaAtividade))
    .limit(limite);
  if (linhas.length === 0) return [];

  const ultimas = await db
    .selectDistinctOn([mensagens.conversa_id], {
      conversaId: mensagens.conversa_id,
      conteudo: mensagens.conteudo,
      autor: mensagens.autor,
      criadoEm: mensagens.criado_em,
    })
    .from(mensagens)
    .where(
      and(
        eq(mensagens.clinica_id, clinicaId),
        inArray(
          mensagens.conversa_id,
          linhas.map((l) => l.id),
        ),
      ),
    )
    .orderBy(mensagens.conversa_id, desc(mensagens.criado_em));
  const porConversa = new Map(ultimas.map((u) => [u.conversaId, u]));

  return linhas.map((l) => {
    const u = porConversa.get(l.id);
    const ultimaMensagem = u ? { conteudo: u.conteudo, autor: u.autor, criadoEm: u.criadoEm.toISOString() } : null;
    return {
      id: l.id,
      modo: l.modo,
      provider: l.provider,
      paciente: { id: l.pacienteId, nome: l.pacienteNome, telefone: l.pacienteTelefone },
      ultimaMensagem,
      ultimaMensagemEm: ultimaMensagem?.criadoEm ?? l.ultimaMensagemEmColuna?.toISOString() ?? null,
      aguardandoHumano: l.modo === 'humano' && u?.autor === 'paciente',
      janelaAberta: l.provider === 'simulador' ? true : !!l.janelaExpiraEm && l.janelaExpiraEm.getTime() > agora.getTime(),
      handoff:
        l.modo === 'humano'
          ? {
              origem: l.handoffOrigem ?? 'painel',
              motivo: l.handoffMotivo,
              resumo: l.handoffResumo,
              em: (l.handoffEm ?? l.ultimaMensagemEmColuna ?? l.criadoEm).toISOString(),
            }
          : null,
    };
  });
}

export async function resumoDaConversa(db: Db, agora: Date, clinicaId: string, conversaId: string): Promise<ConversaResumo | null> {
  return (await listarResumos(db, agora, { clinicaId, conversaId, limite: 1 }))[0] ?? null;
}

/** Últimas `limite` mensagens da conversa, em ordem cronológica. */
export async function ultimasMensagens(db: Db, clinicaId: string, conversaId: string, limite = 200): Promise<MensagemDto[]> {
  const linhas = await db
    .select(colunasMensagem)
    .from(mensagens)
    .where(and(eq(mensagens.clinica_id, clinicaId), eq(mensagens.conversa_id, conversaId)))
    .orderBy(desc(mensagens.criado_em), desc(mensagens.id))
    .limit(limite);
  return linhas.reverse().map(paraMensagemDto);
}

/**
 * Publica no painel (SSE) o que mudou numa conversa. Chamar SEMPRE depois do commit. Nunca propaga erro:
 * falhar em notificar o painel não pode falhar o recebimento nem o envio da mensagem.
 * `mensagemId` opcional: quando informado, emite também o evento `mensagem`.
 */
export async function publicarEventos(
  ctx: Pick<Contexto, 'db' | 'eventos' | 'agora' | 'log'>,
  { clinicaId, conversaId, mensagemId }: { clinicaId: string; conversaId: string; mensagemId?: string },
): Promise<void> {
  if (!ctx.eventos.temAssinantes(clinicaId)) return;
  try {
    if (mensagemId) {
      const [m] = await ctx.db
        .select(colunasMensagem)
        .from(mensagens)
        .where(and(eq(mensagens.id, mensagemId), eq(mensagens.clinica_id, clinicaId)));
      if (m) ctx.eventos.emitir(clinicaId, { tipo: 'mensagem', conversaId, mensagem: paraMensagemDto(m) });
    }
    const conversa = await resumoDaConversa(ctx.db, ctx.agora(), clinicaId, conversaId);
    if (conversa) ctx.eventos.emitir(clinicaId, { tipo: 'conversa', conversa });
  } catch (erro) {
    ctx.log.error({ err: erro, conversaId }, 'Falha ao publicar evento do painel');
  }
}
