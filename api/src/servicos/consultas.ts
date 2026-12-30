import { and, asc, eq, gt, lt, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { consultas, pacientes, procedimentos, profissionais } from '../db/schema.js';
import type { Contexto } from './contexto.js';
import { registrarRespostaConfirmacao } from './confirmacao.js';
import { ErroAgenda } from './erros.js';
import { formatarComOffset } from './fuso.js';
import {
  calcularSlots,
  carregarClinica,
  profissionaisElegiveis,
  resolverProcedimento,
  sugerirHorarios,
  type ClinicaAgenda,
  type HorarioDto,
  type ProcedimentoAgenda,
  type ProfissionalAgenda,
} from './horarios.js';
import { dataLocal } from './fuso.js';

export interface ConsultaDto {
  id: string;
  status: 'agendada' | 'confirmada' | 'cancelada' | 'faltou';
  inicio: string;
  fim: string;
  procedimento: { id: string; nome: string; orientacoes: string | null };
  profissional: { id: string; nome: string };
  remarcacoes: number;
}

async function carregarDto(db: Db, id: string, fuso: string): Promise<ConsultaDto> {
  const [c] = await db
    .select({
      id: consultas.id,
      status: consultas.status,
      inicio: consultas.inicio,
      fim: consultas.fim,
      remarcacoes: consultas.remarcacoes,
      procId: procedimentos.id,
      procNome: procedimentos.nome,
      orientacoes: procedimentos.orientacoes,
      profId: profissionais.id,
      profNome: profissionais.nome,
    })
    .from(consultas)
    .innerJoin(procedimentos, eq(procedimentos.id, consultas.procedimento_id))
    .innerJoin(profissionais, eq(profissionais.id, consultas.profissional_id))
    .where(eq(consultas.id, id));
  if (!c) throw new ErroAgenda(404, 'consulta_nao_encontrada', 'Consulta não encontrada.');
  return {
    id: c.id,
    status: c.status,
    inicio: formatarComOffset(c.inicio, fuso),
    fim: formatarComOffset(c.fim, fuso),
    procedimento: { id: c.procId, nome: c.procNome, orientacoes: c.orientacoes },
    profissional: { id: c.profId, nome: c.profNome },
    remarcacoes: c.remarcacoes,
  };
}

/** Interpreta o ISO 8601 recebido; exige offset explícito para não adivinhar o fuso. */
function lerInstante(texto: string): Date {
  const temOffset = /(Z|[+-]\d{2}:?\d{2})$/.test(texto.trim());
  const d = new Date(texto);
  if (!temOffset || Number.isNaN(d.getTime())) {
    throw new ErroAgenda(422, 'data_invalida', 'Data/hora inválida: use ISO 8601 com offset, por exemplo 2026-10-13T09:00:00-03:00.');
  }
  return d;
}

async function exigirPaciente(db: Db, clinicaId: string, pacienteId: string) {
  const [p] = await db
    .select({ id: pacientes.id, nome: pacientes.nome, telefone: pacientes.telefone })
    .from(pacientes)
    .where(and(eq(pacientes.id, pacienteId), eq(pacientes.clinica_id, clinicaId)));
  if (!p) throw new ErroAgenda(404, 'paciente_nao_encontrado', 'Paciente não encontrado nesta clínica.');
  return p;
}

function exigirTempoValido(ctx: Contexto, inicio: Date) {
  const agora = ctx.agora().getTime();
  if (inicio.getTime() <= agora) {
    throw new ErroAgenda(422, 'horario_no_passado', 'Esse horário já passou. Escolha um horário futuro.');
  }
  if (inicio.getTime() < agora + ctx.agenda.antecedenciaMin * 60000) {
    throw new ErroAgenda(
      422,
      'antecedencia_minima',
      `É preciso marcar com pelo menos ${ctx.agenda.antecedenciaMin / 60} hora(s) de antecedência. Escolha um horário mais tarde.`,
    );
  }
}

async function alternativas(
  ctx: Contexto,
  clinica: ClinicaAgenda,
  proc: ProcedimentoAgenda,
  inicio: Date,
  ignorarConsultaId?: string,
): Promise<HorarioDto[]> {
  const profs = await profissionaisElegiveis(ctx.db, clinica.id, proc);
  const r = await sugerirHorarios(ctx, {
    clinica,
    proc,
    profissionais: profs,
    dataInicial: dataLocal(inicio, clinica.fuso),
    ignorarConsultaId,
  });
  return r.horarios;
}

async function indisponivel(
  ctx: Contexto,
  clinica: ClinicaAgenda,
  proc: ProcedimentoAgenda,
  inicio: Date,
  ignorarConsultaId?: string,
): Promise<ErroAgenda> {
  const alt = await alternativas(ctx, clinica, proc, inicio, ignorarConsultaId);
  return new ErroAgenda(
    409,
    'horario_indisponivel',
    alt.length > 0
      ? 'Esse horário não está disponível (ocupado, fora do expediente ou feriado). Ofereça ao paciente uma das alternativas.'
      : 'Esse horário não está disponível e não encontrei alternativas próximas. Peça outra data ao paciente.',
    { alternativas: alt },
  );
}

/** Confere que o profissional atende o procedimento e que o horário é uma vaga válida (grade, expediente, feriado, conflito). */
async function validarVaga(
  ctx: Contexto,
  clinica: ClinicaAgenda,
  proc: ProcedimentoAgenda,
  prof: ProfissionalAgenda,
  inicio: Date,
  ignorarConsultaId?: string,
) {
  exigirTempoValido(ctx, inicio);
  const data = dataLocal(inicio, clinica.fuso);
  const { slotsPorDia } = await calcularSlots(ctx, {
    clinica,
    proc,
    profissionais: [prof],
    dataInicial: data,
    dias: 1,
    ignorarConsultaId,
  });
  const vagas = slotsPorDia.get(data) ?? [];
  if (!vagas.some((s) => s.inicio.getTime() === inicio.getTime())) {
    throw await indisponivel(ctx, clinica, proc, inicio, ignorarConsultaId);
  }
}

async function exigirPacienteLivre(db: Db, pacienteId: string, inicio: Date, fim: Date, ignorarConsultaId?: string) {
  const [conflito] = await db
    .select({ id: consultas.id })
    .from(consultas)
    .where(
      and(
        eq(consultas.paciente_id, pacienteId),
        ne(consultas.status, 'cancelada'),
        lt(consultas.inicio, fim),
        gt(consultas.fim, inicio),
        ignorarConsultaId ? ne(consultas.id, ignorarConsultaId) : undefined,
      ),
    )
    .limit(1);
  if (conflito) {
    throw new ErroAgenda(
      409,
      'paciente_com_consulta_no_horario',
      'O paciente já tem uma consulta nesse horário. Confira as consultas dele ou escolha outro horário.',
    );
  }
}

/** Violação da constraint de exclusão (23P01): outro agendamento ocupou o horário no meio do caminho. */
function ehViolacaoExclusao(erro: unknown): boolean {
  const e = erro as { code?: string; cause?: { code?: string } };
  return e?.code === '23P01' || e?.cause?.code === '23P01';
}

/**
 * Duas transações que inserem horários sobrepostos do mesmo profissional podem se bloquear mutuamente no índice da
 * constraint de exclusão: o Postgres aborta uma delas com deadlock (40P01) em vez de 23P01. Como a outra então
 * commita, refazer a transação leva ao caminho normal (23P01 -> 409 horario_indisponivel). Sem isso o perdedor da
 * corrida recebia 500 (cerca de 1 em 300 disputas simultâneas pelo mesmo horário).
 */
export async function comRetentativaDeDeadlock<T>(fn: () => Promise<T>): Promise<T> {
  for (let tentativa = 1; ; tentativa++) {
    try {
      return await fn();
    } catch (erro) {
      const e = erro as { code?: string; cause?: { code?: string } };
      const deadlock = e?.code === '40P01' || e?.cause?.code === '40P01';
      if (!deadlock || tentativa >= 3) throw erro;
    }
  }
}

async function agendarSincronizacao(ctx: Contexto, consultaId: string) {
  try {
    await ctx.filaAgenda.enfileirar(consultaId);
  } catch (erro) {
    // O banco já tem a consulta; o varrimento de `agenda_pendente` reprocessa depois.
    ctx.log.error({ err: erro, consultaId }, 'Falha ao enfileirar a sincronização da agenda');
  }
}

// ---------- agendar ----------
export interface EntradaAgendar {
  clinicaId: string;
  pacienteId: string;
  procedimentoId: string;
  profissionalId: string;
  inicio: string;
}

export async function agendarConsulta(ctx: Contexto, e: EntradaAgendar): Promise<ConsultaDto> {
  const clinica = await carregarClinica(ctx.db, e.clinicaId);
  await exigirPaciente(ctx.db, e.clinicaId, e.pacienteId);
  const proc = await resolverProcedimento(ctx.db, e.clinicaId, e.procedimentoId);
  const [prof] = await profissionaisElegiveis(ctx.db, e.clinicaId, proc, e.profissionalId);
  if (!prof) throw new ErroAgenda(404, 'profissional_nao_encontrado', 'Profissional não encontrado.');

  const inicio = lerInstante(e.inicio);
  await validarVaga(ctx, clinica, proc, prof, inicio);
  const fim = new Date(inicio.getTime() + proc.duracao_min * 60000);

  let id: string;
  try {
    id = await comRetentativaDeDeadlock(() => ctx.db.transaction(async (tx) => {
      // serializa as marcações do mesmo paciente (sem índice que impeça sobreposição entre profissionais)
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${e.pacienteId}))`);
      await exigirPacienteLivre(tx as unknown as Db, e.pacienteId, inicio, fim);
      const [nova] = await tx
        .insert(consultas)
        .values({
          clinica_id: e.clinicaId,
          paciente_id: e.pacienteId,
          profissional_id: prof.id,
          procedimento_id: proc.id,
          inicio,
          fim,
          agenda_pendente: true,
        })
        .returning({ id: consultas.id });
      return nova!.id;
    }));
  } catch (erro) {
    if (ehViolacaoExclusao(erro)) throw await indisponivel(ctx, clinica, proc, inicio);
    throw erro;
  }
  await agendarSincronizacao(ctx, id);
  return carregarDto(ctx.db, id, clinica.fuso);
}

// ---------- listar ----------
export async function listarConsultas(ctx: Contexto, clinicaId: string, pacienteId: string): Promise<ConsultaDto[]> {
  const clinica = await carregarClinica(ctx.db, clinicaId);
  await exigirPaciente(ctx.db, clinicaId, pacienteId);
  const linhas = await ctx.db
    .select({ id: consultas.id })
    .from(consultas)
    .where(
      and(
        eq(consultas.clinica_id, clinicaId),
        eq(consultas.paciente_id, pacienteId),
        ne(consultas.status, 'cancelada'),
        gt(consultas.inicio, ctx.agora()),
      ),
    )
    .orderBy(asc(consultas.inicio));
  return Promise.all(linhas.map((l) => carregarDto(ctx.db, l.id, clinica.fuso)));
}

// ---------- remarcar / cancelar ----------
async function carregarDoPaciente(ctx: Contexto, id: string, clinicaId: string, pacienteId: string) {
  const [c] = await ctx.db
    .select()
    .from(consultas)
    .where(and(eq(consultas.id, id), eq(consultas.clinica_id, clinicaId), eq(consultas.paciente_id, pacienteId)));
  if (!c) throw new ErroAgenda(404, 'consulta_nao_encontrada', 'Consulta não encontrada para este paciente.');
  if (c.status === 'cancelada') {
    throw new ErroAgenda(409, 'consulta_cancelada', 'Essa consulta já foi cancelada.');
  }
  if (c.status === 'faltou' || c.inicio.getTime() <= ctx.agora().getTime()) {
    throw new ErroAgenda(409, 'consulta_passada', 'Essa consulta já aconteceu (ou o horário já passou) e não pode ser alterada.');
  }
  return c;
}

export interface EntradaRemarcar {
  clinicaId: string;
  pacienteId: string;
  inicio: string;
  profissionalId?: string;
}

export async function remarcarConsulta(ctx: Contexto, id: string, e: EntradaRemarcar): Promise<ConsultaDto> {
  const clinica = await carregarClinica(ctx.db, e.clinicaId);
  const atual = await carregarDoPaciente(ctx, id, e.clinicaId, e.pacienteId);
  const proc = await resolverProcedimento(ctx.db, e.clinicaId, atual.procedimento_id);
  const [prof] = await profissionaisElegiveis(ctx.db, e.clinicaId, proc, e.profissionalId ?? atual.profissional_id);
  if (!prof) throw new ErroAgenda(404, 'profissional_nao_encontrado', 'Profissional não encontrado.');

  const inicio = lerInstante(e.inicio);
  if (inicio.getTime() === atual.inicio.getTime() && prof.id === atual.profissional_id) {
    throw new ErroAgenda(422, 'mesmo_horario', 'A consulta já está nesse horário. Escolha um horário diferente.');
  }
  await validarVaga(ctx, clinica, proc, prof, inicio, atual.id);
  const fim = new Date(inicio.getTime() + proc.duracao_min * 60000);

  try {
    await comRetentativaDeDeadlock(() => ctx.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${e.pacienteId}))`);
      await exigirPacienteLivre(tx as unknown as Db, e.pacienteId, inicio, fim, atual.id);
      await tx
        .update(consultas)
        .set({
          inicio,
          fim,
          profissional_id: prof.id,
          status: 'agendada',
          remarcada_de: atual.inicio,
          remarcacoes: sql`${consultas.remarcacoes} + 1`,
          // a nova data recebe a própria confirmação D-1
          confirmacao_enviada_em: null,
          confirmacao_respondida_em: null,
          agenda_pendente: true,
        })
        .where(eq(consultas.id, atual.id));
    }));
  } catch (erro) {
    if (ehViolacaoExclusao(erro)) throw await indisponivel(ctx, clinica, proc, inicio, atual.id);
    throw erro;
  }
  await agendarSincronizacao(ctx, atual.id);
  return carregarDto(ctx.db, atual.id, clinica.fuso);
}

/**
 * Confirma a presença (o paciente escreveu "confirmo" em vez de tocar no botão). Idempotente: confirmar de novo
 * devolve a consulta já confirmada e preserva o primeiro horário de resposta. O espelho do Google não usa o
 * status "confirmada", então não há sincronização a enfileirar.
 */
export async function confirmarConsulta(
  ctx: Contexto,
  id: string,
  e: { clinicaId: string; pacienteId: string },
): Promise<ConsultaDto> {
  const clinica = await carregarClinica(ctx.db, e.clinicaId);
  const atual = await carregarDoPaciente(ctx, id, e.clinicaId, e.pacienteId);
  await ctx.db
    .update(consultas)
    .set({ status: 'confirmada', confirmacao_respondida_em: sql`coalesce(${consultas.confirmacao_respondida_em}, ${ctx.agora()})` })
    .where(eq(consultas.id, atual.id));
  await registrarRespostaConfirmacao(ctx.db, atual.id, 'confirmada', ctx.agora());
  return carregarDto(ctx.db, atual.id, clinica.fuso);
}

export async function cancelarConsulta(
  ctx: Contexto,
  id: string,
  e: { clinicaId: string; pacienteId: string; motivo: string },
): Promise<ConsultaDto> {
  const clinica = await carregarClinica(ctx.db, e.clinicaId);
  const atual = await carregarDoPaciente(ctx, id, e.clinicaId, e.pacienteId);
  await ctx.db
    .update(consultas)
    .set({ status: 'cancelada', motivo_cancelamento: e.motivo, cancelada_em: ctx.agora(), agenda_pendente: true })
    .where(eq(consultas.id, atual.id));
  await agendarSincronizacao(ctx, atual.id);
  return carregarDto(ctx.db, atual.id, clinica.fuso);
}
