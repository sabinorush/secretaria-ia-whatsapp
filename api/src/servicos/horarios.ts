import { and, asc, eq, gt, inArray, lt, ne } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { clinicas, consultas, expedientesProfissional, feriados, procedimentos, profissionais } from '../db/schema.js';
import type { Contexto } from './contexto.js';
import { buscarPorHoraPreferida } from './hora-preferida.js';
import { ErroAgenda } from './erros.js';
import {
  chaveDoDia,
  dataLocal,
  descreverData,
  diaDaSemana,
  formatarComOffset,
  instanteLocal,
  paraMinutos,
  somarDias,
} from './fuso.js';

export interface ClinicaAgenda {
  id: string;
  fuso: string;
  horario: Record<string, unknown>;
}

export interface ProcedimentoAgenda {
  id: string;
  nome: string;
  duracao_min: number;
  orientacoes: string | null;
  especialidade_exigida: string | null;
}

export interface ProfissionalAgenda {
  id: string;
  nome: string;
  especialidades: string[];
}

export interface Slot {
  inicio: Date;
  fim: Date;
  profissional: { id: string; nome: string };
}

export interface HorarioDto {
  inicio: string;
  fim: string;
  profissional: { id: string; nome: string };
}

export interface ResultadoBusca {
  procedimento: { id: string; nome: string; duracao_min: number };
  horarios: HorarioDto[];
  observacao?: string;
  /** Presente só quando `horaPreferida` foi enviada: o horário exato pedido está livre e válido? */
  horaPreferidaDisponivel?: boolean;
}

// ---------- texto ----------
const normalizar = (t: string) =>
  t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
const ehUuid = (t: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(t);
const PALAVRAS_VAZIAS = new Set(['de', 'da', 'do', 'dos', 'das', 'para', 'um', 'uma', 'o', 'a', 'os', 'as', 'com', 'dr', 'dra']);
const tokens = (t: string) => normalizar(t).split(' ').filter((p) => p.length >= 3 && !PALAVRAS_VAZIAS.has(p));
// termos coloquiais -> palavra que aparece no nome oficial
const SINONIMOS: Record<string, string> = {
  aparelho: 'ortodontia',
  ortodontico: 'ortodontia',
  tirar: 'extracao',
  extrair: 'extracao',
  obturacao: 'restauracao',
  profilaxia: 'limpeza',
  branqueamento: 'clareamento',
  endodontia: 'canal',
  avaliacao: 'avaliacao',
};

/** Melhor correspondência aproximada de `consulta` entre os `nomes`; ties -> nome mais curto. */
function melhorNome<T>(consulta: string, itens: T[], nomeDe: (i: T) => string): T | undefined {
  const q = normalizar(consulta);
  if (!q) return undefined;
  const exato = itens.find((i) => normalizar(nomeDe(i)) === q);
  if (exato) return exato;

  const tq = tokens(consulta).map((t) => SINONIMOS[t] ?? t);
  let melhor: { item: T; score: number; tam: number } | undefined;
  for (const item of itens) {
    const nome = normalizar(nomeDe(item));
    const tn = tokens(nomeDe(item));
    let score = nome.includes(q) ? 1 : 0;
    if (tq.length > 0) {
      const acertos = tq.filter((t) => tn.some((n) => n === t || n.startsWith(t) || t.startsWith(n))).length;
      score = Math.max(score, acertos / tq.length);
    }
    if (score < 0.5) continue;
    if (!melhor || score > melhor.score || (score === melhor.score && nome.length < melhor.tam)) {
      melhor = { item, score, tam: nome.length };
    }
  }
  return melhor?.item;
}

// ---------- carregamento ----------
export async function carregarClinica(db: Db, clinicaId: string): Promise<ClinicaAgenda> {
  const [c] = await db
    .select({ id: clinicas.id, fuso: clinicas.fuso, horario: clinicas.horario_funcionamento })
    .from(clinicas)
    .where(eq(clinicas.id, clinicaId));
  if (!c) throw new ErroAgenda(404, 'clinica_nao_encontrada', 'Clínica não encontrada.');
  return { id: c.id, fuso: c.fuso, horario: (c.horario ?? {}) as Record<string, unknown> };
}

export async function resolverProcedimento(db: Db, clinicaId: string, texto: string): Promise<ProcedimentoAgenda> {
  const todos = await db.select().from(procedimentos).where(eq(procedimentos.clinica_id, clinicaId)).orderBy(asc(procedimentos.nome));
  const achado = ehUuid(texto.trim())
    ? todos.find((p) => p.id === texto.trim())
    : melhorNome(texto, todos, (p) => p.nome);
  if (!achado) {
    throw new ErroAgenda(
      422,
      'procedimento_nao_encontrado',
      `Não encontrei o procedimento "${texto}". Procedimentos disponíveis: ${todos.map((p) => p.nome).join(', ')}.`,
      { opcoes: todos.map((p) => p.nome) },
    );
  }
  return achado;
}

/** Profissionais ativos da clínica que atendem o procedimento (especialidade exigida), opcionalmente filtrados. */
export async function profissionaisElegiveis(
  db: Db,
  clinicaId: string,
  proc: ProcedimentoAgenda,
  filtro?: string,
): Promise<ProfissionalAgenda[]> {
  const ativos = await db
    .select({ id: profissionais.id, nome: profissionais.nome, especialidades: profissionais.especialidades })
    .from(profissionais)
    .where(and(eq(profissionais.clinica_id, clinicaId), eq(profissionais.ativo, true)))
    .orderBy(asc(profissionais.nome));
  const atendem = ativos.filter((p) => atendeProcedimento(p, proc));

  if (!filtro?.trim()) return atendem;
  const alvo = ehUuid(filtro.trim()) ? ativos.find((p) => p.id === filtro.trim()) : melhorNome(filtro, ativos, (p) => p.nome);
  if (!alvo) {
    throw new ErroAgenda(
      422,
      'profissional_nao_encontrado',
      `Não encontrei o profissional "${filtro}". Profissionais: ${ativos.map((p) => p.nome).join(', ')}.`,
      { opcoes: ativos.map((p) => p.nome) },
    );
  }
  if (!atendeProcedimento(alvo, proc)) {
    throw new ErroAgenda(
      422,
      'profissional_nao_atende',
      `${alvo.nome} não realiza ${proc.nome}. Profissionais que realizam: ${atendem.map((p) => p.nome).join(', ') || 'nenhum'}.`,
      { opcoes: atendem.map((p) => p.nome) },
    );
  }
  return [alvo];
}

export function atendeProcedimento(p: ProfissionalAgenda, proc: ProcedimentoAgenda): boolean {
  if (!proc.especialidade_exigida) return true;
  const exigida = normalizar(proc.especialidade_exigida);
  return p.especialidades.some((e) => normalizar(e) === exigida);
}

// ---------- cálculo de vagas ----------
interface ResultadoDias {
  slotsPorDia: Map<string, Slot[]>;
  /** Motivo pelo qual cada dia (sem vagas) não oferece horário. */
  motivos: Map<string, string>;
}

export async function calcularSlots(
  ctx: Contexto,
  args: {
    clinica: ClinicaAgenda;
    proc: ProcedimentoAgenda;
    profissionais: ProfissionalAgenda[];
    dataInicial: string;
    dias: number;
    periodo?: 'manha' | 'tarde' | 'qualquer';
    ignorarConsultaId?: string;
  },
): Promise<ResultadoDias> {
  const { clinica, proc, dataInicial, dias } = args;
  const periodo = args.periodo ?? 'qualquer';
  const { gradeMin, antecedenciaMin } = ctx.agenda;
  const minimo = ctx.agora().getTime() + antecedenciaMin * 60000;
  const dataFinal = somarDias(dataInicial, dias - 1);
  const slotsPorDia = new Map<string, Slot[]>();
  const motivos = new Map<string, string>();
  if (args.profissionais.length === 0) {
    for (let i = 0; i < dias; i++) motivos.set(somarDias(dataInicial, i), 'nenhum profissional atende este procedimento');
    return { slotsPorDia, motivos };
  }

  const ids = args.profissionais.map((p) => p.id);
  const [exps, ferias, ocupadas] = await Promise.all([
    ctx.db.select().from(expedientesProfissional).where(inArray(expedientesProfissional.profissional_id, ids)),
    ctx.db
      .select({ data: feriados.data, descricao: feriados.descricao })
      .from(feriados)
      .where(eq(feriados.clinica_id, clinica.id)),
    ctx.db
      .select({ profissional_id: consultas.profissional_id, inicio: consultas.inicio, fim: consultas.fim })
      .from(consultas)
      .where(
        and(
          inArray(consultas.profissional_id, ids),
          ne(consultas.status, 'cancelada'),
          lt(consultas.inicio, instanteLocal(somarDias(dataFinal, 1), 0, clinica.fuso)),
          gt(consultas.fim, instanteLocal(dataInicial, 0, clinica.fuso)),
          args.ignorarConsultaId ? ne(consultas.id, args.ignorarConsultaId) : undefined,
        ),
      ),
  ]);
  const feriadoDe = new Map(ferias.map((f) => [f.data, f.descricao]));
  const almoco = clinica.horario.intervalo_almoco as { inicio: string; fim: string } | null | undefined;
  const almIni = almoco ? paraMinutos(almoco.inicio) : undefined;
  const almFim = almoco ? paraMinutos(almoco.fim) : undefined;

  for (let i = 0; i < dias; i++) {
    const data = somarDias(dataInicial, i);
    const feriado = feriadoDe.get(data);
    if (feriado) {
      motivos.set(data, `feriado (${feriado})`);
      continue;
    }
    const func = clinica.horario[chaveDoDia(data)] as { abre: string; fecha: string } | null | undefined;
    if (!func) {
      motivos.set(data, 'a clínica não atende neste dia');
      continue;
    }
    const abre = paraMinutos(func.abre);
    const fecha = paraMinutos(func.fecha);
    const dow = diaDaSemana(data);
    const doDia: Slot[] = [];
    let temExpediente = false;

    for (const prof of args.profissionais) {
      const busy = ocupadas.filter((o) => o.profissional_id === prof.id);
      for (const exp of exps.filter((e) => e.profissional_id === prof.id && e.dia_semana === dow)) {
        temExpediente = true;
        const ini = Math.max(paraMinutos(exp.hora_inicio), abre);
        const fim = Math.min(paraMinutos(exp.hora_fim), fecha);
        for (let s = Math.ceil(ini / gradeMin) * gradeMin; s + proc.duracao_min <= fim; s += gradeMin) {
          const e = s + proc.duracao_min;
          if (almIni !== undefined && almFim !== undefined && s < almFim && e > almIni) continue;
          if (periodo === 'manha' && s >= 720) continue;
          if (periodo === 'tarde' && s < 720) continue;
          const inicio = instanteLocal(data, s, clinica.fuso);
          if (inicio.getTime() < minimo) continue;
          const fimI = instanteLocal(data, e, clinica.fuso);
          if (busy.some((b) => b.inicio < fimI && b.fim > inicio)) continue;
          doDia.push({ inicio, fim: fimI, profissional: { id: prof.id, nome: prof.nome } });
        }
      }
    }
    if (doDia.length > 0) {
      doDia.sort((a, b) => a.inicio.getTime() - b.inicio.getTime() || a.profissional.nome.localeCompare(b.profissional.nome));
      slotsPorDia.set(data, doDia);
    } else if (!temExpediente) {
      motivos.set(data, 'nenhum profissional que realiza este procedimento atende neste dia');
    } else if (periodo !== 'qualquer') {
      motivos.set(data, `sem vagas no período da ${periodo === 'manha' ? 'manhã' : 'tarde'}`);
    } else {
      motivos.set(data, 'sem vagas (agenda cheia ou horários já passados)');
    }
  }
  return { slotsPorDia, motivos };
}

/** Escolhe até `n` opções variando horário e profissional (não só os n primeiros slots colados). */
export function escolherOpcoes(slots: Slot[], n: number): Slot[] {
  if (slots.length === 0 || n <= 0) return [];
  const escolhidos: Slot[] = [slots[0]!];
  const livre = (s: Slot) => !escolhidos.includes(s);
  const distancia = (s: Slot) => Math.min(...escolhidos.map((e) => Math.abs(s.inicio.getTime() - e.inicio.getTime())));
  while (escolhidos.length < n) {
    const ultimo = escolhidos[escolhidos.length - 1]!;
    const proximo =
      slots.find((s) => livre(s) && s.profissional.id !== ultimo.profissional.id && distancia(s) >= 30 * 60000) ??
      slots.find((s) => livre(s) && distancia(s) >= 90 * 60000) ??
      slots.find((s) => livre(s));
    if (!proximo) break;
    escolhidos.push(proximo);
  }
  return escolhidos.sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
}

export const paraDto = (s: Slot, fuso: string): HorarioDto => ({
  inicio: formatarComOffset(s.inicio, fuso),
  fim: formatarComOffset(s.fim, fuso),
  profissional: s.profissional,
});

/** Até 3 opções a partir de `dataInicial`, avançando pelos dias seguintes (limite `diasBusca`). */
export async function sugerirHorarios(
  ctx: Contexto,
  args: {
    clinica: ClinicaAgenda;
    proc: ProcedimentoAgenda;
    profissionais: ProfissionalAgenda[];
    dataInicial: string;
    periodo?: 'manha' | 'tarde' | 'qualquer';
    ignorarConsultaId?: string;
  },
): Promise<{ horarios: HorarioDto[]; observacao?: string }> {
  const { slotsPorDia, motivos } = await calcularSlots(ctx, { ...args, dias: ctx.agenda.diasBusca });
  const escolhidos: Slot[] = [];
  for (const [, slots] of [...slotsPorDia.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (escolhidos.length >= 3) break;
    escolhidos.push(...escolherOpcoes(slots, 3 - escolhidos.length));
  }
  const horarios = escolhidos.map((s) => paraDto(s, args.clinica.fuso));

  const motivoInicial = motivos.get(args.dataInicial);
  if (horarios.length === 0) {
    const primeiros = [...motivos.entries()].slice(0, 3).map(([d, m]) => `${descreverData(d)}: ${m}`);
    return {
      horarios,
      observacao:
        `Não há horários para ${args.proc.nome} nos próximos ${ctx.agenda.diasBusca} dias a partir de ${descreverData(args.dataInicial)}` +
        `${args.periodo && args.periodo !== 'qualquer' ? ` (período: ${args.periodo === 'manha' ? 'manhã' : 'tarde'})` : ''}. ` +
        `Motivos nos primeiros dias — ${primeiros.join('; ')}.`,
    };
  }
  if (motivoInicial) {
    return { horarios, observacao: `Em ${descreverData(args.dataInicial)} não há vaga: ${motivoInicial}. Mostrando as próximas datas disponíveis.` };
  }
  return { horarios };
}

export interface EntradaBusca {
  clinicaId: string;
  procedimento: string;
  dataPreferida?: string;
  periodo?: 'manha' | 'tarde' | 'qualquer';
  profissional?: string;
  /** HH:MM (hora local da clínica), usada com `dataPreferida`; faz o horário exato vir primeiro. Ignora `periodo`. */
  horaPreferida?: string;
}

export async function buscarHorarios(ctx: Contexto, entrada: EntradaBusca): Promise<ResultadoBusca> {
  const clinica = await carregarClinica(ctx.db, entrada.clinicaId);
  const proc = await resolverProcedimento(ctx.db, entrada.clinicaId, entrada.procedimento);
  const profs = await profissionaisElegiveis(ctx.db, entrada.clinicaId, proc, entrada.profissional);

  const hoje = dataLocal(ctx.agora(), clinica.fuso);
  let dataInicial = entrada.dataPreferida ?? hoje;
  let ajuste: string | undefined;
  if (dataInicial < hoje) {
    ajuste = `A data pedida (${dataInicial}) já passou; busquei a partir de hoje.`;
    dataInicial = hoje;
  }

  if (entrada.horaPreferida) {
    const r = await buscarPorHoraPreferida(ctx, {
      clinica,
      proc,
      profissionais: profs,
      profissionalFiltrado: Boolean(entrada.profissional?.trim()),
      data: dataInicial,
      hora: entrada.horaPreferida,
    });
    const obs = [ajuste, r.observacao].filter(Boolean).join(' ') || undefined;
    return {
      procedimento: { id: proc.id, nome: proc.nome, duracao_min: proc.duracao_min },
      horarios: r.horarios,
      horaPreferidaDisponivel: r.horaPreferidaDisponivel,
      ...(obs ? { observacao: obs } : {}),
    };
  }

  const r = await sugerirHorarios(ctx, { clinica, proc, profissionais: profs, dataInicial, periodo: entrada.periodo });
  const observacao = [ajuste, r.observacao].filter(Boolean).join(' ') || undefined;
  return {
    procedimento: { id: proc.id, nome: proc.nome, duracao_min: proc.duracao_min },
    horarios: r.horarios,
    ...(observacao ? { observacao } : {}),
  };
}
