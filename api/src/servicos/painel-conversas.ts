import { and, count, eq, isNull, sql } from 'drizzle-orm';
import { conversas, handoffs, mensagens, pacientes } from '../db/schema.js';
import type { Contexto } from './contexto.js';
import { ErroAgenda, ErroNegocio } from './erros.js';
import { enfileirarSeguro } from './mensagens.js';
import {
  paraMensagemDto,
  publicarEventos,
  resumoDaConversa,
  ultimasMensagens,
  type ConversaResumo,
  type MensagemDto,
} from './resumo-conversa.js';

export const MOTIVOS_HANDOFF = ['pedido_paciente', 'urgencia', 'reclamacao', 'duvida_clinica', 'nao_entendi', 'outro'] as const;
export type MotivoHandoff = (typeof MOTIVOS_HANDOFF)[number];

const naoEncontrada = () => new ErroNegocio(404, 'conversa_nao_encontrada');

export async function detalharConversa(
  ctx: Contexto,
  clinicaId: string,
  conversaId: string,
): Promise<{ conversa: ConversaResumo; mensagens: MensagemDto[] }> {
  const conversa = await resumoDaConversa(ctx.db, ctx.agora(), clinicaId, conversaId);
  if (!conversa) throw naoEncontrada();
  return { conversa, mensagens: await ultimasMensagens(ctx.db, clinicaId, conversaId, 200) };
}

async function resumoOu404(ctx: Contexto, clinicaId: string, conversaId: string): Promise<ConversaResumo> {
  const conversa = await resumoDaConversa(ctx.db, ctx.agora(), clinicaId, conversaId);
  if (!conversa) throw naoEncontrada();
  return conversa;
}

/**
 * "Assumir": passa a conversa para o modo humano (origem `painel`). Idempotente: se já está em modo
 * humano (inclusive por handoff do bot) nada muda e o handoff original é preservado.
 */
export async function assumirConversa(ctx: Contexto, clinicaId: string, conversaId: string): Promise<ConversaResumo> {
  const alteradas = await ctx.db.transaction(async (tx) => {
    const r = await tx
      .update(conversas)
      .set({
        modo: 'humano',
        handoff_origem: 'painel',
        handoff_motivo: null,
        handoff_resumo: null,
        handoff_em: sql`clock_timestamp()`,
      })
      .where(and(eq(conversas.id, conversaId), eq(conversas.clinica_id, clinicaId), eq(conversas.modo, 'bot')))
      .returning({ id: conversas.id });
    // histórico (indicadores): uma linha por transferência, aberta aqui e encerrada ao devolver
    if (r.length > 0) await tx.insert(handoffs).values({ clinica_id: clinicaId, conversa_id: conversaId, origem: 'painel', iniciado_em: sql`clock_timestamp()` });
    return r;
  });
  const conversa = await resumoOu404(ctx, clinicaId, conversaId);
  if (alteradas.length > 0) await publicarEventos(ctx, { clinicaId, conversaId });
  return conversa;
}

/**
 * "Devolver ao bot": volta para o modo bot e, se há mensagens do paciente não processadas, enfileira o
 * job para o agente retomar com o histórico. Idempotente: só a transição humano -> bot enfileira.
 */
export async function devolverConversa(ctx: Contexto, clinicaId: string, conversaId: string): Promise<ConversaResumo> {
  const alteradas = await ctx.db.transaction(async (tx) => {
    const r = await tx
      .update(conversas)
      .set({ modo: 'bot', handoff_origem: null, handoff_motivo: null, handoff_resumo: null, handoff_em: null })
      .where(and(eq(conversas.id, conversaId), eq(conversas.clinica_id, clinicaId), eq(conversas.modo, 'humano')))
      .returning({ id: conversas.id });
    if (r.length > 0) {
      await tx
        .update(handoffs)
        .set({ encerrado_em: sql`clock_timestamp()` })
        .where(and(eq(handoffs.conversa_id, conversaId), isNull(handoffs.encerrado_em)));
    }
    return r;
  });
  const conversa = await resumoOu404(ctx, clinicaId, conversaId);
  if (alteradas.length > 0) {
    const [{ pendentes } = { pendentes: 0 }] = await ctx.db
      .select({ pendentes: count() })
      .from(mensagens)
      .where(and(eq(mensagens.conversa_id, conversaId), eq(mensagens.autor, 'paciente'), isNull(mensagens.processada_em)));
    // Com a trava ativa há um job em andamento, que re-enfileira o que sobrar ao responder
    if (pendentes > 0 && !(await ctx.fila.travaAtiva(conversaId).catch(() => false))) {
      await enfileirarSeguro(ctx, conversaId, clinicaId);
    }
    await publicarEventos(ctx, { clinicaId, conversaId });
  }
  return conversa;
}

/**
 * Resposta da recepção: envia pelo provider da conversa, grava com autor `humano` e marca como processadas
 * as mensagens pendentes do paciente. O envio vem ANTES da gravação: se o provider falhar, nada é gravado e
 * a recepção vê o erro (502) em vez de uma mensagem que o paciente nunca recebeu.
 */
export async function enviarMensagemHumana(
  ctx: Contexto,
  clinicaId: string,
  conversaId: string,
  conteudo: string,
): Promise<MensagemDto> {
  const [conversa] = await ctx.db
    .select({
      modo: conversas.modo,
      provider: conversas.provider,
      janelaExpiraEm: conversas.janela_expira_em,
      telefone: pacientes.telefone,
    })
    .from(conversas)
    .innerJoin(pacientes, eq(pacientes.id, conversas.paciente_id))
    .where(and(eq(conversas.id, conversaId), eq(conversas.clinica_id, clinicaId)));
  if (!conversa) throw naoEncontrada();

  if (conversa.modo !== 'humano') {
    throw new ErroAgenda(409, 'conversa_em_modo_bot', 'A conversa está em modo bot. Assuma a conversa antes de responder.');
  }
  if (conversa.provider === 'cloud' && (!conversa.janelaExpiraEm || conversa.janelaExpiraEm.getTime() <= ctx.agora().getTime())) {
    throw new ErroAgenda(
      409,
      'fora_da_janela',
      'Passaram mais de 24 horas da última mensagem do paciente: o WhatsApp só permite enviar um template aprovado agora.',
    );
  }

  let whatsappMessageId: string | null = null;
  try {
    const r = await ctx.providers(conversa.provider).enviarTexto(conversa.telefone, conteudo);
    whatsappMessageId = r.whatsappMessageId ?? null;
  } catch (erro) {
    ctx.log.error({ err: erro, conversaId }, 'Falha ao enviar a mensagem da recepção pelo provider');
    throw new ErroAgenda(502, 'falha_no_envio', 'Não foi possível enviar a mensagem pelo WhatsApp. Tente novamente.');
  }

  const nova = await ctx.db.transaction(async (tx) => {
    const [m] = await tx
      .insert(mensagens)
      .values({
        clinica_id: clinicaId,
        conversa_id: conversaId,
        autor: 'humano',
        conteudo,
        whatsapp_message_id: whatsappMessageId,
        criado_em: sql`clock_timestamp()`,
      })
      .returning();
    if (!m) throw new Error('Falha ao gravar a mensagem');
    // O humano respondeu: o bot não deve retomar essas mensagens ao ser acionado de novo
    await tx
      .update(mensagens)
      .set({ processada_em: sql`clock_timestamp()` })
      .where(and(eq(mensagens.conversa_id, conversaId), eq(mensagens.autor, 'paciente'), isNull(mensagens.processada_em)));
    return m;
  });

  await publicarEventos(ctx, { clinicaId, conversaId, mensagemId: nova.id });
  return paraMensagemDto(nova);
}

export interface EntradaHandoff {
  conversaId: string;
  clinicaId: string;
  motivo: MotivoHandoff;
  resumo: string;
}

/**
 * Handoff pedido pelo agente (`transferir_humano`): conversa passa a `humano` com origem `bot`, guardando
 * motivo, resumo e momento. Idempotente: se já está em modo humano (por retry da tool ou porque a recepção
 * assumiu antes) nada é sobrescrito. 404 se a conversa não existe ou é de outra clínica.
 */
export async function registrarHandoff(ctx: Contexto, e: EntradaHandoff): Promise<{ conversaId: string; modo: 'humano' }> {
  const alteradas = await ctx.db.transaction(async (tx) => {
    const r = await tx
      .update(conversas)
      .set({
        modo: 'humano',
        handoff_origem: 'bot',
        handoff_motivo: e.motivo,
        handoff_resumo: e.resumo,
        handoff_em: sql`clock_timestamp()`,
      })
      .where(and(eq(conversas.id, e.conversaId), eq(conversas.clinica_id, e.clinicaId), eq(conversas.modo, 'bot')))
      .returning({ id: conversas.id });
    if (r.length > 0) {
      await tx.insert(handoffs).values({
        clinica_id: e.clinicaId,
        conversa_id: e.conversaId,
        origem: 'bot',
        motivo: e.motivo,
        resumo: e.resumo,
        iniciado_em: sql`clock_timestamp()`,
      });
    }
    return r;
  });
  if (alteradas.length > 0) {
    await publicarEventos(ctx, { clinicaId: e.clinicaId, conversaId: e.conversaId });
    return { conversaId: e.conversaId, modo: 'humano' };
  }
  const [existente] = await ctx.db
    .select({ id: conversas.id })
    .from(conversas)
    .where(and(eq(conversas.id, e.conversaId), eq(conversas.clinica_id, e.clinicaId)));
  if (!existente) throw naoEncontrada();
  return { conversaId: e.conversaId, modo: 'humano' };
}
