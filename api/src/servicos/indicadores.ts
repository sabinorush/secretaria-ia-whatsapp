import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
import { buscasConhecimento, clinicas, confirmacoesEnviadas, consultas, handoffs, mensagens } from '../db/schema.js';
import type { ResultadoBusca } from './conhecimento.js';
import type { Contexto } from './contexto.js';
import { ErroNegocio } from './erros.js';
import { dataLocal, instanteLocal, somarDias } from './fuso.js';
import { ANTECEDENCIA_SEM_RESPOSTA_MS } from './confirmacao.js';

export const TITULO_SEM_RESPOSTA = 'Sem resposta no FAQ';
const MAX_TEMAS = 8;
const MAX_EXEMPLOS = 3;
const MAX_BUSCAS_ANALISADAS = 5000;

/** Janela em que um aviso de sem-resposta substitui a busca original da mesma pergunta. */
export const JANELA_SEM_RESPOSTA_MIN = 10;

export const normalizarPergunta = (t: string) =>
  t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * O agente constatou que o FAQ não respondeu: grava uma linha "sem resposta" (sem documento). Para a busca original não
 * inflar o tema do documento que veio em primeiro por acaso:
 * - com `buscas` (vínculo explícito: o texto EXATO das perguntas que o agente enviou a /internal/conhecimento/buscar
 *   neste atendimento e que não trouxeram a resposta), a busca mais recente da mesma clínica com exatamente esse texto
 *   nos últimos JANELA_SEM_RESPOSTA_MIN minutos é marcada "desconsiderada" (uma por texto; sem correspondência, nada);
 * - sem `buscas` (fallback), a mais recente com a `pergunta` igual após normalizar (sem acento, caixa e pontuação).
 */
export async function registrarSemResposta(
  ctx: Pick<Contexto, 'db'>,
  clinicaId: string,
  pergunta: string,
  buscas?: string[],
): Promise<void> {
  await ctx.db.transaction(async (tx) => {
    const recentes = await tx
      .select({ id: buscasConhecimento.id, pergunta: buscasConhecimento.pergunta })
      .from(buscasConhecimento)
      .where(
        and(
          eq(buscasConhecimento.clinica_id, clinicaId),
          eq(buscasConhecimento.sem_resposta, false),
          eq(buscasConhecimento.desconsiderada, false),
          sql`${buscasConhecimento.criado_em} > now() - make_interval(mins => ${JANELA_SEM_RESPOSTA_MIN})`,
        ),
      )
      .orderBy(desc(buscasConhecimento.criado_em)) // mais recente primeiro
      .limit(200);
    const ids = new Set<string>();
    if (buscas) {
      for (const texto of new Set(buscas.map((t) => t.trim()))) {
        const achada = recentes.find((r) => r.pergunta === texto);
        if (achada) ids.add(achada.id);
      }
    } else {
      const alvo = normalizarPergunta(pergunta);
      const achada = alvo ? recentes.find((r) => normalizarPergunta(r.pergunta) === alvo) : undefined;
      if (achada) ids.add(achada.id);
    }
    for (const id of ids) await tx.update(buscasConhecimento).set({ desconsiderada: true }).where(eq(buscasConhecimento.id, id));
    await tx.insert(buscasConhecimento).values({ clinica_id: clinicaId, pergunta: pergunta.slice(0, 1000), sem_resposta: true });
  });
}

/**
 * Registra a busca do agente para o indicador de perguntas frequentes. Nunca atrasa nem derruba a busca:
 * quem chama dispara sem aguardar, e qualquer erro vira só um log.
 */
export async function registrarBusca(
  ctx: Pick<Contexto, 'db' | 'log'>,
  clinicaId: string,
  pergunta: string,
  resultados: ResultadoBusca[],
): Promise<void> {
  try {
    const melhor = resultados[0];
    await ctx.db.insert(buscasConhecimento).values({
      clinica_id: clinicaId,
      pergunta: pergunta.slice(0, 1000),
      documento_id: melhor?.id ?? null,
      documento_titulo: melhor?.titulo ?? null,
      similaridade: melhor?.similaridade ?? null,
    });
  } catch (erro) {
    ctx.log.error({ err: erro, clinicaId }, 'Falha ao registrar a busca no FAQ (a busca não é afetada)');
  }
}

export interface Indicadores {
  periodo: { inicio: string; fim: string; dias: number };
  agendamentos: { criados: number; cancelados: number; porDia: { data: string; criados: number }[] };
  confirmacoes: {
    enviadas: number;
    confirmadas: number;
    pedidosRemarcacao: number;
    semResposta: number;
    aguardando: number;
    taxaConfirmacao: number | null;
  };
  conversas: {
    ativas: number;
    transferidas: number;
    taxaTransferencia: number | null;
    porMotivo: { motivo: string; total: number }[];
  };
  perguntas: { documentoId: string | null; titulo: string; total: number; exemplos: string[] }[];
}

/**
 * Indicadores dos últimos `dias` dias até hoje (inclusive), no fuso da clínica. `criados` conta as consultas criadas
 * no período; hoje todas vêm do bot (não há agendamento manual pelo painel).
 */
export async function calcularIndicadores(ctx: Contexto, clinicaId: string, dias: number): Promise<Indicadores> {
  const [clinica] = await ctx.db.select({ fuso: clinicas.fuso }).from(clinicas).where(eq(clinicas.id, clinicaId));
  if (!clinica) throw new ErroNegocio(404, 'clinica_nao_encontrada');
  const { fuso } = clinica;
  const agora = ctx.agora();
  const fim = dataLocal(agora, fuso);
  const inicio = somarDias(fim, -(dias - 1));
  const de = instanteLocal(inicio, 0, fuso);
  const ate = instanteLocal(somarDias(fim, 1), 0, fuso);

  const contar = async (consulta: Promise<{ n: number }[]>) => Number((await consulta)[0]?.n ?? 0);

  const [criados, cancelados, porDiaLinhas, enviadas, ativas, transferidas, motivos, buscas] = await Promise.all([
    contar(
      ctx.db
        .select({ n: sql<number>`count(*)` })
        .from(consultas)
        .where(and(eq(consultas.clinica_id, clinicaId), gte(consultas.criado_em, de), lt(consultas.criado_em, ate))),
    ),
    contar(
      ctx.db
        .select({ n: sql<number>`count(*)` })
        .from(consultas)
        .where(and(eq(consultas.clinica_id, clinicaId), gte(consultas.cancelada_em, de), lt(consultas.cancelada_em, ate))),
    ),
    ctx.db
      .select({ data: sql<string>`to_char(${consultas.criado_em} at time zone ${fuso}, 'YYYY-MM-DD')`, n: sql<number>`count(*)` })
      .from(consultas)
      .where(and(eq(consultas.clinica_id, clinicaId), gte(consultas.criado_em, de), lt(consultas.criado_em, ate)))
      .groupBy(sql`1`),
    ctx.db
      .select({ resposta: confirmacoesEnviadas.resposta, inicio: confirmacoesEnviadas.inicio_consulta })
      .from(confirmacoesEnviadas)
      .where(and(eq(confirmacoesEnviadas.clinica_id, clinicaId), gte(confirmacoesEnviadas.enviada_em, de), lt(confirmacoesEnviadas.enviada_em, ate))),
    contar(
      ctx.db
        .select({ n: sql<number>`count(distinct ${mensagens.conversa_id})` })
        .from(mensagens)
        .where(
          and(eq(mensagens.clinica_id, clinicaId), eq(mensagens.autor, 'paciente'), gte(mensagens.criado_em, de), lt(mensagens.criado_em, ate)),
        ),
    ),
    contar(
      ctx.db
        .select({ n: sql<number>`count(distinct ${handoffs.conversa_id})` })
        .from(handoffs)
        .where(and(eq(handoffs.clinica_id, clinicaId), gte(handoffs.iniciado_em, de), lt(handoffs.iniciado_em, ate))),
    ),
    ctx.db
      .select({
        motivo: sql<string>`case when ${handoffs.origem} = 'painel' then 'assumida_painel' else coalesce(${handoffs.motivo}, 'outro') end`,
        total: sql<number>`count(distinct ${handoffs.conversa_id})`,
      })
      .from(handoffs)
      .where(and(eq(handoffs.clinica_id, clinicaId), gte(handoffs.iniciado_em, de), lt(handoffs.iniciado_em, ate)))
      .groupBy(sql`1`),
    ctx.db
      .select({
        pergunta: buscasConhecimento.pergunta,
        documentoId: buscasConhecimento.documento_id,
        titulo: buscasConhecimento.documento_titulo,
        similaridade: buscasConhecimento.similaridade,
        semResposta: buscasConhecimento.sem_resposta,
      })
      .from(buscasConhecimento)
      .where(
        and(
          eq(buscasConhecimento.clinica_id, clinicaId),
          eq(buscasConhecimento.desconsiderada, false),
          gte(buscasConhecimento.criado_em, de),
          lt(buscasConhecimento.criado_em, ate),
        ),
      )
      .orderBy(desc(buscasConhecimento.criado_em))
      .limit(MAX_BUSCAS_ANALISADAS),
  ]);

  // agendamentos por dia (todos os dias do período, inclusive zeros)
  const porDiaMapa = new Map(porDiaLinhas.map((l) => [l.data, Number(l.n)]));
  const porDia = Array.from({ length: dias }, (_, i) => {
    const data = somarDias(inicio, i);
    return { data, criados: porDiaMapa.get(data) ?? 0 };
  });

  // Confirmações enviadas no período, pelo HISTÓRICO (a remarcação zera as colunas da consulta). Vale a última resposta;
  // sem resposta segue a regra das 2 h com a data da consulta registrada no envio.
  const confirmadas = enviadas.filter((e) => e.resposta === 'confirmada').length;
  const pedidosRemarcacao = enviadas.filter((e) => e.resposta === 'remarcacao_pedida').length;
  const faltam = (e: { inicio: Date }) => e.inicio.getTime() - agora.getTime();
  const semResposta = enviadas.filter((e) => !e.resposta && faltam(e) <= ANTECEDENCIA_SEM_RESPOSTA_MS).length;
  const aguardando = enviadas.filter((e) => !e.resposta && faltam(e) > ANTECEDENCIA_SEM_RESPOSTA_MS).length;

  // perguntas por documento mais relevante; abaixo da similaridade mínima = tema "sem resposta"
  const temas = new Map<string, { documentoId: string | null; titulo: string; total: number; exemplos: string[] }>();
  for (const b of buscas) {
    // Sem resposta: o agente avisou (sem-resposta), a busca não trouxe nada ou, OPCIONAL e desligado por padrão, a
    // similaridade ficou abaixo de RAG_SIMILARIDADE_MINIMA (a similaridade do e5-small não separa bem os casos).
    const relevante = !b.semResposta && b.documentoId !== null && (ctx.similaridadeMinima <= 0 || (b.similaridade ?? 0) >= ctx.similaridadeMinima);
    const chave = relevante ? b.documentoId! : 'sem-resposta';
    let t = temas.get(chave);
    if (!t) {
      t = { documentoId: relevante ? b.documentoId : null, titulo: relevante ? (b.titulo ?? '') : TITULO_SEM_RESPOSTA, total: 0, exemplos: [] };
      temas.set(chave, t);
    }
    t.total++;
    if (t.exemplos.length < MAX_EXEMPLOS && !t.exemplos.includes(b.pergunta)) t.exemplos.push(b.pergunta);
  }
  const perguntas = [...temas.values()].sort((a, b) => b.total - a.total || a.titulo.localeCompare(b.titulo)).slice(0, MAX_TEMAS);

  return {
    periodo: { inicio, fim, dias },
    agendamentos: { criados, cancelados, porDia },
    confirmacoes: {
      enviadas: enviadas.length,
      confirmadas,
      pedidosRemarcacao,
      semResposta,
      aguardando,
      taxaConfirmacao: enviadas.length > 0 ? confirmadas / enviadas.length : null,
    },
    conversas: {
      ativas,
      transferidas,
      taxaTransferencia: ativas > 0 ? Math.min(1, transferidas / ativas) : null,
      porMotivo: motivos.map((m) => ({ motivo: m.motivo, total: Number(m.total) })).sort((a, b) => b.total - a.total || a.motivo.localeCompare(b.motivo)),
    },
    perguntas,
  };
}
