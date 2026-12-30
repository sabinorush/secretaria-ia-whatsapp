import { and, asc, desc, eq, isNull, lt, not, sql } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { clinicas, conversas, mensagens, pacientes } from '../db/schema.js';
import { ErroNegocio } from './erros.js';

export interface Pendentes {
  clinica: { id: string; nome: string };
  conversa: { id: string; modo: 'bot' | 'humano' };
  paciente: { id: string; nome: string | null; telefone: string };
  mensagens: { id: string; conteudo: string; criado_em: Date; botoes: Botoes | null }[];
  /** Últimas 30 mensagens anteriores às pendentes (paciente já processadas, bot e humano), cronológico. */
  historico: { autor: 'paciente' | 'bot' | 'humano'; conteudo: string; criado_em: Date; botoes: Botoes | null }[];
}

/** Botões de resposta rápida enviados junto com a mensagem (confirmação D-1). */
export type Botoes = { id: string; titulo: string }[];

/** Mensagens do paciente ainda não processadas, em ordem cronológica (contrato com o worker). */
export async function buscarPendentes(db: Db, conversaId: string): Promise<Pendentes> {
  const [linha] = await db
    .select({
      conversaId: conversas.id,
      modo: conversas.modo,
      clinicaId: clinicas.id,
      clinicaNome: clinicas.nome,
      pacienteId: pacientes.id,
      nome: pacientes.nome,
      telefone: pacientes.telefone,
    })
    .from(conversas)
    .innerJoin(pacientes, eq(pacientes.id, conversas.paciente_id))
    .innerJoin(clinicas, eq(clinicas.id, conversas.clinica_id))
    .where(eq(conversas.id, conversaId));
  if (!linha) throw new ErroNegocio(404, 'Conversa não encontrada');

  const pendentes = await db
    .select({ id: mensagens.id, conteudo: mensagens.conteudo, criado_em: mensagens.criado_em, botoes: mensagens.botoes })
    .from(mensagens)
    .where(and(eq(mensagens.conversa_id, conversaId), eq(mensagens.autor, 'paciente'), isNull(mensagens.processada_em)))
    .orderBy(asc(mensagens.criado_em), asc(mensagens.id));

  // Histórico: tudo o que NÃO é pendente e veio antes da primeira pendente (comparado no SQL, em microssegundos)
  const naoPendente = not(and(eq(mensagens.autor, 'paciente'), isNull(mensagens.processada_em))!);
  const antesDasPendentes = lt(
    mensagens.criado_em,
    sql`coalesce((select min(p.criado_em) from mensagens p where p.conversa_id = ${conversaId} and p.autor = 'paciente' and p.processada_em is null), 'infinity'::timestamptz)`,
  );
  const anteriores = await db
    .select({ autor: mensagens.autor, conteudo: mensagens.conteudo, criado_em: mensagens.criado_em, botoes: mensagens.botoes })
    .from(mensagens)
    .where(and(eq(mensagens.conversa_id, conversaId), naoPendente, antesDasPendentes))
    .orderBy(desc(mensagens.criado_em), desc(mensagens.id))
    .limit(30);

  return {
    clinica: { id: linha.clinicaId, nome: linha.clinicaNome },
    conversa: { id: linha.conversaId, modo: linha.modo },
    paciente: { id: linha.pacienteId, nome: linha.nome, telefone: linha.telefone },
    mensagens: pendentes.map((m) => ({ ...m, botoes: (m.botoes as Botoes | null) ?? null })),
    historico: anteriores.reverse().map((m) => ({ ...m, botoes: (m.botoes as Botoes | null) ?? null })),
  };
}

export interface HistoricoSimulador {
  conversaId: string | null;
  modo: 'bot' | 'humano' | null;
  mensagens: {
    id: string;
    autor: 'paciente' | 'bot' | 'humano';
    conteudo: string;
    criado_em: Date;
    processada: boolean;
    botoes: { id: string; titulo: string }[] | null;
  }[];
}

/** Histórico da conversa do simulador para um telefone (últimas 200 mensagens, cronológico). */
export async function historicoSimulador(db: Db, clinicaId: string, telefone: string): Promise<HistoricoSimulador> {
  const [conversa] = await db
    .select({ id: conversas.id, modo: conversas.modo })
    .from(conversas)
    .innerJoin(pacientes, eq(pacientes.id, conversas.paciente_id))
    .where(
      and(eq(conversas.clinica_id, clinicaId), eq(conversas.provider, 'simulador'), eq(pacientes.telefone, telefone)),
    );
  if (!conversa) return { conversaId: null, modo: null, mensagens: [] };

  const linhas = await db
    .select({
      id: mensagens.id,
      autor: mensagens.autor,
      conteudo: mensagens.conteudo,
      criado_em: mensagens.criado_em,
      processada_em: mensagens.processada_em,
      botoes: mensagens.botoes,
    })
    .from(mensagens)
    .where(eq(mensagens.conversa_id, conversa.id))
    .orderBy(desc(mensagens.criado_em))
    .limit(200);

  return {
    conversaId: conversa.id,
    modo: conversa.modo,
    mensagens: linhas
      .reverse()
      .map(({ processada_em, botoes, ...m }) => ({ ...m, processada: processada_em !== null, botoes: (botoes as { id: string; titulo: string }[] | null) ?? null })),
  };
}
