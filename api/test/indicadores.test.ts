import { randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  buscasConhecimento,
  confirmacoesEnviadas,
  consultas,
  conversas,
  documentosConhecimento,
  handoffs,
  mensagens,
  pacientes,
  procedimentos,
  profissionais,
} from '../src/db/schema.js';
import { indexarPendentes } from '../src/servicos/conhecimento.js';
import { AUTH, criarAmbiente, criarEmbedderFalso, criarFilaFalsa, criarProvidersFalsos } from './ajuda.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV, criarClinicaTeste, entrar } from './painel-ajuda.js';

// "Agora" = 2031-09-15 12:00 em São Paulo
const AGORA = Date.parse('2031-09-15T15:00:00Z');
const { fila } = criarFilaFalsa();
const { fabrica } = criarProvidersFalsos();
const embedder = criarEmbedderFalso();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let b: Awaited<ReturnType<typeof criarClinicaTeste>>;
let c: Awaited<ReturnType<typeof criarClinicaTeste>>; // clínica vazia (isolamento e período vazio)
let sessB: { headers: { cookie: string } };
let sessC: { headers: { cookie: string } };
let contador = 0;

const utc = (iso: string) => new Date(iso);
const indicadores = (dias: number | string, h = sessB.headers) =>
  amb.app.inject({ method: 'GET', url: `/painel/indicadores?dias=${dias}`, headers: h });

beforeAll(async () => {
  amb = await criarAmbiente({ fila, providers: fabrica, agora: () => new Date(AGORA), embedder });
  b = await criarClinicaTeste(amb.db, 'Clínica de Teste Indicadores B');
  c = await criarClinicaTeste(amb.db, 'Clínica de Teste Indicadores C');
  sessB = await entrar(amb.app, b.email, b.senha, '10.7.0.1');
  sessC = await entrar(amb.app, c.email, c.senha, '10.7.0.2');
});
afterAll(async () => {
  await amb.limpar();
  await b.apagar();
  await c.apagar();
  await amb.encerrar();
});

describe('GET /painel/indicadores', () => {
  let prof = '';
  let proc = '';

  async function nova(inicio: string, extra: Partial<typeof consultas.$inferInsert> = {}) {
    const [p] = await amb.db.insert(pacientes).values({ clinica_id: b.clinicaId, telefone: `55980020${String(++contador).padStart(4, '0')}` }).returning();
    const ini = utc(inicio);
    const [cons] = await amb.db.insert(consultas).values({
      clinica_id: b.clinicaId,
      paciente_id: p!.id,
      profissional_id: prof,
      procedimento_id: proc,
      inicio: ini,
      fim: new Date(ini.getTime() + 1_800_000),
      ...extra,
    }).returning({ id: consultas.id });
    return Object.assign(p!, { consultaId: cons!.id });
  }
  async function conversaComMensagem(criadoEm: string, autor: 'paciente' | 'bot' = 'paciente') {
    const [p] = await amb.db.insert(pacientes).values({ clinica_id: b.clinicaId, telefone: `55980020${String(++contador).padStart(4, '0')}` }).returning();
    const [conv] = await amb.db.insert(conversas).values({ clinica_id: b.clinicaId, paciente_id: p!.id }).returning();
    await amb.db.insert(mensagens).values({ clinica_id: b.clinicaId, conversa_id: conv!.id, autor, conteudo: 'x', criado_em: utc(criadoEm) });
    return conv!.id;
  }

  beforeAll(async () => {
    prof = (await amb.db.insert(profissionais).values({ clinica_id: b.clinicaId, nome: 'Dr. Indicadores' }).returning())[0]!.id;
    proc = (await amb.db.insert(procedimentos).values({ clinica_id: b.clinicaId, nome: 'Proc', duracao_min: 30 }).returning())[0]!.id;

    // ---- agendamentos (fuso SP = UTC-3). Período de 7 dias: 09-09 a 09-15
    await nova('2031-10-01T12:00:00Z', { criado_em: utc('2031-09-15T13:00:00Z') });
    await nova('2031-10-01T13:00:00Z', { criado_em: utc('2031-09-15T14:00:00Z') });
    await nova('2031-10-01T14:00:00Z', { criado_em: utc('2031-09-12T12:00:00Z') });
    await nova('2031-10-01T15:00:00Z', { criado_em: utc('2031-09-09T03:00:00Z') }); // 00:00 local de 09/09: dentro
    await nova('2031-10-01T16:00:00Z', { criado_em: utc('2031-09-09T02:59:00Z') }); // 23:59 local de 08/09: fora (7d), dentro (30d)
    await nova('2031-10-01T17:00:00Z', { criado_em: utc('2031-09-08T12:00:00Z') }); // fora (7d), dentro (30d)
    await nova('2031-10-01T18:00:00Z', { criado_em: utc('2031-08-01T12:00:00Z') }); // fora de 30d, dentro de 90d
    // cancelamentos (por cancelada_em)
    await nova('2031-10-02T12:00:00Z', { status: 'cancelada', cancelada_em: utc('2031-09-14T12:00:00Z'), criado_em: utc('2031-07-01T12:00:00Z') });
    await nova('2031-10-02T13:00:00Z', { status: 'cancelada', cancelada_em: utc('2031-09-01T12:00:00Z'), criado_em: utc('2031-07-01T12:00:00Z') });

    // ---- confirmações enviadas (histórico em confirmacoes_enviadas; as colunas da consulta ficam zeradas de propósito,
    // como após uma remarcação: os indicadores não podem depender delas)
    const hist = async (inicio: string, enviada: string, resposta: 'confirmada' | 'remarcacao_pedida' | null, respondida: string | null) => {
      const p = await nova(inicio, { criado_em: utc('2031-07-01T12:00:00Z') });
      await amb.db.insert(confirmacoesEnviadas).values({
        clinica_id: b.clinicaId,
        consulta_id: p.consultaId,
        inicio_consulta: utc(inicio),
        enviada_em: utc(enviada),
        resposta,
        respondida_em: respondida ? utc(respondida) : null,
      });
    };
    await hist('2031-09-20T12:00:00Z', '2031-09-14T21:00:00Z', 'confirmada', '2031-09-14T22:00:00Z');
    await hist('2031-09-21T12:00:00Z', '2031-09-14T21:00:00Z', null, null); // aguardando
    await hist('2031-09-15T16:00:00Z', '2031-09-14T21:00:00Z', null, null); // faltam 1h: sem resposta
    await hist('2031-09-22T12:00:00Z', '2031-09-14T21:00:00Z', 'remarcacao_pedida', '2031-09-14T23:00:00Z');
    await hist('2031-09-23T12:00:00Z', '2031-09-01T21:00:00Z', null, null); // fora do período

    // ---- conversas e handoffs
    const c1 = await conversaComMensagem('2031-09-14T12:00:00Z');
    const c2 = await conversaComMensagem('2031-09-13T12:00:00Z');
    const c3 = await conversaComMensagem('2031-09-10T12:00:00Z');
    await conversaComMensagem('2031-09-15T12:00:00Z'); // c4: ativa, sem handoff
    await conversaComMensagem('2031-09-01T12:00:00Z'); // fora do período de 7d
    await conversaComMensagem('2031-09-14T12:00:00Z', 'bot'); // só mensagem do bot: não é "ativa"
    const h = (conv: string, origem: 'bot' | 'painel', motivo: string | null, em: string) =>
      amb.db.insert(handoffs).values({ clinica_id: b.clinicaId, conversa_id: conv, origem, motivo, iniciado_em: utc(em) });
    await h(c1, 'bot', 'urgencia', '2031-09-14T12:10:00Z');
    await h(c1, 'bot', 'reclamacao', '2031-09-14T15:00:00Z'); // mesma conversa, outro motivo
    await h(c2, 'bot', 'urgencia', '2031-09-13T12:10:00Z');
    await h(c3, 'painel', null, '2031-09-10T12:10:00Z');
    await h(c3, 'bot', 'outro', '2031-09-01T12:10:00Z'); // fora do período

    // ---- perguntas (buscas do agente no FAQ)
    const docA = randomUUID();
    const docB = randomUUID();
    const docC = randomUUID();
    const busca = (
      pergunta: string,
      documento: string | null,
      titulo: string | null,
      sim: number | null,
      em = '2031-09-14T12:00:00Z',
      extra: Partial<typeof buscasConhecimento.$inferInsert> = {},
    ) =>
      amb.db.insert(buscasConhecimento).values({ clinica_id: b.clinicaId, pergunta, documento_id: documento, documento_titulo: titulo, similaridade: sim, criado_em: utc(em), ...extra });
    await busca('que horas abre?', docA, 'Horário de funcionamento', 0.92, '2031-09-10T12:00:00Z');
    await busca('abre sábado?', docA, 'Horário de funcionamento', 0.9, '2031-09-11T12:00:00Z');
    await busca('horário de atendimento', docA, 'Horário de funcionamento', 0.88, '2031-09-12T12:00:00Z');
    await busca('que horas abre?', docA, 'Horário de funcionamento', 0.92, '2031-09-13T12:00:00Z'); // repetida: 1 exemplo só
    await busca('abre domingo?', docA, 'Horário de funcionamento', 0.85, '2031-09-14T12:00:00Z'); // 4o exemplo distinto: fica de fora
    await busca('onde fica?', docB, 'Endereço e como chegar', 0.86);
    await busca('qual o endereço?', docB, 'Endereço e como chegar', 0.9, '2031-09-14T13:00:00Z');
    // o agente avisou que o FAQ não respondeu: a busca original foi desconsiderada e o aviso conta no tema "sem resposta"
    await busca('vocês fazem harmonização?', docC, 'Clareamento dental', 0.55, '2031-09-14T12:00:00Z', { desconsiderada: true });
    await busca('vocês fazem harmonização?', null, null, null, '2031-09-14T12:01:00Z', { sem_resposta: true });
    await busca('aceita fiado?', null, null, null); // busca sem nenhum resultado
    await busca('tem estacionamento?', docC, 'Clareamento dental', 0.79); // similaridade baixa, mas sem aviso: conta no documento (limiar desligado)
    await busca('fora do período', docA, 'Horário de funcionamento', 0.95, '2031-08-01T12:00:00Z');
  });

  it('7 dias: números exatos de agendamentos, confirmações, conversas e perguntas', async () => {
    const res = await indicadores(7);
    expect(res.statusCode).toBe(200);
    const r = res.json();
    expect(r.periodo).toEqual({ inicio: '2031-09-09', fim: '2031-09-15', dias: 7 });

    expect(r.agendamentos.criados).toBe(4);
    expect(r.agendamentos.cancelados).toBe(1);
    expect(r.agendamentos.porDia).toEqual([
      { data: '2031-09-09', criados: 1 },
      { data: '2031-09-10', criados: 0 },
      { data: '2031-09-11', criados: 0 },
      { data: '2031-09-12', criados: 1 },
      { data: '2031-09-13', criados: 0 },
      { data: '2031-09-14', criados: 0 },
      { data: '2031-09-15', criados: 2 },
    ]);

    expect(r.confirmacoes).toEqual({
      enviadas: 4,
      confirmadas: 1,
      pedidosRemarcacao: 1,
      semResposta: 1,
      aguardando: 1,
      taxaConfirmacao: 0.25,
    });

    expect(r.conversas).toEqual({
      ativas: 4,
      transferidas: 3,
      taxaTransferencia: 0.75,
      porMotivo: [
        { motivo: 'urgencia', total: 2 },
        { motivo: 'assumida_painel', total: 1 },
        { motivo: 'reclamacao', total: 1 },
      ],
    });

    expect(r.perguntas).toEqual([
      {
        documentoId: expect.any(String),
        titulo: 'Horário de funcionamento',
        total: 5,
        exemplos: ['abre domingo?', 'que horas abre?', 'horário de atendimento'], // mais recentes primeiro, sem repetir
      },
      { documentoId: expect.any(String), titulo: 'Endereço e como chegar', total: 2, exemplos: ['qual o endereço?', 'onde fica?'] },
      { documentoId: null, titulo: 'Sem resposta no FAQ', total: 2, exemplos: expect.arrayContaining(['aceita fiado?', 'vocês fazem harmonização?']) },
      { documentoId: expect.any(String), titulo: 'Clareamento dental', total: 1, exemplos: ['tem estacionamento?'] },
    ]);
  });

  it('30 e 90 dias ampliam o período; padrão 30; valores fora de 7/30/90 -> 400', async () => {
    const r30 = (await indicadores(30)).json();
    expect(r30.periodo).toEqual({ inicio: '2031-08-17', fim: '2031-09-15', dias: 30 });
    expect(r30.agendamentos.criados).toBe(6);
    expect(r30.agendamentos.porDia).toHaveLength(30);
    expect(r30.agendamentos.cancelados).toBe(2);
    expect(r30.confirmacoes.enviadas).toBe(5);
    expect(r30.conversas.ativas).toBe(5);

    const r90 = (await indicadores(90)).json();
    expect(r90.agendamentos.criados).toBe(14); // 7 do ciclo de agosto/setembro + 2 canceladas + 5 de confirmações, criadas em julho
    expect(r90.agendamentos.porDia).toHaveLength(90);

    const padrao = (await amb.app.inject({ method: 'GET', url: '/painel/indicadores', headers: sessB.headers })).json();
    expect(padrao.periodo.dias).toBe(30);
    expect((await indicadores(15)).statusCode).toBe(400);
    expect((await indicadores('abc')).statusCode).toBe(400);
  });

  it('exige sessão e isola as clínicas; período vazio devolve zeros e taxas null', async () => {
    expect((await amb.app.inject({ method: 'GET', url: '/painel/indicadores' })).statusCode).toBe(401);
    const vazio = (await indicadores(7, sessC.headers)).json();
    expect(vazio.agendamentos).toEqual({ criados: 0, cancelados: 0, porDia: expect.any(Array) });
    expect(vazio.agendamentos.porDia).toHaveLength(7);
    expect(vazio.agendamentos.porDia.every((d: { criados: number }) => d.criados === 0)).toBe(true);
    expect(vazio.confirmacoes).toEqual({ enviadas: 0, confirmadas: 0, pedidosRemarcacao: 0, semResposta: 0, aguardando: 0, taxaConfirmacao: null });
    expect(vazio.conversas).toEqual({ ativas: 0, transferidas: 0, taxaTransferencia: null, porMotivo: [] });
    expect(vazio.perguntas).toEqual([]);
  });

  it('perguntas: no máximo 8 temas', async () => {
    for (let i = 0; i < 10; i++) {
      await amb.db.insert(buscasConhecimento).values({
        clinica_id: c.clinicaId,
        pergunta: `pergunta ${i}`,
        documento_id: randomUUID(),
        documento_titulo: `Tema ${i}`,
        similaridade: 0.9,
        criado_em: utc('2031-09-14T12:00:00Z'),
      });
    }
    const r = (await indicadores(7, sessC.headers)).json();
    expect(r.perguntas).toHaveLength(8);
  });
});

describe('histórico de handoffs', () => {
  it('handoff do bot e assumir do painel abrem linhas; devolver encerra; colunas de conversas seguem o estado atual', async () => {
    const seedSess = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.7.0.3');
    const clinicaId = (await amb.app.inject({ method: 'GET', url: '/painel/eu', headers: seedSess.headers })).json().clinica.id as string;
    const envia = async (telefone: string) =>
      (await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone, texto: 'oi' } })).json() as { conversaId: string };
    const linhas = (conversaId: string) => amb.db.select().from(handoffs).where(eq(handoffs.conversa_id, conversaId)).orderBy(handoffs.iniciado_em);

    // pelo bot
    const a = await envia(amb.novoTelefone());
    await amb.app.inject({ method: 'POST', url: '/internal/handoff', headers: AUTH, payload: { conversaId: a.conversaId, clinicaId, motivo: 'duvida_clinica', resumo: 'Pergunta sobre dor' } });
    await amb.app.inject({ method: 'POST', url: '/internal/handoff', headers: AUTH, payload: { conversaId: a.conversaId, clinicaId, motivo: 'outro', resumo: 'repetido' } }); // idempotente
    let l = await linhas(a.conversaId);
    expect(l).toHaveLength(1);
    expect(l[0]).toMatchObject({ clinica_id: clinicaId, origem: 'bot', motivo: 'duvida_clinica', resumo: 'Pergunta sobre dor', encerrado_em: null });

    await amb.app.inject({ method: 'POST', url: `/painel/conversas/${a.conversaId}/devolver`, headers: seedSess.headers });
    l = await linhas(a.conversaId);
    expect(l[0]!.encerrado_em).not.toBeNull();
    const conv = (await amb.db.select().from(conversas).where(eq(conversas.id, a.conversaId)))[0]!;
    expect(conv).toMatchObject({ modo: 'bot', handoff_origem: null, handoff_motivo: null }); // colunas atuais continuam sendo limpas

    // pelo painel (assumir), duas vezes: segunda não cria linha; depois devolve e assume de novo -> 2a linha
    const bConv = await envia(amb.novoTelefone());
    await amb.app.inject({ method: 'POST', url: `/painel/conversas/${bConv.conversaId}/assumir`, headers: seedSess.headers });
    await amb.app.inject({ method: 'POST', url: `/painel/conversas/${bConv.conversaId}/assumir`, headers: seedSess.headers });
    expect(await linhas(bConv.conversaId)).toHaveLength(1);
    expect((await linhas(bConv.conversaId))[0]).toMatchObject({ origem: 'painel', motivo: null });
    await amb.app.inject({ method: 'POST', url: `/painel/conversas/${bConv.conversaId}/devolver`, headers: seedSess.headers });
    await amb.app.inject({ method: 'POST', url: `/painel/conversas/${bConv.conversaId}/devolver`, headers: seedSess.headers }); // idempotente
    await amb.app.inject({ method: 'POST', url: `/painel/conversas/${bConv.conversaId}/assumir`, headers: seedSess.headers });
    l = await linhas(bConv.conversaId);
    expect(l).toHaveLength(2);
    expect(l[0]!.encerrado_em).not.toBeNull();
    expect(l[1]!.encerrado_em).toBeNull();
  });
});

describe('registro das buscas no FAQ', () => {
  const buscar = (corpo: object) => amb.app.inject({ method: 'POST', url: '/internal/conhecimento/buscar', headers: AUTH, payload: corpo });
  const esperarBusca = async (clinicaId: string, pergunta: string) => {
    for (let i = 0; i < 100; i++) {
      const [x] = await amb.db.select().from(buscasConhecimento).where(and(eq(buscasConhecimento.clinica_id, clinicaId), eq(buscasConhecimento.pergunta, pergunta)));
      if (x) return x;
      await new Promise((r) => setTimeout(r, 20));
    }
    return undefined;
  };

  it('grava pergunta, documento mais relevante, título e similaridade (sem atrasar a resposta)', async () => {
    await amb.db.insert(documentosConhecimento).values([
      { clinica_id: b.clinicaId, titulo: 'Estacionamento', conteudo: 'Temos estacionamento conveniado ao lado da clínica' },
      { clinica_id: b.clinicaId, titulo: 'Convênios', conteudo: 'Aceitamos convênios Odonto Vida e DentalPlus' },
    ]);
    await indexarPendentes(amb.db, embedder, { clinicaId: b.clinicaId });
    const res = await buscar({ clinicaId: b.clinicaId, pergunta: 'tem estacionamento conveniado?' });
    expect(res.statusCode).toBe(200);
    const melhor = res.json().resultados[0];
    expect(melhor.titulo).toBe('Estacionamento');
    const registro = await esperarBusca(b.clinicaId, 'tem estacionamento conveniado?');
    expect(registro).toMatchObject({ documento_id: melhor.id, documento_titulo: 'Estacionamento' });
    expect(registro!.similaridade).toBeCloseTo(melhor.similaridade, 4);
  });

  it('busca sem resultado entra com documento nulo', async () => {
    const res = await buscar({ clinicaId: c.clinicaId, pergunta: 'qualquer coisa sem documentos' });
    expect(res.json().resultados).toEqual([]);
    const registro = await esperarBusca(c.clinicaId, 'qualquer coisa sem documentos');
    expect(registro).toMatchObject({ documento_id: null, documento_titulo: null, similaridade: null });
  });

  const semResposta = (corpo: object, headers: Record<string, string> = AUTH) =>
    amb.app.inject({ method: 'POST', url: '/internal/conhecimento/sem-resposta', headers, payload: corpo });

  it('sem-resposta: 201, exige token e valida a pergunta (1 a 500 caracteres)', async () => {
    expect((await semResposta({ clinicaId: c.clinicaId, pergunta: 'x' }, {})).statusCode).toBe(401);
    expect((await semResposta({ clinicaId: c.clinicaId, pergunta: '   ' })).statusCode).toBe(400);
    expect((await semResposta({ clinicaId: c.clinicaId, pergunta: 'x'.repeat(501) })).statusCode).toBe(400);
    expect((await semResposta({ clinicaId: 'abc', pergunta: 'x' })).statusCode).toBe(400);
    const ok = await semResposta({ clinicaId: c.clinicaId, pergunta: 'Vocês fazem botox?' });
    expect([ok.statusCode, ok.json()]).toEqual([201, { registrada: true }]);
    const linhas = await amb.db.select().from(buscasConhecimento).where(and(eq(buscasConhecimento.clinica_id, c.clinicaId), eq(buscasConhecimento.pergunta, 'Vocês fazem botox?')));
    expect(linhas).toHaveLength(1);
    expect(linhas[0]).toMatchObject({ sem_resposta: true, desconsiderada: false, documento_id: null, documento_titulo: null, similaridade: null });
  });

  it('sem-resposta desconsidera a busca original recente (mesma pergunta normalizada, mesma clínica) e só ela', async () => {
    const pergunta = 'Aceitam criptomoeda?';
    const ins = (clinicaId: string, p: string, extra: Partial<typeof buscasConhecimento.$inferInsert> = {}) =>
      amb.db.insert(buscasConhecimento).values({ clinica_id: clinicaId, pergunta: p, documento_id: randomUUID(), documento_titulo: 'Contato da recepção', similaridade: 0.87, ...extra }).returning();
    const antiga = (await ins(b.clinicaId, pergunta, { criado_em: new Date(Date.now() - 5 * 60_000) }))[0]!;
    const recente = (await ins(b.clinicaId, pergunta, { criado_em: new Date(Date.now() - 60_000) }))[0]!; // a mais recente é a desconsiderada
    const outraPergunta = (await ins(b.clinicaId, 'Outra pergunta qualquer'))[0]!;
    const outraClinica = (await ins(c.clinicaId, pergunta))[0]!;
    const velha = (await ins(b.clinicaId, pergunta, { criado_em: new Date(Date.now() - 30 * 60_000) }))[0]!; // fora da janela de 10 min
    const estado = async (id: string) => (await amb.db.select().from(buscasConhecimento).where(eq(buscasConhecimento.id, id)))[0]!.desconsiderada;

    // caixa, acento e pontuação diferentes: mesma pergunta normalizada
    expect((await semResposta({ clinicaId: b.clinicaId, pergunta: '  aceitam CRIPTOMOEDA ' })).statusCode).toBe(201);
    expect(await estado(recente.id)).toBe(true);
    for (const x of [antiga, outraPergunta, outraClinica, velha]) expect(await estado(x.id), x.id).toBe(false);

    // sem busca correspondente recente: só o registro novo
    const todas = () => amb.db.select().from(buscasConhecimento).where(eq(buscasConhecimento.clinica_id, b.clinicaId));
    const antes = await todas();
    await semResposta({ clinicaId: b.clinicaId, pergunta: 'pergunta que nunca foi buscada' });
    const depois = await todas();
    expect(depois.length).toBe(antes.length + 1);
    expect(depois.filter((x) => x.desconsiderada).length).toBe(antes.filter((x) => x.desconsiderada).length);
  });

  it('sem-resposta com buscas: vínculo explícito pelo texto exato, mesmo com a pergunta reescrita', async () => {
    const ins = async (clinicaId: string, p: string, minAtras = 1) =>
      (
        await amb.db
          .insert(buscasConhecimento)
          .values({ clinica_id: clinicaId, pergunta: p, documento_id: randomUUID(), documento_titulo: 'Contato da recepção', similaridade: 0.874, criado_em: new Date(Date.now() - minAtras * 60_000) })
          .returning()
      )[0]!;
    const textoA = 'A clínica aplica botox ou faz harmonização facial? Qual o contato da recepção?';
    const textoB = 'botox harmonização facial';
    const antigaA = await ins(b.clinicaId, textoA, 4); // mesmo texto, mais antiga: só a mais recente é marcada
    const a = await ins(b.clinicaId, textoA, 1);
    const bb = await ins(b.clinicaId, textoB, 2);
    const outraClinica = await ins(c.clinicaId, textoA);
    const velha = await ins(b.clinicaId, 'pergunta antiga demais', 30);
    const naoCitada = await ins(b.clinicaId, 'pergunta que não foi citada');
    const estado = async (id: string) => (await amb.db.select().from(buscasConhecimento).where(eq(buscasConhecimento.id, id)))[0]!.desconsiderada;

    const reescrita = 'A clínica realiza aplicação de botox ou harmonização facial?';
    const res = await semResposta({
      clinicaId: b.clinicaId,
      pergunta: reescrita, // reescrita pelo agente: não casa com nenhuma busca
      buscas: [textoA, textoB, 'pergunta antiga demais', 'texto que nunca foi buscado'],
    });
    expect(res.statusCode).toBe(201);
    expect(await estado(a.id)).toBe(true);
    expect(await estado(bb.id)).toBe(true);
    for (const x of [antigaA, outraClinica, velha, naoCitada]) expect(await estado(x.id), x.pergunta).toBe(false);
    const registro = await amb.db
      .select()
      .from(buscasConhecimento)
      .where(and(eq(buscasConhecimento.clinica_id, b.clinicaId), eq(buscasConhecimento.sem_resposta, true), eq(buscasConhecimento.pergunta, reescrita)));
    expect(registro).toHaveLength(1);
  });

  it('sem-resposta: valida buscas (até 5 itens de até 500) e, com buscas, o fallback da pergunta normalizada não é usado', async () => {
    const base = { clinicaId: c.clinicaId, pergunta: 'qualquer' };
    expect((await semResposta({ ...base, buscas: ['a', 'b', 'c', 'd', 'e', 'f'] })).statusCode).toBe(400);
    expect((await semResposta({ ...base, buscas: ['x'.repeat(501)] })).statusCode).toBe(400);
    expect((await semResposta({ ...base, buscas: [''] })).statusCode).toBe(400);
    expect((await semResposta({ ...base, buscas: [] })).statusCode).toBe(201);
    const pergunta = 'Texto igual para o fallback';
    const [original] = await amb.db
      .insert(buscasConhecimento)
      .values({ clinica_id: c.clinicaId, pergunta, documento_id: randomUUID(), documento_titulo: 'X', similaridade: 0.9 })
      .returning();
    await semResposta({ clinicaId: c.clinicaId, pergunta, buscas: ['outro texto'] });
    expect((await amb.db.select().from(buscasConhecimento).where(eq(buscasConhecimento.id, original!.id)))[0]!.desconsiderada).toBe(false);
  });

  it('falha ao registrar não derruba a busca', async () => {
    // clínica inexistente: o INSERT viola a FK, mas a busca responde normalmente
    const res = await buscar({ clinicaId: '33333333-3333-4333-8333-333333333333', pergunta: 'x' });
    expect(res.statusCode).toBe(200);
    expect(res.json().resultados).toEqual([]);
  });
});

describe('OpenAPI da etapa 5', () => {
  it('expõe as rotas novas', async () => {
    const paths = (await amb.app.inject({ method: 'GET', url: '/docs/json' })).json().paths;
    for (const p of ['/painel/indicadores', '/painel/confirmacoes/enviar', '/internal/consultas/{id}/confirmar']) expect(paths[p], p).toBeDefined();
  });
});

