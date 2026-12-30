import { and, count, eq, isNull, lte, sql } from 'drizzle-orm';
import { conversas, mensagens, pacientes } from '../db/schema.js';
import type { MensagemRecebida } from '../providers/whatsapp/WhatsAppProvider.js';
import type { NomeProvider } from '../providers/whatsapp/fabrica.js';
import type { Contexto } from './contexto.js';
import { ErroNegocio } from './erros.js';
import { aplicarBotao, interpretarBotao, textoPedidoRemarcacao, textoRespostaBotao } from './confirmacao.js';
import { publicarEventos } from './resumo-conversa.js';
import type { Db } from '../db/conexao.js';

export interface ResultadoRecebimento {
  /** Verdadeiro quando o `whatsapp_message_id` já existia (nada foi gravado). */
  duplicada: boolean;
  conversaId?: string;
  mensagemId?: string;
  enfileirada: boolean;
}

export interface EntradaRecebimento {
  clinicaId: string;
  provider: NomeProvider;
  mensagem: MensagemRecebida;
  /** Nome a gravar no paciente (só o simulador informa; o nome de perfil do WhatsApp não é o nome do paciente). */
  nomePaciente?: string;
}

/**
 * Recebe uma mensagem do paciente (webhook ou simulador): paciente -> conversa -> mensagem -> fila.
 * Idempotente por `whatsapp_message_id` (ON CONFLICT DO NOTHING, atômico).
 */
export async function receberMensagem(ctx: Contexto, entrada: EntradaRecebimento): Promise<ResultadoRecebimento> {
  const { clinicaId, provider, mensagem, nomePaciente } = entrada;

  const gravada = await ctx.db.transaction(async (tx) => {
    const [paciente] = await tx
      .insert(pacientes)
      .values({ clinica_id: clinicaId, telefone: mensagem.telefone, nome: nomePaciente ?? null })
      .onConflictDoUpdate({
        target: [pacientes.clinica_id, pacientes.telefone],
        set: { nome: sql`coalesce(${pacientes.nome}, excluded.nome)` },
      })
      .returning({ id: pacientes.id });
    if (!paciente) throw new Error('Falha ao obter o paciente');

    // Serializa TODO o recebimento do mesmo paciente (criação de conversa e gravação da mensagem),
    // segurando o lock até o commit. Como o criado_em é tirado depois do lock, nenhuma mensagem com
    // criado_em menor que o de outra ainda está sem commit quando esta se torna visível: quem lê as
    // pendentes até a mensagem X enxerga todas as anteriores, e "marcar até X por criado_em" nunca
    // marca como processada uma mensagem que o worker não leu.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${paciente.id}))`);
    let [conversa] = await tx
      .select({ id: conversas.id, modo: conversas.modo })
      .from(conversas)
      .where(and(eq(conversas.paciente_id, paciente.id), eq(conversas.provider, provider)))
      .limit(1);
    if (!conversa) {
      [conversa] = await tx
        .insert(conversas)
        .values({ clinica_id: clinicaId, paciente_id: paciente.id, provider })
        .returning({ id: conversas.id, modo: conversas.modo });
    }
    if (!conversa) throw new Error('Falha ao obter a conversa');

    // clock_timestamp() (e não now()) para o criado_em refletir o instante real da gravação,
    // já que a ordem cronológica define o que é "pendente até a mensagem X".
    const [nova] = await tx
      .insert(mensagens)
      .values({
        clinica_id: clinicaId,
        conversa_id: conversa.id,
        autor: 'paciente',
        conteudo: mensagem.texto,
        whatsapp_message_id: mensagem.whatsappMessageId,
        criado_em: sql`clock_timestamp()`,
      })
      .onConflictDoNothing({ target: mensagens.whatsapp_message_id })
      .returning({ id: mensagens.id });
    if (!nova) return null; // duplicata

    await tx
      .update(conversas)
      .set({
        ultima_mensagem_em: sql`clock_timestamp()`,
        janela_expira_em: sql`clock_timestamp() + interval '24 hours'`,
      })
      .where(eq(conversas.id, conversa.id));

    // Toque num botão da confirmação D-1: resposta determinística, sem LLM
    const acao = interpretarBotao(mensagem.botaoId);
    let botao: { respostaFixa: string | null; processada: boolean } | null = null;
    if (acao) {
      const r = await aplicarBotao(tx as unknown as Db, ctx.agora(), clinicaId, paciente.id, acao);
      const respostaFixa = textoRespostaBotao(acao.tipo, r);
      // confirmar (qualquer resultado) e botões inválidos já nascem processados: o agente não é acionado
      const processada = acao.tipo === 'confirmar' || r.estado !== 'ok';
      const conteudo = acao.tipo === 'remarcar' && r.estado === 'ok' ? textoPedidoRemarcacao(r) : undefined;
      if (processada || conteudo) {
        await tx
          .update(mensagens)
          .set({ ...(processada ? { processada_em: sql`clock_timestamp()` } : {}), ...(conteudo ? { conteudo } : {}) })
          .where(eq(mensagens.id, nova.id));
      }
      botao = { respostaFixa, processada };
    }

    return { conversaId: conversa.id, modo: conversa.modo, mensagemId: nova.id, botao };
  });

  if (!gravada) {
    ctx.log.info({ whatsappMessageId: mensagem.whatsappMessageId }, 'Mensagem duplicada ignorada');
    return { duplicada: true, enfileirada: false };
  }

  // Painel em tempo real (depois do commit). Em modo humano a mensagem também é publicada: a recepção a vê na hora.
  await publicarEventos(ctx, { clinicaId, conversaId: gravada.conversaId, mensagemId: gravada.mensagemId });

  // Conversa em modo humano não é enfileirada (o bot não responde).
  let enfileirada = false;
  if (gravada.botao?.respostaFixa) {
    await responderTextoFixo(ctx, { clinicaId, conversaId: gravada.conversaId, provider, telefone: mensagem.telefone }, gravada.botao.respostaFixa);
  }
  if (gravada.modo === 'bot' && !gravada.botao?.processada) {
    // Com a trava ativa há um job processando esta conversa: não enfileira (evita processamento
    // paralelo); o POST /internal/mensagens libera a trava e re-enfileira o que ficou pendente.
    const processando = await ctx.fila.travaAtiva(gravada.conversaId).catch(() => false);
    if (!processando) enfileirada = await enfileirarSeguro(ctx, gravada.conversaId, clinicaId);
  }
  return { duplicada: false, conversaId: gravada.conversaId, mensagemId: gravada.mensagemId, enfileirada };
}

/**
 * A mensagem já está salva; se o Redis estiver fora, ela continua pendente e será
 * processada quando a próxima mensagem da conversa chegar. Por isso não propagamos o erro.
 */
export async function enfileirarSeguro(ctx: Contexto, conversaId: string, clinicaId: string): Promise<boolean> {
  try {
    await ctx.fila.enfileirar({ conversaId, clinicaId });
    return true;
  } catch (erro) {
    ctx.log.error({ err: erro, conversaId }, 'Falha ao enfileirar a conversa; mensagens seguem pendentes');
    return false;
  }
}

/** Resposta fixa da clínica (sem LLM): grava como mensagem do bot, envia ao paciente e avisa o painel. */
async function responderTextoFixo(
  ctx: Contexto,
  alvo: { clinicaId: string; conversaId: string; provider: NomeProvider; telefone: string },
  texto: string,
): Promise<void> {
  try {
    const [m] = await ctx.db
      .insert(mensagens)
      .values({ clinica_id: alvo.clinicaId, conversa_id: alvo.conversaId, autor: 'bot', conteudo: texto, criado_em: sql`clock_timestamp()` })
      .returning({ id: mensagens.id });
    // o paciente acabou de escrever: a janela de 24h está aberta
    await enviarAoPaciente(
      ctx,
      { id: alvo.conversaId, provider: alvo.provider, janelaExpiraEm: new Date(Date.now() + 3_600_000), telefone: alvo.telefone },
      m!.id,
      texto,
    );
    await publicarEventos(ctx, { clinicaId: alvo.clinicaId, conversaId: alvo.conversaId, mensagemId: m!.id });
  } catch (erro) {
    ctx.log.error({ err: erro, conversaId: alvo.conversaId }, 'Falha ao responder o botão da confirmação');
  }
}

export interface EntradaResposta {
  conversaId: string;
  conteudo: string;
  ateMensagemId: string;
  toolCalls?: unknown;
}

/** Id devolvido quando a resposta do bot é descartada (o worker espera sempre um id string). */
export const ID_DESCARTADA = '00000000-0000-0000-0000-000000000000';

export interface ResultadoResposta {
  id: string;
  /** Verdadeiro quando a resposta foi descartada porque a recepção assumiu a conversa pelo painel. */
  descartada?: boolean;
}

/**
 * Registra a resposta do bot: grava a mensagem, marca como processadas as mensagens do paciente
 * até `ateMensagemId`, envia pelo provider da conversa e re-enfileira se sobraram pendentes.
 *
 * CORRIDA COM O "ASSUMIR": se a recepção assumiu a conversa pelo painel (modo humano, origem `painel`) enquanto o
 * job do bot estava em andamento, a resposta é DESCARTADA: não é gravada, não é enviada ao paciente e as mensagens
 * pendentes continuam pendentes (a recepção responde, ou ao devolver o bot retoma com elas). A trava do Redis é
 * liberada e a resposta é 200 com `descartada: true` (nunca erro, para o worker não repetir o job). A verificação
 * roda sob `SELECT ... FOR NO KEY UPDATE` da conversa, serializada com o UPDATE do assumir. Já o handoff feito pelo próprio
 * bot (origem `bot`) NÃO descarta: a última mensagem ao paciente avisando da transferência é gravada e enviada.
 */
export async function registrarResposta(ctx: Contexto, entrada: EntradaResposta): Promise<ResultadoResposta> {
  const { conversaId, conteudo, ateMensagemId, toolCalls } = entrada;

  const [conversa] = await ctx.db
    .select({
      id: conversas.id,
      clinicaId: conversas.clinica_id,
      modo: conversas.modo,
      provider: conversas.provider,
      janelaExpiraEm: conversas.janela_expira_em,
      telefone: pacientes.telefone,
    })
    .from(conversas)
    .innerJoin(pacientes, eq(pacientes.id, conversas.paciente_id))
    .where(eq(conversas.id, conversaId));
  if (!conversa) throw new ErroNegocio(404, 'Conversa não encontrada');

  const [limite] = await ctx.db
    .select({ id: mensagens.id })
    .from(mensagens)
    .where(and(eq(mensagens.id, ateMensagemId), eq(mensagens.conversa_id, conversaId)));
  if (!limite) throw new ErroNegocio(422, 'ateMensagemId não pertence a esta conversa');

  const resultado = await ctx.db.transaction(async (tx) => {
    const [atual] = await tx
      .select({ modo: conversas.modo, origem: conversas.handoff_origem })
      .from(conversas)
      .where(eq(conversas.id, conversaId))
      .for('no key update');
    if (!atual) throw new ErroNegocio(404, 'Conversa não encontrada');
    if (atual.modo === 'humano' && atual.origem === 'painel') return null;

    const [bot] = await tx
      .insert(mensagens)
      .values({
        clinica_id: conversa.clinicaId,
        conversa_id: conversaId,
        autor: 'bot',
        conteudo,
        tool_calls: toolCalls ?? null,
        criado_em: sql`clock_timestamp()`,
      })
      .returning({ id: mensagens.id });
    if (!bot) throw new Error('Falha ao gravar a resposta');

    // Os ids são uuid (não ordenáveis): o limite é por `criado_em`, comparado no próprio SQL
    // para não perder precisão (o Postgres guarda microssegundos; o Date do JS, milissegundos).
    await tx
      .update(mensagens)
      .set({ processada_em: sql`clock_timestamp()` })
      .where(
        and(
          eq(mensagens.conversa_id, conversaId),
          eq(mensagens.autor, 'paciente'),
          isNull(mensagens.processada_em),
          lte(mensagens.criado_em, sql`(select m.criado_em from mensagens m where m.id = ${ateMensagemId})`),
        ),
      );
    return { id: bot.id, modo: atual.modo };
  });

  if (!resultado) {
    ctx.log.warn({ conversaId }, 'Resposta do bot descartada: a recepção assumiu a conversa pelo painel');
    await ctx.fila.travaLiberar(conversaId).catch((erro) => ctx.log.error({ err: erro, conversaId }, 'Falha ao liberar a trava'));
    return { id: ID_DESCARTADA, descartada: true };
  }
  const { id } = resultado;

  await enviarAoPaciente(ctx, conversa, id, conteudo);

  // Libera a trava ANTES de contar as pendentes: uma mensagem que chegue entre as duas etapas
  // ou foi vista pela contagem, ou já encontra a trava livre e se enfileira sozinha.
  await ctx.fila.travaLiberar(conversaId).catch((erro) => ctx.log.error({ err: erro, conversaId }, 'Falha ao liberar a trava'));

  // Chegaram mensagens depois do limite durante o processamento? Re-enfileira.
  if (resultado.modo === 'bot') {
    const [{ restantes } = { restantes: 0 }] = await ctx.db
      .select({ restantes: count() })
      .from(mensagens)
      .where(
        and(eq(mensagens.conversa_id, conversaId), eq(mensagens.autor, 'paciente'), isNull(mensagens.processada_em)),
      );
    if (restantes > 0) {
      ctx.log.info({ conversaId, restantes }, 'Mensagens novas durante o processamento; re-enfileirando');
      await enfileirarSeguro(ctx, conversaId, conversa.clinicaId);
    }
  }

  await publicarEventos(ctx, { clinicaId: conversa.clinicaId, conversaId, mensagemId: id });

  return { id };
}

async function enviarAoPaciente(
  ctx: Contexto,
  conversa: { id: string; provider: NomeProvider; janelaExpiraEm: Date | null; telefone: string },
  mensagemId: string,
  conteudo: string,
): Promise<void> {
  // Cloud API: texto livre só dentro de 24h da última mensagem do paciente; fora disso, só template.
  if (conversa.provider === 'cloud' && (!conversa.janelaExpiraEm || conversa.janelaExpiraEm.getTime() < Date.now())) {
    ctx.log.warn(
      { conversaId: conversa.id, janelaExpiraEm: conversa.janelaExpiraEm },
      'Fora da janela de 24h: resposta registrada mas NÃO enviada (só template é permitido)',
    );
    return;
  }

  try {
    const resultado = await ctx.providers(conversa.provider).enviarTexto(conversa.telefone, conteudo);
    if (resultado.whatsappMessageId) {
      await ctx.db
        .update(mensagens)
        .set({ whatsapp_message_id: resultado.whatsappMessageId })
        .where(eq(mensagens.id, mensagemId));
    }
  } catch (erro) {
    // A resposta já está gravada e as pendentes marcadas; repetir o POST não ajudaria.
    ctx.log.error({ err: erro, conversaId: conversa.id, mensagemId }, 'Falha ao enviar a resposta pelo provider');
  }
}

