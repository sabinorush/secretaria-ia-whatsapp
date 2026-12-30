import bcrypt from 'bcryptjs';
import { Queue } from 'bullmq';
import { and, eq, inArray } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consultas, conversas, mensagens, pacientes, procedimentos, profissionais, usuarios } from '../src/db/schema.js';
import { criarFilaConfirmacao, ID_AGENDADOR_CONFIRMACAO } from '../src/fila/fila-confirmacao.js';
import { CloudApiProvider } from '../src/providers/whatsapp/CloudApiProvider.js';
import type { FabricaProviders } from '../src/providers/whatsapp/fabrica.js';
import { calcularIndicadores } from '../src/servicos/indicadores.js';
import { confirmacoesEnviadas } from '../src/db/schema.js';
import { enviarConfirmacoes, executarRodadaConfirmacao, interpretarBotao, situacaoConfirmacao } from '../src/servicos/confirmacao.js';
import { AUTH, assinar, criarAmbiente, criarFilaFalsa, criarProvidersFalsos, env } from './ajuda.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV, criarClinicaTeste, entrar } from './painel-ajuda.js';

// Relógio de teste: 2031-06-02 18:00 em São Paulo (21:00Z). Datas em 2031 não colidem com dados reais do banco de dev.
const BASE = Date.parse('2031-06-02T21:00:00Z');
let relogio = BASE;
const agora = () => new Date(relogio);

const { fila, chamadas } = criarFilaFalsa();
const falsos = criarProvidersFalsos();
const graph: { url: string; corpo: any }[] = [];
const fetchFalso = (async (url: unknown, init?: { body?: string }) => {
  graph.push({ url: String(url), corpo: JSON.parse(init?.body ?? '{}') });
  return new Response(JSON.stringify({ messages: [{ id: `wamid.TESTE${graph.length}` }] }), { status: 200 });
}) as unknown as typeof fetch;
const cloud = new CloudApiProvider({ token: 't', phoneNumberId: '123', versaoGraph: 'v23.0', fetchImpl: fetchFalso });
const fabrica: FabricaProviders = (nome) => (nome === 'cloud' ? cloud : falsos.fabrica('simulador'));

let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let outra: Awaited<ReturnType<typeof criarAmbiente>>; // segunda "instância" da API no mesmo banco
const falsosOutra = criarProvidersFalsos();
let clinicaB: Awaited<ReturnType<typeof criarClinicaTeste>>;
let profB = '';
let procB = '';
let adminB: { headers: { cookie: string } };
let recepB: { headers: { cookie: string } };
let adminSeed: { headers: { cookie: string } };
let clinicaSeedId = '';
let profSeed = '';
let procSeed = '';
let contadorTel = 0;

beforeAll(async () => {
  amb = await criarAmbiente({ fila, providers: fabrica, agora });
  outra = await criarAmbiente({ fila, providers: falsosOutra.fabrica, agora });
  clinicaB = await criarClinicaTeste(amb.db, 'Clínica de Teste Confirmação', 'admin');
  const [prof] = await amb.db.insert(profissionais).values({ clinica_id: clinicaB.clinicaId, nome: 'Dra. Confirma' }).returning();
  const [proc] = await amb.db.insert(procedimentos).values({ clinica_id: clinicaB.clinicaId, nome: 'Limpeza de teste', duracao_min: 30 }).returning();
  profB = prof!.id;
  procB = proc!.id;
  await amb.db.insert(usuarios).values({
    clinica_id: clinicaB.clinicaId,
    email: `recepcao-${clinicaB.email}`,
    senha_hash: await bcrypt.hash('senha-recepcao-1', 4),
    nome: 'Recepção',
    papel: 'recepcao',
  });
  adminB = await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.6.0.1');
  recepB = await entrar(amb.app, `recepcao-${clinicaB.email}`, 'senha-recepcao-1', '10.6.0.2');
  adminSeed = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.6.0.3');
  clinicaSeedId = (await amb.app.inject({ method: 'GET', url: '/painel/eu', headers: adminSeed.headers })).json().clinica.id;
  profSeed = (await amb.db.select().from(profissionais).where(and(eq(profissionais.clinica_id, clinicaSeedId), eq(profissionais.nome, 'Dra. Helena Duarte'))))[0]!.id;
  procSeed = (await amb.db.select().from(procedimentos).where(and(eq(procedimentos.clinica_id, clinicaSeedId), eq(procedimentos.nome, 'Limpeza (profilaxia)'))))[0]!.id;
});
afterAll(async () => {
  await amb.limpar();
  await clinicaB.apagar();
  await outra.encerrar();
  await amb.encerrar();
});

const tel = () => `55980010${String(++contadorTel).padStart(4, '0')}`;
const utc = (iso: string) => new Date(iso);

async function pacienteB(provider?: 'cloud' | 'simulador') {
  const [p] = await amb.db.insert(pacientes).values({ clinica_id: clinicaB.clinicaId, telefone: tel(), nome: 'Maria Teste' }).returning();
  if (provider) await amb.db.insert(conversas).values({ clinica_id: clinicaB.clinicaId, paciente_id: p!.id, provider });
  return p!;
}
async function consultaB(inicio: string, extra: Partial<typeof consultas.$inferInsert> = {}, provider: 'cloud' | 'simulador' = 'simulador') {
  const p = await pacienteB(provider);
  const ini = utc(inicio);
  const [c] = await amb.db
    .insert(consultas)
    .values({ clinica_id: clinicaB.clinicaId, paciente_id: p.id, profissional_id: profB, procedimento_id: procB, inicio: ini, fim: new Date(ini.getTime() + 1_800_000), ...extra })
    .returning();
  return { consulta: c!, paciente: p };
}
const consultaDe = async (id: string) => (await amb.db.select().from(consultas).where(eq(consultas.id, id)))[0]!;

// ============================================================ envio e elegibilidade
describe('enviarConfirmacoes: elegibilidade', () => {
  it('envia só as consultas agendadas, de amanhã (fuso da clínica), ainda sem confirmação', async () => {
    const D = '2031-06-10';
    // São Paulo = UTC-3: 00:00 local de 10/06 = 03:00Z; 23:30 local = 02:30Z do dia 11
    const eleg1 = await consultaB('2031-06-10T12:00:00Z'); // 09:00 local
    const eleg2 = await consultaB('2031-06-11T02:30:00Z'); // 23:30 local (virada de dia: ainda é dia 10)
    const eleg3 = await consultaB('2031-06-10T03:10:00Z'); // 00:10 local (começo do dia 10)
    const confirmada = await consultaB('2031-06-10T13:00:00Z', { status: 'confirmada' });
    const cancelada = await consultaB('2031-06-10T14:00:00Z', { status: 'cancelada' });
    const jaEnviada = await consultaB('2031-06-10T15:00:00Z', { confirmacao_enviada_em: utc('2031-06-09T21:00:00Z') });
    const diaSeguinte = await consultaB('2031-06-11T03:00:00Z'); // 00:00 local do dia 11
    const diaAnterior = await consultaB('2031-06-10T01:00:00Z'); // 22:00 local do dia 9

    falsos.templates.length = 0;
    const r = await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, D);
    expect(r).toEqual({ data: D, enviadas: 3, ignoradas: 3, falhas: 0 });

    const enviados = falsos.templates.filter((t) => t.nome === 'simulador');
    expect(enviados).toHaveLength(3);
    for (const e of [eleg1, eleg2, eleg3]) expect((await consultaDe(e.consulta.id)).confirmacao_enviada_em).not.toBeNull();
    for (const e of [confirmada, cancelada, diaSeguinte, diaAnterior]) expect((await consultaDe(e.consulta.id)).confirmacao_enviada_em).toBeNull();
    expect((await consultaDe(jaEnviada.consulta.id)).confirmacao_enviada_em?.toISOString()).toBe('2031-06-09T21:00:00.000Z');

    // conteúdo do template: nome, procedimento, data e hora, profissional e os dois botões
    const t = enviados.find((x) => x.para === eleg1.paciente.telefone)!;
    expect(t.template).toBe(env.WHATSAPP_TEMPLATE_CONFIRMACAO);
    expect(t.idioma).toBe('pt_BR');
    expect(t.parametros).toEqual(['Maria Teste', 'Limpeza de teste', 'terça-feira, 10/06 às 09:00', 'Dra. Confirma']);
    expect(t.botoes).toEqual([
      { id: `confirmar:${eleg1.consulta.id}`, titulo: 'Confirmar' },
      { id: `remarcar:${eleg1.consulta.id}`, titulo: 'Remarcar' },
    ]);

    // gravada como mensagem do bot, com os botões, na conversa do paciente
    const [conv] = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, eleg1.paciente.id));
    const msgs = await amb.db.select().from(mensagens).where(eq(mensagens.conversa_id, conv!.id));
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({ autor: 'bot', botoes: t.botoes });
    expect(msgs[0]!.conteudo).toContain('Maria Teste');
    expect(msgs[0]!.conteudo).toContain('terça-feira, 10/06 às 09:00');
    expect(msgs[0]!.conteudo).toContain('Dra. Confirma');

    // segunda execução: nada novo
    const r2 = await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, D);
    expect(r2).toEqual({ data: D, enviadas: 0, ignoradas: 6, falhas: 0 });
    expect(falsos.templates.filter((x) => x.nome === 'simulador')).toHaveLength(3);
  });

  it('consulta que já começou (hoje) não é elegível; paciente sem conversa ganha uma com o provider padrão', async () => {
    const passada = await consultaB('2031-06-02T20:00:00Z'); // 17:00 local, antes de "agora" (18:00)
    const futura = await consultaB('2031-06-02T23:00:00Z'); // 20:00 local
    await amb.db.delete(conversas).where(eq(conversas.paciente_id, futura.paciente.id));
    const r = await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-02');
    expect(r.enviadas).toBe(1);
    expect((await consultaDe(passada.consulta.id)).confirmacao_enviada_em).toBeNull();
    const [conv] = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, futura.paciente.id));
    expect(conv?.provider).toBe(env.WHATSAPP_PROVIDER);
    await amb.db.update(consultas).set({ status: 'cancelada' }).where(inArray(consultas.id, [passada.consulta.id, futura.consulta.id]));
  });

  it('usa a conversa mais recente do paciente (cloud): payload do template com corpo e botões quick reply', async () => {
    const { consulta, paciente } = await consultaB('2031-06-12T12:00:00Z', {}, 'cloud');
    graph.length = 0;
    const r = await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-12');
    expect(r.enviadas).toBe(1);
    expect(graph).toHaveLength(1);
    expect(graph[0]!.url).toBe('https://graph.facebook.com/v23.0/123/messages');
    expect(graph[0]!.corpo).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: paciente.telefone,
      type: 'template',
      template: {
        name: env.WHATSAPP_TEMPLATE_CONFIRMACAO,
        language: { code: 'pt_BR' },
        components: [
          { type: 'body', parameters: ['Maria Teste', 'Limpeza de teste', 'quinta-feira, 12/06 às 09:00', 'Dra. Confirma'].map((text) => ({ type: 'text', text })) },
          { type: 'button', sub_type: 'quick_reply', index: '0', parameters: [{ type: 'payload', payload: `confirmar:${consulta.id}` }] },
          { type: 'button', sub_type: 'quick_reply', index: '1', parameters: [{ type: 'payload', payload: `remarcar:${consulta.id}` }] },
        ],
      },
    });
    const [conv] = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, paciente.id));
    const [m] = await amb.db.select().from(mensagens).where(eq(mensagens.conversa_id, conv!.id));
    expect(m?.whatsapp_message_id).toMatch(/^wamid\.TESTE/);
  });

  it('feriado não impede o envio (a consulta existe e foi marcada pela clínica)', async () => {
    const { consulta } = await consultaB('2031-06-13T12:00:00Z');
    await amb.db.update(consultas).set({ agenda_pendente: false }).where(eq(consultas.id, consulta.id));
    expect((await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-13')).enviadas).toBe(1);
  });
});

describe('enviarConfirmacoes: sem duplicar e com falha', () => {
  it('duas execuções concorrentes (duas instâncias da API) nunca enviam a mesma consulta duas vezes', async () => {
    const lote = [];
    for (let i = 0; i < 6; i++) lote.push(await consultaB(`2031-06-14T${String(11 + i).padStart(2, '0')}:00:00Z`));
    falsos.templates.length = 0;
    falsosOutra.templates.length = 0;
    falsos.estado.atrasoTemplateMs = 40;
    falsosOutra.estado.atrasoTemplateMs = 40;
    try {
      const [a, b, c] = await Promise.all([
        enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-14'),
        enviarConfirmacoes(outra.app.contexto, clinicaB.clinicaId, '2031-06-14'),
        enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-14'),
      ]);
      expect(a.enviadas + b.enviadas + c.enviadas).toBe(6);
      expect(a.falhas + b.falhas + c.falhas).toBe(0);
    } finally {
      falsos.estado.atrasoTemplateMs = 0;
      falsosOutra.estado.atrasoTemplateMs = 0;
    }
    const todos = [...falsos.templates, ...falsosOutra.templates];
    expect(todos).toHaveLength(6);
    expect(new Set(todos.map((t) => t.botoes[0]!.id)).size).toBe(6);
    // exatamente uma mensagem por consulta no histórico
    for (const l of lote) {
      const [conv] = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, l.paciente.id));
      expect(await amb.db.select().from(mensagens).where(eq(mensagens.conversa_id, conv!.id))).toHaveLength(1);
    }
  });

  it('falha no envio desfaz a reserva (nova tentativa depois) e não grava mensagem', async () => {
    const a = await consultaB('2031-06-15T12:00:00Z');
    const b = await consultaB('2031-06-15T13:00:00Z');
    falsos.estado.falharTemplate = true;
    let r;
    try {
      r = await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-15');
    } finally {
      falsos.estado.falharTemplate = false;
    }
    expect(r).toEqual({ data: '2031-06-15', enviadas: 0, ignoradas: 0, falhas: 2 });
    for (const x of [a, b]) {
      expect((await consultaDe(x.consulta.id)).confirmacao_enviada_em).toBeNull();
      const [conv] = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, x.paciente.id));
      expect(await amb.db.select().from(mensagens).where(eq(mensagens.conversa_id, conv!.id))).toHaveLength(0);
    }
    // próxima rodada envia normalmente
    const r2 = await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-15');
    expect(r2).toMatchObject({ enviadas: 2, falhas: 0 });
  });
});

describe('agendador (rodada por hora local e job scheduler)', () => {
  it('só envia na CONFIRMACAO_HORA do fuso da clínica, para as consultas de amanhã', async () => {
    const { consulta } = await consultaB('2031-06-20T12:00:00Z');
    try {
      relogio = Date.parse('2031-06-19T20:59:00Z'); // 17:59 local
      expect(await executarRodadaConfirmacao(amb.app.contexto, 18)).toEqual([]);
      expect((await consultaDe(consulta.id)).confirmacao_enviada_em).toBeNull();

      relogio = Date.parse('2031-06-19T21:00:00Z'); // 18:00 local
      const r = await executarRodadaConfirmacao(amb.app.contexto, 18);
      const daB = r.find((x) => x.data === '2031-06-20' && x.enviadas === 1);
      expect(daB).toBeDefined();
      expect((await consultaDe(consulta.id)).confirmacao_enviada_em).not.toBeNull();

      // a mesma hora de novo (retry do job) não duplica
      const r2 = await executarRodadaConfirmacao(amb.app.contexto, 18);
      expect(r2.reduce((s, x) => s + x.enviadas, 0)).toBe(0);
    } finally {
      relogio = BASE;
    }
  });

  it('falha lança erro (o BullMQ refaz o job) e a nova tentativa vale até 3 h depois da hora', async () => {
    const { consulta } = await consultaB('2031-06-22T12:00:00Z');
    try {
      relogio = Date.parse('2031-06-21T21:00:00Z'); // 18:00 local
      falsos.estado.falharTemplate = true;
      await expect(executarRodadaConfirmacao(amb.app.contexto, 18, { lancarNaFalha: true })).rejects.toThrow(/nova tentativa/);
      falsos.estado.falharTemplate = false;
      expect((await consultaDe(consulta.id)).confirmacao_enviada_em).toBeNull();

      relogio = Date.parse('2031-06-21T22:35:00Z'); // 19:35 local: fora da hora, mas dentro da janela de retry
      expect(await executarRodadaConfirmacao(amb.app.contexto, 18, { tentativa: 0 })).toEqual([]); // disparo normal não envia
      expect((await consultaDe(consulta.id)).confirmacao_enviada_em).toBeNull();
      await executarRodadaConfirmacao(amb.app.contexto, 18, { tentativa: 1 });
      expect((await consultaDe(consulta.id)).confirmacao_enviada_em).not.toBeNull();

      relogio = Date.parse('2031-06-22T01:30:00Z'); // 22:30 local: passou da janela de retry
      const outra = await consultaB('2031-06-22T13:00:00Z');
      expect(await executarRodadaConfirmacao(amb.app.contexto, 18, { tentativa: 2 })).toEqual([]);
      expect((await consultaDe(outra.consulta.id)).confirmacao_enviada_em).toBeNull();
    } finally {
      falsos.estado.falharTemplate = false;
      relogio = BASE;
    }
  });

  it('registra o job agendado de hora em hora, de forma idempotente, e permite remover', async () => {
    const nome = `confirmacoes-teste-${process.pid}`;
    const f1 = criarFilaConfirmacao(env.REDIS_URL, nome);
    const f2 = criarFilaConfirmacao(env.REDIS_URL, nome); // "outra instância"
    const conexao = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
    const inspecao = new Queue(nome, { connection: conexao });
    try {
      await f1.agendar();
      await f2.agendar();
      const ag = await inspecao.getJobSchedulers();
      expect(ag).toHaveLength(1);
      expect(ag[0]).toMatchObject({ key: ID_AGENDADOR_CONFIRMACAO, pattern: '0 * * * *' });
      await f1.desagendar();
      expect(await inspecao.getJobSchedulers()).toHaveLength(0);
    } finally {
      await inspecao.obliterate({ force: true });
      await inspecao.close();
      conexao.disconnect();
      await f1.fechar();
      await f2.fechar();
    }
  });
});

// ============================================================ resposta por botão
async function consultaSeed(telefone: string, inicio: string, extra: Partial<typeof consultas.$inferInsert> = {}) {
  const [p] = await amb.db.insert(pacientes).values({ clinica_id: clinicaSeedId, telefone, nome: 'Paciente Botão' }).returning();
  const ini = utc(inicio);
  const [c] = await amb.db
    .insert(consultas)
    .values({ clinica_id: clinicaSeedId, paciente_id: p!.id, profissional_id: profSeed, procedimento_id: procSeed, inicio: ini, fim: new Date(ini.getTime() + 2_700_000), ...extra })
    .returning();
  return { consulta: c!, paciente: p! };
}
const botao = (telefone: string, botaoId: string) =>
  amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone, botaoId } });
const msgsPaciente = async (pacienteId: string) => {
  const cs = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, pacienteId));
  const ms = cs.length ? await amb.db.select().from(mensagens).where(eq(mensagens.conversa_id, cs[0]!.id)).orderBy(mensagens.criado_em) : [];
  return { conversa: cs[0], ms };
};
let dia = 0;
const proximoDia = () => `2031-08-${String(++dia + 1).padStart(2, '0')}T13:00:00Z`; // 10:00 local, um dia diferente a cada uso

describe('botões pelo simulador', () => {
  it('Confirmar: status confirmada, resposta fixa, não aciona o agente e é idempotente', async () => {
    const telefone = amb.novoTelefone();
    const { consulta, paciente } = await consultaSeed(telefone, proximoDia(), { confirmacao_enviada_em: utc('2031-06-01T21:00:00Z') });
    const antes = chamadas.length;
    falsos.enviados.length = 0;

    const res = await botao(telefone, `confirmar:${consulta.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().enfileirada).toBe(false);
    const c1 = await consultaDe(consulta.id);
    expect(c1.status).toBe('confirmada');
    expect(c1.confirmacao_respondida_em).not.toBeNull();
    expect(chamadas.length).toBe(antes);

    const { ms } = await msgsPaciente(paciente.id);
    expect(ms.map((m) => m.autor)).toEqual(['paciente', 'bot']);
    expect(ms[0]).toMatchObject({ conteudo: 'Confirmar' });
    expect(ms[0]!.processada_em).not.toBeNull();
    expect(ms[1]!.conteudo).toMatch(/^Consulta confirmada! Esperamos você em .+ às 10:00, para Limpeza \(profilaxia\)\. Até lá!$/);
    expect(falsos.enviados.at(-1)?.texto).toBe(ms[1]!.conteudo);

    // segundo clique: só mais uma resposta curta; nada mais muda
    await botao(telefone, `confirmar:${consulta.id}`);
    const c2 = await consultaDe(consulta.id);
    expect(c2.status).toBe('confirmada');
    expect(c2.confirmacao_respondida_em?.getTime()).toBe(c1.confirmacao_respondida_em?.getTime());
    expect((await msgsPaciente(paciente.id)).ms.map((m) => m.autor)).toEqual(['paciente', 'bot', 'paciente', 'bot']);
    expect(chamadas.length).toBe(antes);
  });

  it('Confirmar com a conversa em modo humano também confirma, sem acionar o bot', async () => {
    const telefone = amb.novoTelefone();
    const { consulta, paciente } = await consultaSeed(telefone, proximoDia());
    await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone, texto: 'oi' } });
    const { conversa } = await msgsPaciente(paciente.id);
    await amb.db.update(conversas).set({ modo: 'humano', handoff_origem: 'painel' }).where(eq(conversas.id, conversa!.id));
    const antes = chamadas.length;
    await botao(telefone, `confirmar:${consulta.id}`);
    expect((await consultaDe(consulta.id)).status).toBe('confirmada');
    expect(chamadas.length).toBe(antes);
    const { ms } = await msgsPaciente(paciente.id);
    expect(ms.at(-1)?.autor).toBe('bot');
    expect((await amb.db.select().from(conversas).where(eq(conversas.id, conversa!.id)))[0]!.modo).toBe('humano');
  });

  it('Remarcar: registra o pedido com texto explícito e segue o fluxo normal (enfileira o agente)', async () => {
    const telefone = amb.novoTelefone();
    const { consulta, paciente } = await consultaSeed(telefone, '2031-08-20T13:00:00Z', { confirmacao_enviada_em: utc('2031-06-01T21:00:00Z') });
    const antes = chamadas.length;
    const res = await botao(telefone, `remarcar:${consulta.id}`);
    expect(res.json().enfileirada).toBe(true);
    expect(chamadas.length).toBe(antes + 1);
    const c = await consultaDe(consulta.id);
    expect(c.confirmacao_respondida_em).not.toBeNull();
    expect(c.status).toBe('agendada');
    const { ms } = await msgsPaciente(paciente.id);
    expect(ms).toHaveLength(1);
    expect(ms[0]!.conteudo).toBe('Quero remarcar minha consulta de Limpeza (profilaxia) de quarta-feira, 20/08 às 10:00');
    expect(ms[0]!.processada_em).toBeNull(); // pendente para o agente

    // na agenda do painel: remarcação pedida
    const ag = await amb.app.inject({ method: 'GET', url: '/painel/agenda?inicio=2031-08-20&fim=2031-08-20', headers: adminSeed.headers });
    const item = ag.json().consultas.find((x: { id: string }) => x.id === consulta.id);
    expect(item.confirmacao).toMatchObject({ situacao: 'remarcacao_pedida' });
    expect(item.confirmacao.enviadaEm).not.toBeNull();
  });

  it('Remarcar em modo humano fica para a recepção (não enfileira)', async () => {
    const telefone = amb.novoTelefone();
    const { consulta, paciente } = await consultaSeed(telefone, proximoDia());
    await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone, texto: 'oi' } });
    const { conversa } = await msgsPaciente(paciente.id);
    await amb.db.update(conversas).set({ modo: 'humano', handoff_origem: 'painel' }).where(eq(conversas.id, conversa!.id));
    const antes = chamadas.length;
    const res = await botao(telefone, `remarcar:${consulta.id}`);
    expect(res.json().enfileirada).toBe(false);
    expect(chamadas.length).toBe(antes);
  });

  it.each([
    ['cancelada', 'Essa consulta já foi cancelada'],
    ['passada', 'Essa consulta já passou'],
  ])('botão de consulta %s: resposta fixa, nada é alterado e o agente não é acionado', async (caso, trecho) => {
    const telefone = amb.novoTelefone();
    const { consulta, paciente } =
      caso === 'cancelada'
        ? await consultaSeed(telefone, proximoDia(), { status: 'cancelada' })
        : await consultaSeed(telefone, '2031-05-20T13:00:00Z'); // antes de "agora"
    const antes = chamadas.length;
    for (const tipo of ['confirmar', 'remarcar']) {
      const res = await botao(telefone, `${tipo}:${consulta.id}`);
      expect(res.json().enfileirada).toBe(false);
    }
    const c = await consultaDe(consulta.id);
    expect(c.status).toBe(caso === 'cancelada' ? 'cancelada' : 'agendada');
    expect(c.confirmacao_respondida_em).toBeNull();
    expect(chamadas.length).toBe(antes);
    const { ms } = await msgsPaciente(paciente.id);
    expect(ms.filter((m) => m.autor === 'bot').every((m) => m.conteudo.includes(trecho))).toBe(true);
    expect(ms.filter((m) => m.autor === 'paciente').every((m) => m.processada_em !== null)).toBe(true);
  });

  it('botão de consulta de outro paciente (ou inexistente): nada é alterado', async () => {
    const dono = await consultaSeed(amb.novoTelefone(), proximoDia());
    const intruso = amb.novoTelefone();
    const res = await botao(intruso, `confirmar:${dono.consulta.id}`);
    expect(res.statusCode).toBe(200);
    expect(res.json().enfileirada).toBe(false);
    const c = await consultaDe(dono.consulta.id);
    expect(c.status).toBe('agendada');
    expect(c.confirmacao_respondida_em).toBeNull();
    const [p] = await amb.db.select().from(pacientes).where(eq(pacientes.telefone, intruso));
    const { ms } = await msgsPaciente(p!.id);
    expect(ms.at(-1)?.conteudo).toContain('Não encontrei essa consulta');
    await botao(intruso, 'confirmar:11111111-1111-4111-8111-111111111111');
    expect((await msgsPaciente(p!.id)).ms.at(-1)?.conteudo).toContain('Não encontrei essa consulta');
  });

  it('valida o corpo: exatamente um entre texto e botaoId, e botaoId no formato', async () => {
    const telefone = amb.novoTelefone();
    const post = (payload: object) => amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload });
    expect((await post({ telefone, texto: 'oi', botaoId: 'confirmar:11111111-1111-4111-8111-111111111111' })).statusCode).toBe(400);
    expect((await post({ telefone })).statusCode).toBe(400);
    expect((await post({ telefone, botaoId: 'qualquer-coisa' })).statusCode).toBe(400);
    expect((await post({ telefone, texto: 'oi' })).statusCode).toBe(200);
  });

  it('o histórico do simulador e o painel trazem os botões da mensagem', async () => {
    const { consulta, paciente } = await consultaB('2031-06-16T12:00:00Z', {}, 'simulador');
    await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-16');
    const [conv] = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, paciente.id));
    const det = await amb.app.inject({ method: 'GET', url: `/painel/conversas/${conv!.id}`, headers: adminB.headers });
    const bot = det.json().mensagens.find((m: { autor: string }) => m.autor === 'bot');
    expect(bot.botoes).toEqual([
      { id: `confirmar:${consulta.id}`, titulo: 'Confirmar' },
      { id: `remarcar:${consulta.id}`, titulo: 'Remarcar' },
    ]);
    const paciente0 = det.json().mensagens.find((m: { autor: string }) => m.autor === 'paciente');
    expect(paciente0).toBeUndefined();
  });
});

describe('botões pelo webhook da Cloud API (dois formatos)', () => {
  const payloadBotao = (telefone: string, msg: Record<string, unknown>) => ({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15551234567', phone_number_id: '123456' },
              contacts: [{ profile: { name: 'Perfil' }, wa_id: telefone }],
              messages: [{ from: telefone, id: `wamid.BTN${process.pid}.${Date.now()}.${Math.random()}`, timestamp: '1700000000', ...msg }],
            },
          },
        ],
      },
    ],
  });
  const postar = async (payload: unknown) => {
    const corpo = JSON.stringify(payload);
    const res = await amb.app.inject({
      method: 'POST',
      url: '/webhook',
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': assinar(corpo) },
      payload: corpo,
    });
    await amb.app.aguardarProcessamentos();
    return res;
  };

  it('type=button (resposta de template, button.payload): Confirmar', async () => {
    const telefone = amb.novoTelefone();
    const { consulta, paciente } = await consultaSeed(telefone, proximoDia());
    graph.length = 0;
    const antes = chamadas.length;
    expect((await postar(payloadBotao(telefone, { type: 'button', button: { payload: `confirmar:${consulta.id}`, text: 'Confirmar' } }))).statusCode).toBe(200);
    expect((await consultaDe(consulta.id)).status).toBe('confirmada');
    expect(chamadas.length).toBe(antes);
    const { ms, conversa } = await msgsPaciente(paciente.id);
    expect(conversa?.provider).toBe('cloud');
    expect(ms.map((m) => m.autor)).toEqual(['paciente', 'bot']);
    expect(ms[0]).toMatchObject({ conteudo: 'Confirmar' });
    // a resposta fixa sai pelo provider da conversa (Graph API)
    expect(graph.at(-1)!.corpo).toMatchObject({ to: telefone, type: 'text', text: { body: expect.stringContaining('Consulta confirmada!') } });
  });

  it('type=interactive (button_reply.id): Remarcar', async () => {
    const telefone = amb.novoTelefone();
    const { consulta, paciente } = await consultaSeed(telefone, '2031-08-25T13:00:00Z');
    const antes = chamadas.length;
    await postar(payloadBotao(telefone, { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: `remarcar:${consulta.id}`, title: 'Remarcar' } } }));
    expect((await consultaDe(consulta.id)).confirmacao_respondida_em).not.toBeNull();
    expect(chamadas.length).toBe(antes + 1);
    const { ms } = await msgsPaciente(paciente.id);
    expect(ms[0]!.conteudo).toContain('Quero remarcar minha consulta de Limpeza (profilaxia) de segunda-feira, 25/08 às 10:00');
  });

  it('payload de botão que não é da confirmação vira texto normal (título do botão)', async () => {
    const telefone = amb.novoTelefone();
    await postar(payloadBotao(telefone, { type: 'button', button: { payload: 'outra-coisa', text: 'Falar com a recepção' } }));
    const [p] = await amb.db.select().from(pacientes).where(eq(pacientes.telefone, telefone));
    const { ms } = await msgsPaciente(p!.id);
    expect(ms.map((m) => m.conteudo)).toEqual(['Falar com a recepção']);
    expect(ms[0]!.processada_em).toBeNull();
  });
});

// ============================================================ rotas internas e painel
describe('POST /internal/consultas/:id/confirmar', () => {
  const confirmar = (id: string, corpo: object, headers: Record<string, string> = AUTH) =>
    amb.app.inject({ method: 'POST', url: `/internal/consultas/${id}/confirmar`, headers, payload: corpo });

  it('exige token; confirma de forma idempotente; erros no padrão da agenda', async () => {
    const { consulta, paciente } = await consultaSeed(amb.novoTelefone(), proximoDia());
    const corpo = { clinicaId: clinicaSeedId, pacienteId: paciente.id };
    expect((await confirmar(consulta.id, corpo, {})).statusCode).toBe(401);

    const r1 = await confirmar(consulta.id, corpo);
    expect(r1.statusCode).toBe(200);
    expect(r1.json().consulta).toMatchObject({ id: consulta.id, status: 'confirmada', procedimento: { nome: 'Limpeza (profilaxia)' } });
    const resp1 = (await consultaDe(consulta.id)).confirmacao_respondida_em;
    const r2 = await confirmar(consulta.id, corpo);
    expect(r2.statusCode).toBe(200);
    expect(r2.json().consulta.status).toBe('confirmada');
    expect((await consultaDe(consulta.id)).confirmacao_respondida_em?.getTime()).toBe(resp1?.getTime());

    const outro = await consultaSeed(amb.novoTelefone(), proximoDia());
    const alheia = await confirmar(consulta.id, { clinicaId: clinicaSeedId, pacienteId: outro.paciente.id });
    expect(alheia.statusCode).toBe(404);
    expect(alheia.json().erro).toBe('consulta_nao_encontrada');

    const cancelada = await consultaSeed(amb.novoTelefone(), proximoDia(), { status: 'cancelada' });
    const rc = await confirmar(cancelada.consulta.id, { clinicaId: clinicaSeedId, pacienteId: cancelada.paciente.id });
    expect([rc.statusCode, rc.json().erro]).toEqual([409, 'consulta_cancelada']);

    const passada = await consultaSeed(amb.novoTelefone(), '2031-05-10T13:00:00Z');
    const rp = await confirmar(passada.consulta.id, { clinicaId: clinicaSeedId, pacienteId: passada.paciente.id });
    expect([rp.statusCode, rp.json().erro]).toEqual([409, 'consulta_passada']);
  });

  it('remarcar zera a confirmação enviada e respondida e volta o status para agendada', async () => {
    const { consulta, paciente } = await consultaSeed(amb.novoTelefone(), '2031-07-07T13:00:00Z', {
      status: 'confirmada',
      confirmacao_enviada_em: utc('2031-07-06T21:00:00Z'),
      confirmacao_respondida_em: utc('2031-07-06T22:00:00Z'),
    });
    const res = await amb.app.inject({
      method: 'POST',
      url: `/internal/consultas/${consulta.id}/remarcar`,
      headers: AUTH,
      payload: { clinicaId: clinicaSeedId, pacienteId: paciente.id, inicio: '2031-07-08T09:00:00-03:00' },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().consulta.status).toBe('agendada');
    const c = await consultaDe(consulta.id);
    expect(c).toMatchObject({ status: 'agendada', confirmacao_enviada_em: null, confirmacao_respondida_em: null, remarcacoes: 1 });
  });
});

describe('POST /painel/confirmacoes/enviar', () => {
  const disparar = (headers: { cookie: string }, payload?: object) =>
    amb.app.inject({ method: 'POST', url: '/painel/confirmacoes/enviar', headers, payload });

  it('só admin (403 sem_permissao) e exige sessão', async () => {
    expect((await amb.app.inject({ method: 'POST', url: '/painel/confirmacoes/enviar' })).statusCode).toBe(401);
    const r = await disparar(recepB.headers, {});
    expect(r.statusCode).toBe(403);
    expect(r.json()).toEqual({ erro: 'sem_permissao' });
  });

  it('padrão: amanhã no fuso da clínica; devolve enviadas, ignoradas e falhas; usa a mesma rotina do agendador', async () => {
    const a = await consultaB('2031-06-03T12:00:00Z');
    await consultaB('2031-06-03T13:00:00Z', { status: 'cancelada' });
    const r = await disparar(adminB.headers); // sem corpo
    expect(r.statusCode).toBe(200);
    expect(r.json()).toEqual({ data: '2031-06-03', enviadas: 1, ignoradas: 1, falhas: 0 });
    expect((await consultaDe(a.consulta.id)).confirmacao_enviada_em).not.toBeNull();
    // de novo: tudo ignorado
    expect((await disparar(adminB.headers, {})).json()).toEqual({ data: '2031-06-03', enviadas: 0, ignoradas: 2, falhas: 0 });
  });

  it('data explícita: hoje em diante; passado e formato inválido -> 422 data_invalida', async () => {
    await consultaB('2031-06-25T12:00:00Z');
    const ok = await disparar(adminB.headers, { data: '2031-06-25' });
    expect(ok.json()).toMatchObject({ data: '2031-06-25', enviadas: 1 });
    expect((await disparar(adminB.headers, { data: '2031-06-02' })).statusCode).toBe(200); // hoje
    for (const data of ['2031-06-01', '2020-01-01', 'amanha', '2031-02-31']) {
      const r = await disparar(adminB.headers, { data });
      expect(r.statusCode, data).toBe(422);
      expect(r.json().erro).toBe('data_invalida');
    }
  });

  it('não envia para consultas de outra clínica', async () => {
    const dono = await consultaSeed(amb.novoTelefone(), '2031-06-26T12:00:00Z');
    await disparar(adminB.headers, { data: '2031-06-26' });
    expect((await consultaDe(dono.consulta.id)).confirmacao_enviada_em).toBeNull();
  });
});

describe('situação da confirmação', () => {
  const ag = utc('2031-06-02T21:00:00Z');
  const c = (status: 'agendada' | 'confirmada' | 'cancelada' | 'faltou', inicioMs: number, enviada: boolean, respondida = false) => ({
    status,
    inicio: new Date(ag.getTime() + inicioMs),
    enviadaEm: enviada ? utc('2031-06-01T21:00:00Z') : null,
    respondidaEm: respondida ? utc('2031-06-01T22:00:00Z') : null,
  });
  const H = 3_600_000;

  it('cobre cada caso', () => {
    expect(situacaoConfirmacao(c('agendada', 20 * H, false), ag)).toBe('nao_enviada');
    expect(situacaoConfirmacao(c('agendada', 20 * H, true), ag)).toBe('aguardando');
    expect(situacaoConfirmacao(c('agendada', 2 * H + 60_000, true), ag)).toBe('aguardando');
    expect(situacaoConfirmacao(c('agendada', 2 * H, true), ag)).toBe('sem_resposta'); // exatamente 2h: "2h ou menos"
    expect(situacaoConfirmacao(c('agendada', H, true), ag)).toBe('sem_resposta');
    expect(situacaoConfirmacao(c('agendada', -H, true), ag)).toBe('sem_resposta'); // já passou
    expect(situacaoConfirmacao(c('confirmada', 20 * H, true, true), ag)).toBe('confirmada');
    expect(situacaoConfirmacao(c('agendada', 20 * H, true, true), ag)).toBe('remarcacao_pedida');
    expect(situacaoConfirmacao(c('cancelada', 20 * H, true), ag)).toBe('nao_enviada');
    expect(situacaoConfirmacao(c('faltou', -H, true), ag)).toBe('sem_resposta');
  });

  it('GET /painel/agenda traz confirmacao { situacao, enviadaEm, respondidaEm } em cada consulta', async () => {
    const a = await consultaB('2031-06-30T12:00:00Z');
    const b = await consultaB('2031-06-30T13:00:00Z', { confirmacao_enviada_em: utc('2031-06-29T21:00:00Z') });
    const d = await consultaB('2031-06-30T14:00:00Z', {
      status: 'confirmada',
      confirmacao_enviada_em: utc('2031-06-29T21:00:00Z'),
      confirmacao_respondida_em: utc('2031-06-29T22:00:00Z'),
    });
    const res = await amb.app.inject({ method: 'GET', url: '/painel/agenda?inicio=2031-06-30&fim=2031-06-30', headers: adminB.headers });
    const por = (id: string) => res.json().consultas.find((x: { id: string }) => x.id === id).confirmacao;
    expect(por(a.consulta.id)).toEqual({ situacao: 'nao_enviada', enviadaEm: null, respondidaEm: null });
    expect(por(b.consulta.id)).toEqual({ situacao: 'aguardando', enviadaEm: '2031-06-29T18:00:00-03:00', respondidaEm: null });
    expect(por(d.consulta.id)).toEqual({ situacao: 'confirmada', enviadaEm: '2031-06-29T18:00:00-03:00', respondidaEm: '2031-06-29T19:00:00-03:00' });
  });
});

describe('histórico da confirmação (indicadores)', () => {
  it('confirmou, tocou em Remarcar e remarcou: conta como pedido de remarcação, mesmo com as colunas da consulta zeradas', async () => {
    const a = await consultaSeed(amb.novoTelefone(), '2031-07-14T13:00:00Z'); // 10:00 local
    const b = await consultaSeed(amb.novoTelefone(), '2031-07-14T14:00:00Z'); // não responde
    try {
      relogio = Date.parse('2031-07-13T21:00:00Z'); // 18:00 local do dia anterior
      expect(await enviarConfirmacoes(amb.app.contexto, clinicaSeedId, '2031-07-14')).toMatchObject({ enviadas: 2, falhas: 0 });
      const hist = (id: string) => amb.db.select().from(confirmacoesEnviadas).where(eq(confirmacoesEnviadas.consulta_id, id));
      expect((await hist(a.consulta.id))[0]).toMatchObject({ resposta: null, respondida_em: null });
      expect((await hist(a.consulta.id))[0]!.inicio_consulta.toISOString()).toBe('2031-07-14T13:00:00.000Z');

      await botao(a.paciente.telefone, `confirmar:${a.consulta.id}`);
      expect((await hist(a.consulta.id))[0]).toMatchObject({ resposta: 'confirmada' });
      let ind = await calcularIndicadores(amb.app.contexto, clinicaSeedId, 7);
      expect(ind.confirmacoes).toEqual({ enviadas: 2, confirmadas: 1, pedidosRemarcacao: 0, semResposta: 0, aguardando: 1, taxaConfirmacao: 0.5 });

      await botao(a.paciente.telefone, `remarcar:${a.consulta.id}`); // a última resposta vale
      const res = await amb.app.inject({
        method: 'POST',
        url: `/internal/consultas/${a.consulta.id}/remarcar`,
        headers: AUTH,
        payload: { clinicaId: clinicaSeedId, pacienteId: a.paciente.id, inicio: '2031-07-15T09:00:00-03:00' },
      });
      expect(res.statusCode).toBe(200);
      // a remarcação zerou as colunas da consulta...
      expect(await consultaDe(a.consulta.id)).toMatchObject({ confirmacao_enviada_em: null, confirmacao_respondida_em: null, status: 'agendada' });
      // ...mas o histórico preserva o envio (com a data da época) e a última resposta
      const h = (await hist(a.consulta.id))[0]!;
      expect(h).toMatchObject({ resposta: 'remarcacao_pedida' });
      expect(h.inicio_consulta.toISOString()).toBe('2031-07-14T13:00:00.000Z');
      ind = await calcularIndicadores(amb.app.contexto, clinicaSeedId, 7);
      expect(ind.confirmacoes).toEqual({ enviadas: 2, confirmadas: 0, pedidosRemarcacao: 1, semResposta: 0, aguardando: 1, taxaConfirmacao: 0 });

      // a rota HTTP devolve o mesmo
      const sessao = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.6.0.9'); // a sessão usa o relógio injetado
      const http = await amb.app.inject({ method: 'GET', url: '/painel/indicadores?dias=7', headers: sessao.headers });
      expect(http.json().confirmacoes).toMatchObject({ enviadas: 2, confirmadas: 0, pedidosRemarcacao: 1 });

      // confirmar de novo (botão antigo ou texto pelo agente) volta a valer como confirmada: vale a última resposta
      const txt = await amb.app.inject({
        method: 'POST',
        url: `/internal/consultas/${a.consulta.id}/confirmar`,
        headers: AUTH,
        payload: { clinicaId: clinicaSeedId, pacienteId: a.paciente.id },
      });
      expect(txt.statusCode).toBe(200);
      expect((await hist(a.consulta.id))[0]).toMatchObject({ resposta: 'confirmada' });

      // sem resposta: 2h antes da consulta (usa a data registrada no envio)
      relogio = Date.parse('2031-07-14T12:30:00Z'); // 09:30 local: a consulta das 11:00 está a 1h30
      ind = await calcularIndicadores(amb.app.contexto, clinicaSeedId, 7);
      expect(ind.confirmacoes).toMatchObject({ enviadas: 2, confirmadas: 1, semResposta: 1, aguardando: 0 });
      void b;
    } finally {
      relogio = BASE;
    }
  });
});

describe('GET /internal/conversas/:id/pendentes traz os botões', () => {
  it('histórico e pendentes trazem botoes (ou null)', async () => {
    const { consulta, paciente } = await consultaB('2031-06-17T12:00:00Z', {}, 'simulador');
    await enviarConfirmacoes(amb.app.contexto, clinicaB.clinicaId, '2031-06-17');
    const [conv] = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, paciente.id));
    // uma mensagem do paciente (pendente) depois da confirmação
    await amb.db.insert(mensagens).values({ clinica_id: clinicaB.clinicaId, conversa_id: conv!.id, autor: 'paciente', conteudo: 'quero outro dia' });
    const res = await amb.app.inject({ method: 'GET', url: `/internal/conversas/${conv!.id}/pendentes?jobId=botoes`, headers: AUTH });
    expect(res.statusCode).toBe(200);
    const corpo = res.json();
    expect(corpo.historico).toHaveLength(1);
    expect(corpo.historico[0]).toMatchObject({
      autor: 'bot',
      botoes: [
        { id: `confirmar:${consulta.id}`, titulo: 'Confirmar' },
        { id: `remarcar:${consulta.id}`, titulo: 'Remarcar' },
      ],
    });
    expect(corpo.mensagens).toHaveLength(1);
    expect(corpo.mensagens[0]).toMatchObject({ conteudo: 'quero outro dia', botoes: null });
  });
});

describe('interpretarBotao e payload do template', () => {
  it('só aceita confirmar:/remarcar: com uuid', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(interpretarBotao(`confirmar:${id}`)).toEqual({ tipo: 'confirmar', consultaId: id });
    expect(interpretarBotao(`remarcar:${id}`)).toEqual({ tipo: 'remarcar', consultaId: id });
    for (const x of ['confirmar:abc', `cancelar:${id}`, id, '', undefined, null]) expect(interpretarBotao(x as string)).toBeNull();
  });

  it('CloudApiProvider.enviarTemplate sem botões mantém o payload antigo', async () => {
    graph.length = 0;
    await cloud.enviarTemplate('5511999990001', 'modelo', 'pt_BR', ['a']);
    expect(graph[0]!.corpo.template).toEqual({
      name: 'modelo',
      language: { code: 'pt_BR' },
      components: [{ type: 'body', parameters: [{ type: 'text', text: 'a' }] }],
    });
  });
});
