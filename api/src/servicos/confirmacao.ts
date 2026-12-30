import { and, desc, eq, gt, gte, isNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { clinicas, confirmacoesEnviadas, consultas, conversas, mensagens, pacientes, procedimentos, profissionais } from '../db/schema.js';
import type { BotaoTemplate } from '../providers/whatsapp/WhatsAppProvider.js';
import type { Contexto } from './contexto.js';
import { ErroAgenda } from './erros.js';
import { dataLocal, descreverData, instanteLocal, partesLocais, somarDias } from './fuso.js';
import { publicarEventos } from './resumo-conversa.js';

/**
 * Confirmação D-1.
 *
 * GARANTIA CONTRA ENVIO DUPLICADO: antes de enviar, a consulta é RESERVADA de forma atômica no Postgres
 * (`UPDATE ... SET confirmacao_enviada_em = <agora> WHERE status = 'agendada' AND confirmacao_enviada_em IS NULL
 * RETURNING id`). Só quem recebe a linha de volta envia; duas execuções concorrentes (mesmo processo ou duas
 * instâncias da API no mesmo banco) nunca reservam a mesma consulta. Se o envio falhar, a reserva é desfeita
 * (apenas se ainda for a nossa) e a consulta fica elegível na próxima rodada. Preferimos "no máximo uma vez":
 * se o processo morrer entre a reserva e o envio, aquela confirmação se perde (a recepção a vê como "não
 * respondida" na agenda), mas nunca duplica.
 */

export const ANTECEDENCIA_SEM_RESPOSTA_MS = 2 * 3_600_000;

export const BOTAO_CONFIRMAR = 'Confirmar';
export const BOTAO_REMARCAR = 'Remarcar';

export const idBotao = (tipo: 'confirmar' | 'remarcar', consultaId: string) => `${tipo}:${consultaId}`;

const RE_BOTAO = /^(confirmar|remarcar):([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

export interface AcaoBotao {
  tipo: 'confirmar' | 'remarcar';
  consultaId: string;
}

/** Interpreta o id do botão; `null` se não for um botão da confirmação (vira mensagem de texto normal). */
export function interpretarBotao(id: string | undefined | null): AcaoBotao | null {
  const m = id ? RE_BOTAO.exec(id.trim()) : null;
  return m ? { tipo: m[1]!.toLowerCase() as AcaoBotao['tipo'], consultaId: m[2]!.toLowerCase() } : null;
}

export const tituloDoBotao = (tipo: AcaoBotao['tipo']) => (tipo === 'confirmar' ? BOTAO_CONFIRMAR : BOTAO_REMARCAR);

const dois = (n: number) => String(n).padStart(2, '0');

/** "terça-feira, 13/10 às 09:00" no fuso da clínica. */
export function descreverQuando(inicio: Date, fuso: string): string {
  const l = partesLocais(inicio, fuso);
  return `${descreverData(dataLocal(inicio, fuso))} às ${dois(l.hora)}:${dois(l.minuto)}`;
}

/**
 * Texto da confirmação. Para a Cloud API é o corpo do template aprovado na Meta (variáveis {{1}} a {{4}} = nome,
 * procedimento, data e hora, profissional): o README documenta o cadastro. Também é o que fica gravado no histórico.
 */
export function montarConfirmacao(d: { nome: string | null; procedimento: string; inicio: Date; profissional: string; fuso: string; consultaId: string }) {
  const parametros = [d.nome?.trim() || 'paciente', d.procedimento, descreverQuando(d.inicio, d.fuso), d.profissional];
  const texto = `Olá, ${parametros[0]}! Lembrete da sua consulta de ${parametros[1]} em ${parametros[2]}, com ${parametros[3]}. Você confirma a sua presença?`;
  const botoes: BotaoTemplate[] = [
    { id: idBotao('confirmar', d.consultaId), titulo: BOTAO_CONFIRMAR },
    { id: idBotao('remarcar', d.consultaId), titulo: BOTAO_REMARCAR },
  ];
  return { texto, parametros, botoes };
}

// ---------- situação da confirmação (agenda do painel e indicadores) ----------
export type SituacaoConfirmacao = 'nao_enviada' | 'aguardando' | 'sem_resposta' | 'confirmada' | 'remarcacao_pedida';

export function situacaoConfirmacao(
  c: { status: 'agendada' | 'confirmada' | 'cancelada' | 'faltou'; inicio: Date; enviadaEm: Date | null; respondidaEm: Date | null },
  agora: Date,
): SituacaoConfirmacao {
  if (!c.enviadaEm || c.status === 'cancelada') return 'nao_enviada';
  if (c.status === 'confirmada') return 'confirmada';
  if (c.status === 'faltou') return 'sem_resposta';
  if (c.respondidaEm) return 'remarcacao_pedida';
  return c.inicio.getTime() - agora.getTime() > ANTECEDENCIA_SEM_RESPOSTA_MS ? 'aguardando' : 'sem_resposta';
}

// ---------- histórico (alimenta os indicadores) ----------
/**
 * Registra no histórico a resposta à confirmação MAIS RECENTE da consulta (vale a última resposta: confirmar e depois
 * pedir remarcação conta como pedido de remarcação). Sem confirmação enviada (ex.: o paciente confirmou por texto uma
 * consulta que nunca recebeu o D-1) não há linha e nada é feito.
 */
export async function registrarRespostaConfirmacao(
  db: Db,
  consultaId: string,
  resposta: 'confirmada' | 'remarcacao_pedida',
  quando: Date,
): Promise<void> {
  await db
    .update(confirmacoesEnviadas)
    .set({
      resposta,
      // clicar de novo na mesma resposta preserva o primeiro horário
      respondida_em: sql`case when ${confirmacoesEnviadas.resposta} is not distinct from ${resposta} then ${confirmacoesEnviadas.respondida_em} else ${quando} end`,
    })
    .where(
      eq(
        confirmacoesEnviadas.id,
        sql`(select h.id from confirmacoes_enviadas h where h.consulta_id = ${consultaId} order by h.enviada_em desc limit 1)`,
      ),
    );
}

// ---------- resposta por botão ----------
export interface ResultadoBotao {
  estado: 'ok' | 'cancelada' | 'passada' | 'inexistente';
  procedimento?: string;
  quando?: string;
}

/**
 * Aplica o botão tocado pelo paciente. `confirmar` -> status `confirmada` + `confirmacao_respondida_em`
 * (idempotente: o primeiro horário de resposta é preservado). `remarcar` -> registra `confirmacao_respondida_em`
 * e volta o status para `agendada` (situação "remarcação pedida" na agenda). Consulta cancelada, passada, de outro
 * paciente ou de outra clínica: nada é alterado.
 */
export async function aplicarBotao(
  db: Db,
  agora: Date,
  clinicaId: string,
  pacienteId: string,
  acao: AcaoBotao,
): Promise<ResultadoBotao> {
  const [c] = await db
    .select({
      id: consultas.id,
      status: consultas.status,
      inicio: consultas.inicio,
      procedimento: procedimentos.nome,
      fuso: clinicas.fuso,
    })
    .from(consultas)
    .innerJoin(procedimentos, eq(procedimentos.id, consultas.procedimento_id))
    .innerJoin(clinicas, eq(clinicas.id, consultas.clinica_id))
    .where(and(eq(consultas.id, acao.consultaId), eq(consultas.clinica_id, clinicaId), eq(consultas.paciente_id, pacienteId)));
  if (!c) return { estado: 'inexistente' };
  const info = { procedimento: c.procedimento, quando: descreverQuando(c.inicio, c.fuso) };
  if (c.status === 'cancelada') return { estado: 'cancelada', ...info };
  if (c.status === 'faltou' || c.inicio.getTime() <= agora.getTime()) return { estado: 'passada', ...info };

  if (acao.tipo === 'confirmar') {
    await db
      .update(consultas)
      .set({ status: 'confirmada', confirmacao_respondida_em: sql`coalesce(${consultas.confirmacao_respondida_em}, ${agora})` })
      .where(eq(consultas.id, c.id));
    await registrarRespostaConfirmacao(db, c.id, 'confirmada', agora);
  } else {
    await db.update(consultas).set({ status: 'agendada', confirmacao_respondida_em: agora }).where(eq(consultas.id, c.id));
    await registrarRespostaConfirmacao(db, c.id, 'remarcacao_pedida', agora);
  }
  return { estado: 'ok', ...info };
}

/** Texto fixo (sem LLM) com que a clínica responde ao toque no botão. `null` = segue o fluxo normal (remarcar ok). */
export function textoRespostaBotao(tipo: AcaoBotao['tipo'], r: ResultadoBotao): string | null {
  if (r.estado === 'ok') {
    return tipo === 'confirmar'
      ? `Consulta confirmada! Esperamos você em ${r.quando}, para ${r.procedimento}. Até lá!`
      : null;
  }
  const oQue = tipo === 'confirmar' ? 'confirmar' : 'remarcar';
  if (r.estado === 'cancelada') {
    return `Essa consulta já foi cancelada, então não há o que ${oQue}. Se quiser, é só me dizer que marcamos um novo horário.`;
  }
  if (r.estado === 'passada') {
    return `Essa consulta já passou, então não consigo ${oQue} por aqui. Se quiser, posso ajudar a marcar um novo horário.`;
  }
  return 'Não encontrei essa consulta no seu cadastro. Se precisar de ajuda, é só me escrever por aqui.';
}

/** Mensagem do paciente registrada ao pedir remarcação pelo botão. */
export const textoPedidoRemarcacao = (r: ResultadoBotao) => `Quero remarcar minha consulta de ${r.procedimento} de ${r.quando}`;

// ---------- envio ----------
const ultimaAtividade = sql`coalesce((select max(m.criado_em) from mensagens m where m.conversa_id = ${conversas.id}), ${conversas.criado_em})`;

/** Conversa mais recente do paciente (qualquer provider); se não houver, cria com o provider padrão. */
async function conversaDoPaciente(ctx: Contexto, clinicaId: string, pacienteId: string) {
  return ctx.db.transaction(async (tx) => {
    // mesmo lock do recebimento de mensagens: não cria conversa duplicada em paralelo
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${pacienteId}))`);
    const [c] = await tx
      .select({ id: conversas.id, provider: conversas.provider })
      .from(conversas)
      .where(and(eq(conversas.clinica_id, clinicaId), eq(conversas.paciente_id, pacienteId)))
      .orderBy(desc(ultimaAtividade))
      .limit(1);
    if (c) return c;
    const [nova] = await tx
      .insert(conversas)
      .values({ clinica_id: clinicaId, paciente_id: pacienteId, provider: ctx.confirmacao.providerPadrao })
      .returning({ id: conversas.id, provider: conversas.provider });
    return nova!;
  });
}

/** Envia o template e grava a mensagem do bot (com os botões). Lança se o ENVIO falhar; falha ao gravar só é registrada. */
async function enviarConfirmacao(ctx: Contexto, consultaId: string, enviadaEm: Date): Promise<void> {
  const [c] = await ctx.db
    .select({
      clinicaId: consultas.clinica_id,
      pacienteId: pacientes.id,
      nome: pacientes.nome,
      telefone: pacientes.telefone,
      inicio: consultas.inicio,
      procedimento: procedimentos.nome,
      profissional: profissionais.nome,
      fuso: clinicas.fuso,
    })
    .from(consultas)
    .innerJoin(pacientes, eq(pacientes.id, consultas.paciente_id))
    .innerJoin(procedimentos, eq(procedimentos.id, consultas.procedimento_id))
    .innerJoin(profissionais, eq(profissionais.id, consultas.profissional_id))
    .innerJoin(clinicas, eq(clinicas.id, consultas.clinica_id))
    .where(eq(consultas.id, consultaId));
  if (!c) throw new Error('Consulta não encontrada');

  const conversa = await conversaDoPaciente(ctx, c.clinicaId, c.pacienteId);
  const msg = montarConfirmacao({ ...c, consultaId });
  // Template pode ser enviado fora da janela de 24h; o provider da conversa decide o formato
  const resultado = await ctx.providers(conversa.provider).enviarTemplate(
    c.telefone,
    ctx.confirmacao.template,
    ctx.confirmacao.idioma,
    msg.parametros,
    msg.botoes,
  );

  // Histórico da confirmação (os indicadores não podem depender das colunas da consulta, que a remarcação zera)
  try {
    await ctx.db
      .insert(confirmacoesEnviadas)
      .values({ clinica_id: c.clinicaId, consulta_id: consultaId, inicio_consulta: c.inicio, enviada_em: enviadaEm });
  } catch (erro) {
    ctx.log.error({ err: erro, consultaId }, 'Confirmação enviada, mas falhou ao gravar o histórico dos indicadores');
  }

  try {
    const [gravada] = await ctx.db
      .insert(mensagens)
      .values({
        clinica_id: c.clinicaId,
        conversa_id: conversa.id,
        autor: 'bot',
        conteudo: msg.texto,
        botoes: msg.botoes,
        whatsapp_message_id: resultado.whatsappMessageId ?? null,
        criado_em: sql`clock_timestamp()`,
      })
      .returning({ id: mensagens.id });
    await publicarEventos(ctx, { clinicaId: c.clinicaId, conversaId: conversa.id, mensagemId: gravada!.id });
  } catch (erro) {
    // O paciente JÁ recebeu: não desfazemos a reserva (evita duplicar), só deixamos rastro.
    ctx.log.error({ err: erro, consultaId }, 'Confirmação enviada, mas falhou ao gravar a mensagem no histórico');
  }
}

export interface ResultadoEnvioConfirmacoes {
  data: string;
  enviadas: number;
  ignoradas: number;
  falhas: number;
}

/** Reserva atômica + envio de uma consulta. 'ignorada' = outra execução já reservou (ou deixou de ser elegível). */
async function reservarEEnviar(ctx: Contexto, consultaId: string): Promise<'enviada' | 'ignorada' | 'falha'> {
  const agora = ctx.agora();
  const [reservada] = await ctx.db
    .update(consultas)
    .set({ confirmacao_enviada_em: agora })
    .where(
      and(
        eq(consultas.id, consultaId),
        eq(consultas.status, 'agendada'),
        isNull(consultas.confirmacao_enviada_em),
        gt(consultas.inicio, agora),
      ),
    )
    .returning({ id: consultas.id });
  if (!reservada) return 'ignorada';

  try {
    await enviarConfirmacao(ctx, consultaId, agora);
    return 'enviada';
  } catch (erro) {
    ctx.log.error({ err: erro, consultaId }, 'Falha ao enviar a confirmação D-1; a reserva foi desfeita e haverá nova tentativa');
    try {
      // só desfaz se a reserva ainda for a nossa (mesmo instante)
      await ctx.db
        .update(consultas)
        .set({ confirmacao_enviada_em: null })
        .where(and(eq(consultas.id, consultaId), eq(consultas.confirmacao_enviada_em, agora)));
    } catch (erroDesfazer) {
      ctx.log.error({ err: erroDesfazer, consultaId }, 'Falha ao desfazer a reserva da confirmação');
    }
    return 'falha';
  }
}

/**
 * Envia a confirmação das consultas `agendada` da `data` (YYYY-MM-DD, fuso da clínica) que ainda não receberam.
 * `ignoradas` = consultas da data que não foram enviadas nem falharam (já enviadas, canceladas, passadas...).
 */
export async function enviarConfirmacoes(ctx: Contexto, clinicaId: string, data: string): Promise<ResultadoEnvioConfirmacoes> {
  const [clinica] = await ctx.db.select({ fuso: clinicas.fuso }).from(clinicas).where(eq(clinicas.id, clinicaId));
  if (!clinica) throw new ErroAgenda(404, 'clinica_nao_encontrada', 'Clínica não encontrada.');
  const de = instanteLocal(data, 0, clinica.fuso);
  const ate = instanteLocal(somarDias(data, 1), 0, clinica.fuso);

  const doDia = await ctx.db
    .select({ id: consultas.id, status: consultas.status, enviadaEm: consultas.confirmacao_enviada_em, inicio: consultas.inicio })
    .from(consultas)
    .where(and(eq(consultas.clinica_id, clinicaId), gte(consultas.inicio, de), lt(consultas.inicio, ate)))
    .orderBy(consultas.inicio);
  const agora = ctx.agora().getTime();
  const candidatas = doDia.filter((c) => c.status === 'agendada' && !c.enviadaEm && c.inicio.getTime() > agora);

  let enviadas = 0;
  let falhas = 0;
  for (const c of candidatas) {
    const r = await reservarEEnviar(ctx, c.id);
    if (r === 'enviada') enviadas++;
    else if (r === 'falha') falhas++;
  }
  return { data, enviadas, ignoradas: doDia.length - enviadas - falhas, falhas };
}

/** Horas após a CONFIRMACAO_HORA em que uma nova tentativa (retry do job) ainda pode enviar. */
const JANELA_RETRY_H = 3;

/**
 * Rodada do agendador (a fila dispara de hora em hora): para cada clínica cuja hora local é `hora`, envia as
 * confirmações das consultas de amanhã. Nas novas tentativas do job (`tentativa > 0`, após falha) vale também
 * até `JANELA_RETRY_H` horas depois, para as consultas que falharam serem reenviadas. Consulta marcada depois dessa
 * hora para o dia seguinte não recebe confirmação automática (limitação documentada); o disparo manual do painel
 * cobre esse caso. Com `lancarNaFalha`, qualquer falha faz a rodada lançar erro (o BullMQ refaz o job com backoff);
 * a reserva atômica garante que o retry só reenvia o que ainda não foi enviado.
 */
export async function executarRodadaConfirmacao(
  ctx: Contexto,
  hora: number,
  opcoes: { tentativa?: number; lancarNaFalha?: boolean } = {},
): Promise<ResultadoEnvioConfirmacoes[]> {
  const todas = await ctx.db.select({ id: clinicas.id, fuso: clinicas.fuso }).from(clinicas);
  const agora = ctx.agora();
  const resultados: ResultadoEnvioConfirmacoes[] = [];
  let falhou = false;
  for (const c of todas) {
    const h = partesLocais(agora, c.fuso).hora;
    const naHora = (opcoes.tentativa ?? 0) > 0 ? h >= hora && h < hora + JANELA_RETRY_H : h === hora;
    if (!naHora) continue;
    try {
      const r = await enviarConfirmacoes(ctx, c.id, somarDias(dataLocal(agora, c.fuso), 1));
      ctx.log.info({ clinicaId: c.id, ...r }, 'Confirmações D-1 processadas');
      if (r.falhas > 0) falhou = true;
      resultados.push(r);
    } catch (erro) {
      // uma clínica com problema não impede as demais
      ctx.log.error({ err: erro, clinicaId: c.id }, 'Falha ao processar as confirmações D-1 da clínica');
      falhou = true;
    }
  }
  if (falhou && opcoes.lancarNaFalha) throw new Error('Houve falhas nas confirmações D-1; nova tentativa agendada pelo BullMQ');
  return resultados;
}
