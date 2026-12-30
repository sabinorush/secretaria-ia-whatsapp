import { and, eq, inArray } from 'drizzle-orm';
import { expedientesProfissional, feriados } from '../db/schema.js';
import type { Contexto } from './contexto.js';
import { calcularSlots, paraDto, sugerirHorarios, type ClinicaAgenda, type HorarioDto, type ProcedimentoAgenda, type ProfissionalAgenda, type Slot } from './horarios.js';
import { chaveDoDia, descreverData, diaDaSemana, instanteLocal, paraMinutos } from './fuso.js';

const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export interface ResultadoHoraPreferida {
  horarios: HorarioDto[];
  horaPreferidaDisponivel: boolean;
  observacao?: string;
}

/**
 * Pergunta por um horário exato. Se estiver livre e válido, vem em PRIMEIRO, seguido de até 2 opções
 * próximas (uma antes e uma depois, quando houver). Senão, devolve as 3 opções mais próximas e uma
 * `observacao` com o motivo real da indisponibilidade.
 */
export async function buscarPorHoraPreferida(
  ctx: Contexto,
  args: {
    clinica: ClinicaAgenda;
    proc: ProcedimentoAgenda;
    profissionais: ProfissionalAgenda[];
    profissionalFiltrado: boolean;
    data: string;
    hora: string;
  },
): Promise<ResultadoHoraPreferida> {
  const { clinica, proc, profissionais, data } = args;
  const minutos = paraMinutos(args.hora);
  const alvo = instanteLocal(data, minutos, clinica.fuso).getTime();

  const { slotsPorDia } = await calcularSlots(ctx, { clinica, proc, profissionais, dataInicial: data, dias: 1 });
  const doDia = slotsPorDia.get(data) ?? [];
  const exatos = doDia.filter((s) => s.inicio.getTime() === alvo);

  if (exatos.length > 0) {
    const escolhido = exatos[0]!; // empate entre profissionais: ordem alfabética (já ordenado)
    const vizinhos = vizinhosDe(doDia, alvo, 2, (s) => s.inicio.getTime() !== alvo);
    return {
      horarios: [paraDto(escolhido, clinica.fuso), ...vizinhos.map((s) => paraDto(s, clinica.fuso))],
      horaPreferidaDisponivel: true,
    };
  }

  const motivo = await diagnosticar(ctx, args, minutos);
  const prefixo = `${args.hora} de ${descreverData(data)} não está disponível — ${motivo}.`;

  const proximos = vizinhosDe(doDia, alvo, 3, () => true);
  if (proximos.length > 0) {
    return {
      horarios: proximos.map((s) => paraDto(s, clinica.fuso)),
      horaPreferidaDisponivel: false,
      observacao: `${prefixo} Opções mais próximas nesse dia.`,
    };
  }
  // Nada nesse dia: próximas datas com vaga
  const r = await sugerirHorarios(ctx, { clinica, proc, profissionais, dataInicial: data });
  return {
    horarios: r.horarios,
    horaPreferidaDisponivel: false,
    observacao: r.horarios.length > 0 ? `${prefixo} Não há vagas nesse dia; mostrando as próximas datas.` : `${prefixo} ${r.observacao ?? ''}`.trim(),
  };
}

/** Até `n` slots de início distinto mais próximos de `alvo`, em ordem cronológica (priorizando um antes e um depois). */
function vizinhosDe(slots: Slot[], alvo: number, n: number, filtro: (s: Slot) => boolean): Slot[] {
  const unicos: Slot[] = [];
  for (const s of slots.filter(filtro)) if (!unicos.some((u) => u.inicio.getTime() === s.inicio.getTime())) unicos.push(s);
  const porProximidade = [...unicos].sort((a, b) => Math.abs(a.inicio.getTime() - alvo) - Math.abs(b.inicio.getTime() - alvo));
  const escolhidos: Slot[] = [];
  const antes = unicos.filter((s) => s.inicio.getTime() < alvo).sort((a, b) => b.inicio.getTime() - a.inicio.getTime())[0];
  const depois = unicos.filter((s) => s.inicio.getTime() > alvo).sort((a, b) => a.inicio.getTime() - b.inicio.getTime())[0];
  for (const s of [antes, depois]) if (s && escolhidos.length < n) escolhidos.push(s);
  for (const s of porProximidade) if (escolhidos.length < n && !escolhidos.includes(s)) escolhidos.push(s);
  return escolhidos.sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
}

/** Motivo verdadeiro e específico pelo qual o horário exato não é uma vaga. "Ocupado" só se houver consulta. */
async function diagnosticar(
  ctx: Contexto,
  args: { clinica: ClinicaAgenda; proc: ProcedimentoAgenda; profissionais: ProfissionalAgenda[]; profissionalFiltrado: boolean; data: string },
  minutos: number,
): Promise<string> {
  const { clinica, proc, profissionais, data } = args;
  const inicio = instanteLocal(data, minutos, clinica.fuso).getTime();
  const fim = minutos + proc.duracao_min;
  const agora = ctx.agora().getTime();
  const { gradeMin, antecedenciaMin } = ctx.agenda;

  const [feriado] = await ctx.db
    .select({ d: feriados.descricao })
    .from(feriados)
    .where(and(eq(feriados.clinica_id, clinica.id), eq(feriados.data, data)));
  if (feriado) return `feriado (${feriado.d}), a clínica não atende`;

  const func = clinica.horario[chaveDoDia(data)] as { abre: string; fecha: string } | null | undefined;
  if (!func) return `a clínica não atende ${descreverData(data).split(',')[0]}`;

  if (inicio <= agora) return 'esse horário já passou';
  if (inicio < agora + antecedenciaMin * 60000) {
    return `é preciso marcar com pelo menos ${antecedenciaMin / 60} hora(s) de antecedência`;
  }
  if (minutos % gradeMin !== 0) {
    return `fora da grade de início: os horários começam de ${gradeMin} em ${gradeMin} minutos (ex.: ${hhmm(Math.floor(minutos / gradeMin) * gradeMin)} ou ${hhmm((Math.floor(minutos / gradeMin) + 1) * gradeMin)})`;
  }
  const abre = paraMinutos(func.abre);
  const fecha = paraMinutos(func.fecha);
  if (minutos < abre || fim > fecha) {
    return `fora do horário de funcionamento da clínica (${descreverData(data).split(',')[0]}: ${func.abre} às ${func.fecha}; ${proc.nome} dura ${proc.duracao_min} min e precisa terminar até o fechamento)`;
  }
  const almoco = clinica.horario.intervalo_almoco as { inicio: string; fim: string } | null | undefined;
  if (almoco && minutos < paraMinutos(almoco.fim) && fim > paraMinutos(almoco.inicio)) {
    return `coincide com o intervalo de almoço da clínica (${almoco.inicio} às ${almoco.fim}; ${proc.nome} dura ${proc.duracao_min} min)`;
  }

  // Expediente dos profissionais elegíveis nesse dia
  const exps = await ctx.db
    .select()
    .from(expedientesProfissional)
    .where(inArray(expedientesProfissional.profissional_id, profissionais.map((p) => p.id)));
  const dow = diaDaSemana(data);
  const cobre = (profId: string) =>
    exps.some((e) => e.profissional_id === profId && e.dia_semana === dow && paraMinutos(e.hora_inicio) <= minutos && paraMinutos(e.hora_fim) >= fim);
  const quemAtende = profissionais.filter((p) => exps.some((e) => e.profissional_id === p.id && e.dia_semana === dow));
  const alvoDesc = args.profissionalFiltrado ? profissionais[0]!.nome : 'nenhum profissional que realiza este procedimento';

  if (quemAtende.length === 0) return `${alvoDesc} ${args.profissionalFiltrado ? 'não atende' : 'atende'} nesse dia da semana`;
  if (!profissionais.some((p) => cobre(p.id))) {
    const janelas = quemAtende
      .map((p) => {
        const j = exps
          .filter((e) => e.profissional_id === p.id && e.dia_semana === dow)
          .map((e) => `${e.hora_inicio.slice(0, 5)} às ${e.hora_fim.slice(0, 5)}`)
          .join(' e ');
        return `${p.nome} (${j})`;
      })
      .join('; ');
    return `fora do expediente do profissional; nesse dia atende: ${janelas}. ${proc.nome} dura ${proc.duracao_min} min`;
  }

  // Estrutura toda válida: só pode ser conflito com consulta existente
  return args.profissionalFiltrado
    ? `ocupado: ${profissionais[0]!.nome} já tem consulta nesse horário`
    : 'ocupado: já existe consulta nesse horário para os profissionais que realizam este procedimento';
}
