import { and, asc, between, eq, gte, lt } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { clinicas, consultas, feriados, pacientes, procedimentos, profissionais } from '../db/schema.js';
import { ErroAgenda, ErroNegocio } from './erros.js';
import { situacaoConfirmacao, type SituacaoConfirmacao } from './confirmacao.js';
import { formatarComOffset, instanteLocal, somarDias } from './fuso.js';

export const MAX_DIAS_AGENDA = 31;

export interface AgendaPainel {
  fuso: string;
  profissionais: { id: string; nome: string }[];
  consultas: {
    id: string;
    inicio: string;
    fim: string;
    status: 'agendada' | 'confirmada' | 'cancelada' | 'faltou';
    profissionalId: string;
    paciente: { id: string; nome: string | null; telefone: string };
    procedimento: { id: string; nome: string };
    remarcacoes: number;
    remarcadaDe: string | null;
    confirmacao: { situacao: SituacaoConfirmacao; enviadaEm: string | null; respondidaEm: string | null };
  }[];
  feriados: { data: string; descricao: string }[];
}

const diasEntre = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Valida "YYYY-MM-DD" de verdade (rejeita 2026-02-31). */
const dataValida = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && somarDias(v, 0) === v;

/**
 * Agenda da clínica entre duas datas (inclusive), no fuso da clínica. Somente leitura; inclui as consultas
 * canceladas (o painel decide como exibir). Intervalo de até 31 dias entre `inicio` e `fim`.
 */
export async function agendaDoPeriodo(db: Db, clinicaId: string, inicio: string, fim: string, agora: Date = new Date()): Promise<AgendaPainel> {
  if (!dataValida(inicio) || !dataValida(fim)) {
    throw new ErroAgenda(422, 'periodo_invalido', 'Datas inválidas: use o formato YYYY-MM-DD.');
  }
  const dias = diasEntre(inicio, fim);
  if (dias < 0) throw new ErroAgenda(422, 'periodo_invalido', 'A data final não pode ser anterior à inicial.');
  if (dias > MAX_DIAS_AGENDA) {
    throw new ErroAgenda(422, 'periodo_invalido', `O intervalo da agenda é de no máximo ${MAX_DIAS_AGENDA} dias.`);
  }

  const [clinica] = await db.select({ fuso: clinicas.fuso }).from(clinicas).where(eq(clinicas.id, clinicaId));
  if (!clinica) throw new ErroNegocio(404, 'clinica_nao_encontrada');
  const { fuso } = clinica;
  const de = instanteLocal(inicio, 0, fuso);
  const ate = instanteLocal(somarDias(fim, 1), 0, fuso);

  const [linhas, profs, listaFeriados] = await Promise.all([
    db
      .select({
        id: consultas.id,
        inicio: consultas.inicio,
        fim: consultas.fim,
        status: consultas.status,
        profissionalId: consultas.profissional_id,
        pacienteId: pacientes.id,
        pacienteNome: pacientes.nome,
        pacienteTelefone: pacientes.telefone,
        procedimentoId: procedimentos.id,
        procedimentoNome: procedimentos.nome,
        remarcacoes: consultas.remarcacoes,
        remarcadaDe: consultas.remarcada_de,
        enviadaEm: consultas.confirmacao_enviada_em,
        respondidaEm: consultas.confirmacao_respondida_em,
      })
      .from(consultas)
      .innerJoin(pacientes, eq(pacientes.id, consultas.paciente_id))
      .innerJoin(procedimentos, eq(procedimentos.id, consultas.procedimento_id))
      .where(and(eq(consultas.clinica_id, clinicaId), gte(consultas.inicio, de), lt(consultas.inicio, ate)))
      .orderBy(asc(consultas.inicio)),
    db
      .select({ id: profissionais.id, nome: profissionais.nome, ativo: profissionais.ativo })
      .from(profissionais)
      .where(eq(profissionais.clinica_id, clinicaId))
      .orderBy(asc(profissionais.nome)),
    db
      .select({ data: feriados.data, descricao: feriados.descricao })
      .from(feriados)
      .where(and(eq(feriados.clinica_id, clinicaId), between(feriados.data, inicio, fim)))
      .orderBy(asc(feriados.data)),
  ]);

  const comConsulta = new Set(linhas.map((l) => l.profissionalId));
  return {
    fuso,
    // Profissionais ativos (e os inativos que ainda têm consulta no período)
    profissionais: profs.filter((p) => p.ativo || comConsulta.has(p.id)).map(({ id, nome }) => ({ id, nome })),
    consultas: linhas.map((l) => ({
      id: l.id,
      inicio: formatarComOffset(l.inicio, fuso),
      fim: formatarComOffset(l.fim, fuso),
      status: l.status,
      profissionalId: l.profissionalId,
      paciente: { id: l.pacienteId, nome: l.pacienteNome, telefone: l.pacienteTelefone },
      procedimento: { id: l.procedimentoId, nome: l.procedimentoNome },
      remarcacoes: l.remarcacoes,
      remarcadaDe: l.remarcadaDe ? formatarComOffset(l.remarcadaDe, fuso) : null,
      confirmacao: {
        situacao: situacaoConfirmacao(l, agora),
        enviadaEm: l.enviadaEm ? formatarComOffset(l.enviadaEm, fuso) : null,
        respondidaEm: l.respondidaEm ? formatarComOffset(l.respondidaEm, fuso) : null,
      },
    })),
    feriados: listaFeriados,
  };
}
