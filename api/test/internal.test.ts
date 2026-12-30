import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conversas, mensagens } from '../src/db/schema.js';
import { AUTH, criarAmbiente, criarFilaFalsa, criarProvidersFalsos } from './ajuda.js';

const { fila, chamadas, travas } = criarFilaFalsa();
const { fabrica, enviados } = criarProvidersFalsos();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;

beforeAll(async () => {
  amb = await criarAmbiente({ fila, providers: fabrica });
});
afterAll(async () => {
  await amb.encerrar();
});

async function enviarSimulador(telefone: string, texto: string, nome?: string) {
  const res = await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone, texto, nome } });
  expect(res.statusCode).toBe(200);
  return res.json() as { conversaId: string; mensagemId: string; enfileirada: boolean };
}

const pendentes = (conversaId: string, jobId = 'job-teste') =>
  amb.app.inject({ method: 'GET', url: `/internal/conversas/${conversaId}/pendentes?jobId=${jobId}`, headers: AUTH });

const responder = (corpo: Record<string, unknown>) =>
  amb.app.inject({ method: 'POST', url: '/internal/mensagens', headers: AUTH, payload: corpo });

describe('autenticação de /internal/*', () => {
  const id = '11111111-1111-4111-8111-111111111111';

  it('recusa sem token, com token errado e com esquema diferente de Bearer (401)', async () => {
    const url = `/internal/conversas/${id}/pendentes`;
    expect((await amb.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect((await amb.app.inject({ method: 'GET', url, headers: { authorization: 'Bearer errado' } })).statusCode).toBe(401);
    expect((await amb.app.inject({ method: 'GET', url, headers: { authorization: 'Bearer ' } })).statusCode).toBe(401);
    expect(
      (await amb.app.inject({ method: 'GET', url, headers: { authorization: AUTH.authorization.replace('Bearer ', 'Basic ') } })).statusCode,
    ).toBe(401);
    const post = await amb.app.inject({ method: 'POST', url: '/internal/mensagens', payload: {} });
    expect(post.statusCode).toBe(401);
  });

  it('com token correto chega à rota (404 para conversa inexistente)', async () => {
    expect((await pendentes(id)).statusCode).toBe(404);
  });

  it('as rotas internas aparecem no OpenAPI', async () => {
    const res = await amb.app.inject({ method: 'GET', url: '/docs/json' });
    const paths = res.json().paths;
    expect(paths['/internal/conversas/{id}/pendentes']).toBeDefined();
    expect(paths['/internal/mensagens']).toBeDefined();
    expect(paths['/webhook']).toBeDefined();
    expect(paths['/simulador/mensagens']).toBeDefined();
  });
});

describe('fluxo pendentes -> responder', () => {
  it('lista pendentes em ordem, responde e marca como processadas', async () => {
    const tel = amb.novoTelefone();
    const a = await enviarSimulador(tel, 'primeira', 'Maria');
    const b = await enviarSimulador(tel, 'segunda');

    const res = await pendentes(a.conversaId);
    expect(res.statusCode).toBe(200);
    const corpo = res.json();
    expect(corpo.conversa).toEqual({ id: a.conversaId, modo: 'bot' });
    expect(corpo.paciente).toMatchObject({ nome: 'Maria', telefone: tel });
    expect(corpo.mensagens.map((m: { conteudo: string }) => m.conteudo)).toEqual(['primeira', 'segunda']);
    expect(corpo.mensagens[0]).toMatchObject({ id: a.mensagemId });
    expect(typeof corpo.mensagens[0].criado_em).toBe('string');

    const resp = await responder({
      conversaId: a.conversaId,
      conteudo: 'Olá, Maria!',
      ateMensagemId: b.mensagemId,
      toolCalls: [{ nome: 'eco', entrada: {} }],
    });
    expect(resp.statusCode).toBe(200);
    const { id } = resp.json();

    const [bot] = await amb.db.select().from(mensagens).where(eq(mensagens.id, id));
    expect(bot).toMatchObject({ autor: 'bot', conteudo: 'Olá, Maria!', tool_calls: [{ nome: 'eco', entrada: {} }] });

    expect((await pendentes(a.conversaId)).json().mensagens).toEqual([]);
    expect(enviados.at(-1)).toEqual({ para: tel, texto: 'Olá, Maria!' });

    const hist = await amb.app.inject({ method: 'GET', url: `/simulador/conversas/${tel}/mensagens` });
    expect(hist.json().mensagens.map((m: { autor: string; processada: boolean }) => [m.autor, m.processada])).toEqual([
      ['paciente', true],
      ['paciente', true],
      ['bot', false],
    ]);
  });

  it('mensagem que chega durante o processamento fica pendente e é re-enfileirada ao responder', async () => {
    const tel = amb.novoTelefone();
    const a = await enviarSimulador(tel, 'oi');
    // o worker leu só a mensagem A...
    expect((await pendentes(a.conversaId)).json().mensagens).toHaveLength(1);
    // ...e enquanto processa, o paciente escreve de novo
    const b = await enviarSimulador(tel, 'ainda estou aqui');

    const antes = chamadas.length;
    const resp = await responder({ conversaId: a.conversaId, conteudo: 'resposta à primeira', ateMensagemId: a.mensagemId });
    expect(resp.statusCode).toBe(200);

    const restantes = (await pendentes(a.conversaId)).json().mensagens;
    expect(restantes.map((m: { id: string }) => m.id)).toEqual([b.mensagemId]);
    expect(chamadas.length).toBe(antes + 1);
    expect(chamadas.at(-1)).toMatchObject({ conversaId: a.conversaId });

    // segundo ciclo: responder até B zera as pendentes e não re-enfileira
    const antes2 = chamadas.length;
    await responder({ conversaId: a.conversaId, conteudo: 'resposta à segunda', ateMensagemId: b.mensagemId });
    expect((await pendentes(a.conversaId)).json().mensagens).toEqual([]);
    expect(chamadas.length).toBe(antes2);
  });

  it('compara por criado_em, não por id (ids uuid não são ordenáveis)', async () => {
    const tel = amb.novoTelefone();
    // várias mensagens: ids aleatórios; a última por tempo raramente tem o maior uuid
    const enviadas = [];
    for (let i = 0; i < 6; i++) enviadas.push(await enviarSimulador(tel, `m${i}`));
    const meio = enviadas[2]!;
    await responder({ conversaId: meio.conversaId, conteudo: 'até a m2', ateMensagemId: meio.mensagemId });
    const restantes = (await pendentes(meio.conversaId)).json().mensagens.map((m: { conteudo: string }) => m.conteudo);
    expect(restantes).toEqual(['m3', 'm4', 'm5']);
  });

  it('valida entrada: ateMensagemId de outra conversa (422), conversa inexistente (404), corpo inválido (400)', async () => {
    const a = await enviarSimulador(amb.novoTelefone(), 'x');
    const b = await enviarSimulador(amb.novoTelefone(), 'y');
    expect((await responder({ conversaId: a.conversaId, conteudo: 'r', ateMensagemId: b.mensagemId })).statusCode).toBe(422);
    const inexistente = '22222222-2222-4222-8222-222222222222';
    expect((await responder({ conversaId: inexistente, conteudo: 'r', ateMensagemId: a.mensagemId })).statusCode).toBe(404);
    expect((await responder({ conversaId: a.conversaId, conteudo: '', ateMensagemId: a.mensagemId })).statusCode).toBe(400);
  });
});

describe('trava por conversa', () => {
  it('segundo dono recebe lista vazia; o mesmo dono (retry) recebe as pendentes', async () => {
    const a = await enviarSimulador(amb.novoTelefone(), 'oi');
    expect((await pendentes(a.conversaId, 'job-1')).json().mensagens).toHaveLength(1);
    expect((await pendentes(a.conversaId, 'job-2')).json().mensagens).toEqual([]);
    expect((await pendentes(a.conversaId, 'job-1')).json().mensagens).toHaveLength(1);
    // sem jobId o dono é aleatório: também fica bloqueado
    const semJob = await amb.app.inject({ method: 'GET', url: `/internal/conversas/${a.conversaId}/pendentes`, headers: AUTH });
    expect(semJob.statusCode).toBe(200);
    expect(semJob.json().mensagens).toEqual([]);
    await responder({ conversaId: a.conversaId, conteudo: 'r', ateMensagemId: a.mensagemId });
  });

  it('mensagem com a trava ativa é gravada mas não enfileira; o POST libera a trava e re-enfileira', async () => {
    const tel = amb.novoTelefone();
    const a = await enviarSimulador(tel, 'primeira');
    await pendentes(a.conversaId, 'job-1'); // worker pega a trava
    const antes = chamadas.length;
    const b = await enviarSimulador(tel, 'durante');
    expect(b.enfileirada).toBe(false);
    expect(chamadas.length).toBe(antes);

    await responder({ conversaId: a.conversaId, conteudo: 'r', ateMensagemId: a.mensagemId });
    expect(travas.has(a.conversaId)).toBe(false); // liberada
    expect(chamadas.length).toBe(antes + 1); // re-enfileirou a pendente
    // próximo job (outro dono) já consegue ler
    expect((await pendentes(a.conversaId, 'job-3')).json().mensagens.map((m: { id: string }) => m.id)).toEqual([b.mensagemId]);
    await responder({ conversaId: a.conversaId, conteudo: 'r2', ateMensagemId: b.mensagemId });
  });
});

describe('modo humano', () => {
  it('não enfileira mensagens de conversa em modo humano, mas as grava', async () => {
    const tel = amb.novoTelefone();
    const a = await enviarSimulador(tel, 'primeira');
    await amb.db.update(conversas).set({ modo: 'humano' }).where(eq(conversas.id, a.conversaId));

    const antes = chamadas.length;
    const b = await enviarSimulador(tel, 'com a recepção');
    expect(b.enfileirada).toBe(false);
    expect(chamadas.length).toBe(antes);
    expect((await pendentes(a.conversaId)).json().mensagens).toHaveLength(2);
  });

  it('modo bot enfileira', async () => {
    const antes = chamadas.length;
    const r = await enviarSimulador(amb.novoTelefone(), 'oi');
    expect(r.enfileirada).toBe(true);
    expect(chamadas.length).toBe(antes + 1);
  });
});

describe('janela de 24h (cloud)', () => {
  it('fora da janela, registra a resposta mas não envia texto livre', async () => {
    const tel = amb.novoTelefone();
    const a = await enviarSimulador(tel, 'oi'); // cria paciente; conversa cloud separada abaixo
    const [conv] = await amb.db.select().from(conversas).where(eq(conversas.id, a.conversaId));
    const [cloud] = await amb.db
      .insert(conversas)
      .values({ clinica_id: conv!.clinica_id, paciente_id: conv!.paciente_id, provider: 'cloud', janela_expira_em: new Date(Date.now() - 60_000) })
      .returning();
    const [msg] = await amb.db
      .insert(mensagens)
      .values({ clinica_id: conv!.clinica_id, conversa_id: cloud!.id, autor: 'paciente', conteudo: 'antiga' })
      .returning();

    const antes = enviados.length;
    const r = await responder({ conversaId: cloud!.id, conteudo: 'tarde demais', ateMensagemId: msg!.id });
    expect(r.statusCode).toBe(200);
    expect(enviados.length).toBe(antes); // não enviou
    const [salva] = await amb.db.select().from(mensagens).where(eq(mensagens.id, r.json().id));
    expect(salva?.conteudo).toBe('tarde demais'); // mas registrou

    // dentro da janela envia
    await amb.db.update(conversas).set({ janela_expira_em: new Date(Date.now() + 3_600_000) }).where(eq(conversas.id, cloud!.id));
    await responder({ conversaId: cloud!.id, conteudo: 'a tempo', ateMensagemId: msg!.id });
    expect(enviados.at(-1)).toEqual({ para: tel, texto: 'a tempo' });
  });
});
