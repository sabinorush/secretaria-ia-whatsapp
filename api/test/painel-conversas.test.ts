import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conversas, mensagens } from '../src/db/schema.js';
import { AUTH, criarAmbiente, criarFilaFalsa, criarProvidersFalsos } from './ajuda.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV, criarClinicaTeste, criarConversaDireta, entrar } from './painel-ajuda.js';

const { fila, chamadas, travas } = criarFilaFalsa();
const { fabrica, enviados } = criarProvidersFalsos();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let clinicaB: Awaited<ReturnType<typeof criarClinicaTeste>>;
let a: { headers: { cookie: string } }; // recepção da Clínica Demo Sorriso (onde o simulador grava)
let b: { headers: { cookie: string } };

beforeAll(async () => {
  amb = await criarAmbiente({ fila, providers: fabrica });
  clinicaB = await criarClinicaTeste(amb.db);
  a = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.2.0.1');
  b = await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.2.0.2');
});
afterAll(async () => {
  await amb.limpar();
  await clinicaB.apagar();
  await amb.encerrar();
});

async function paciente(telefone: string, texto: string, nome?: string) {
  const res = await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone, texto, nome } });
  expect(res.statusCode).toBe(200);
  return res.json() as { conversaId: string; mensagemId: string; enfileirada: boolean };
}
const painel = (method: 'GET' | 'POST', url: string, headers: { cookie: string } = a.headers, payload?: object) =>
  amb.app.inject({ method, url: `/painel${url}`, headers, payload });
const pendentes = (conversaId: string, jobId = 'job-painel') =>
  amb.app.inject({ method: 'GET', url: `/internal/conversas/${conversaId}/pendentes?jobId=${jobId}`, headers: AUTH });
const responderBot = (corpo: Record<string, unknown>) =>
  amb.app.inject({ method: 'POST', url: '/internal/mensagens', headers: AUTH, payload: corpo });
const handoff = (corpo: Record<string, unknown>, headers: Record<string, string> = AUTH) =>
  amb.app.inject({ method: 'POST', url: '/internal/handoff', headers, payload: corpo });
const doBanco = async (conversaId: string) =>
  (await amb.db.select().from(conversas).where(eq(conversas.id, conversaId)))[0]!;
const msgsDe = (conversaId: string) => amb.db.select().from(mensagens).where(eq(mensagens.conversa_id, conversaId));

describe('GET /painel/conversas', () => {
  it('lista com o formato do contrato, ordenada pela última mensagem, e filtra por modo e busca', async () => {
    const t1 = amb.novoTelefone();
    const t2 = amb.novoTelefone();
    const c1 = await paciente(t1, 'primeira conversa', 'Zuleica Painel');
    const c2 = await paciente(t2, 'segunda conversa', 'Abelardo Painel');
    // a recepção responde na conversa 1 por último: ela passa a ser a mais recente
    await painel('POST', `/conversas/${c1.conversaId}/assumir`);
    await painel('POST', `/conversas/${c1.conversaId}/mensagens`, a.headers, { conteudo: 'resposta da recepção' });

    const lista = (await painel('GET', '/conversas')).json().conversas as { id: string }[];
    const ids = lista.map((c) => c.id);
    expect(ids.indexOf(c1.conversaId)).toBeLessThan(ids.indexOf(c2.conversaId));
    expect(lista.length).toBeLessThanOrEqual(100);

    const item = lista.find((c) => c.id === c1.conversaId) as Record<string, unknown>;
    expect(Object.keys(item).sort()).toEqual(
      ['aguardandoHumano', 'handoff', 'id', 'janelaAberta', 'modo', 'paciente', 'provider', 'ultimaMensagem', 'ultimaMensagemEm'].sort(),
    );
    expect(item).toMatchObject({
      modo: 'humano',
      provider: 'simulador',
      paciente: { nome: 'Zuleica Painel', telefone: t1 },
      ultimaMensagem: { conteudo: 'resposta da recepção', autor: 'humano' },
      aguardandoHumano: false,
      janelaAberta: true,
      handoff: { origem: 'painel', motivo: null, resumo: null },
    });
    expect(new Date(item.ultimaMensagemEm as string).toISOString()).toBe(item.ultimaMensagemEm);

    const humanos = (await painel('GET', '/conversas?modo=humano')).json().conversas as { id: string; modo: string }[];
    expect(humanos.every((c) => c.modo === 'humano')).toBe(true);
    expect(humanos.some((c) => c.id === c1.conversaId)).toBe(true);
    expect(humanos.some((c) => c.id === c2.conversaId)).toBe(false);

    const porNome = (await painel('GET', '/conversas?busca=abelardo')).json().conversas as { id: string }[];
    expect(porNome.map((c) => c.id)).toEqual([c2.conversaId]);
    const porTelefone = (await painel('GET', `/conversas?busca=${t1.slice(2, 10)}`)).json().conversas as { id: string }[];
    expect(porTelefone.map((c) => c.id)).toEqual([c1.conversaId]);
    expect((await painel('GET', '/conversas?busca=%25')).json().conversas).toEqual([]); // curinga é literal
    expect((await painel('GET', '/conversas?modo=xis')).statusCode).toBe(400);
  });

  it('aguardandoHumano: modo humano e última mensagem do paciente', async () => {
    const c = await paciente(amb.novoTelefone(), 'oi');
    await painel('POST', `/conversas/${c.conversaId}/assumir`);
    const antes = (await painel('GET', `/conversas/${c.conversaId}`)).json().conversa;
    expect(antes.aguardandoHumano).toBe(true);
    await painel('POST', `/conversas/${c.conversaId}/mensagens`, a.headers, { conteudo: 'olá' });
    expect((await painel('GET', `/conversas/${c.conversaId}`)).json().conversa.aguardandoHumano).toBe(false);
    await paciente(await telefoneDe(c.conversaId), 'mais uma');
    expect((await painel('GET', `/conversas/${c.conversaId}`)).json().conversa.aguardandoHumano).toBe(true);
  });

  it('janelaAberta: simulador sempre; cloud só com janela_expira_em no futuro', async () => {
    const aberta = await criarConversaDireta(amb.db, clinicaB.clinicaId, amb.novoTelefone(), {
      provider: 'cloud',
      janelaExpiraEm: new Date(Date.now() + 3_600_000),
    });
    const fechada = await criarConversaDireta(amb.db, clinicaB.clinicaId, amb.novoTelefone(), {
      provider: 'cloud',
      janelaExpiraEm: new Date(Date.now() - 3_600_000),
    });
    const sem = await criarConversaDireta(amb.db, clinicaB.clinicaId, amb.novoTelefone(), { provider: 'cloud' });
    const lista = (await painel('GET', '/conversas', b.headers)).json().conversas as { id: string; janelaAberta: boolean }[];
    const janela = (id: string) => lista.find((c) => c.id === id)!.janelaAberta;
    expect([janela(aberta.conversaId), janela(fechada.conversaId), janela(sem.conversaId)]).toEqual([true, false, false]);
  });
});

async function telefoneDe(conversaId: string) {
  const d = (await painel('GET', `/conversas/${conversaId}`)).json();
  return d.conversa.paciente.telefone as string;
}

describe('GET /painel/conversas/:id', () => {
  it('traz as mensagens em ordem cronológica com toolCalls (ou null)', async () => {
    const c = await paciente(amb.novoTelefone(), 'pergunta');
    await pendentes(c.conversaId);
    await responderBot({
      conversaId: c.conversaId,
      conteudo: 'resposta do bot',
      ateMensagemId: c.mensagemId,
      toolCalls: [{ nome: 'consultar_conhecimento', entrada: { pergunta: 'x' } }],
    });
    const res = await painel('GET', `/conversas/${c.conversaId}`);
    expect(res.statusCode).toBe(200);
    const { mensagens: ms, conversa } = res.json();
    expect(ms.map((m: { autor: string }) => m.autor)).toEqual(['paciente', 'bot']);
    expect(ms[0]).toMatchObject({ conteudo: 'pergunta', toolCalls: null });
    expect(ms[1].toolCalls).toEqual([{ nome: 'consultar_conhecimento', entrada: { pergunta: 'x' } }]);
    expect(Object.keys(ms[1]).sort()).toEqual(['autor', 'botoes', 'conteudo', 'criadoEm', 'id', 'toolCalls']);
    expect(conversa.ultimaMensagem).toMatchObject({ autor: 'bot', conteudo: 'resposta do bot' });
  });

  it('devolve só as últimas 200 mensagens', async () => {
    const { conversaId } = await criarConversaDireta(amb.db, (await meuClinicaId()), amb.novoTelefone());
    const base = Date.now() - 3_600_000;
    await amb.db.insert(mensagens).values(
      Array.from({ length: 230 }, (_, i) => ({
        clinica_id: clinicaIdA,
        conversa_id: conversaId,
        autor: 'paciente' as const,
        conteudo: `m${i}`,
        criado_em: new Date(base + i * 1000),
        processada_em: new Date(base + i * 1000),
      })),
    );
    const ms = (await painel('GET', `/conversas/${conversaId}`)).json().mensagens as { conteudo: string }[];
    expect(ms).toHaveLength(200);
    expect(ms[0]!.conteudo).toBe('m30');
    expect(ms[199]!.conteudo).toBe('m229');
  });

  it('404 conversa_nao_encontrada para id inexistente e de outra clínica; 400 para id inválido', async () => {
    const deB = await criarConversaDireta(amb.db, clinicaB.clinicaId, amb.novoTelefone(), { textos: ['x'] });
    for (const [metodo, sufixo] of [['GET', ''], ['POST', '/assumir'], ['POST', '/devolver']] as const) {
      const res = await painel(metodo, `/conversas/${deB.conversaId}${sufixo}`);
      expect(res.statusCode, sufixo).toBe(404);
      expect(res.json()).toEqual({ erro: 'conversa_nao_encontrada' });
    }
    const msg = await painel('POST', `/conversas/${deB.conversaId}/mensagens`, a.headers, { conteudo: 'oi' });
    expect(msg.statusCode).toBe(404);
    expect((await painel('GET', '/conversas/11111111-1111-4111-8111-111111111111')).statusCode).toBe(404);
    expect((await painel('GET', '/conversas/abc')).statusCode).toBe(400);
    // a conversa de B segue intacta
    expect((await doBanco(deB.conversaId)).modo).toBe('bot');
    // e B não enxerga as de A
    const deA = await paciente(amb.novoTelefone(), 'da A');
    expect((await painel('GET', `/conversas/${deA.conversaId}`, b.headers)).statusCode).toBe(404);
    expect((await painel('GET', '/conversas', b.headers)).json().conversas.some((c: { id: string }) => c.id === deA.conversaId)).toBe(false);
  });
});

let clinicaIdA = '';
async function meuClinicaId() {
  clinicaIdA = (await painel('GET', '/eu')).json().clinica.id;
  return clinicaIdA;
}

describe('assumir e devolver', () => {
  it('assumir passa a humano (origem painel), é idempotente e não enfileira novas mensagens', async () => {
    const tel = amb.novoTelefone();
    const c = await paciente(tel, 'quero falar com alguém');
    const r1 = await painel('POST', `/conversas/${c.conversaId}/assumir`);
    expect(r1.statusCode).toBe(200);
    expect(r1.json().conversa).toMatchObject({ id: c.conversaId, modo: 'humano', handoff: { origem: 'painel' } });
    const em = r1.json().conversa.handoff.em;
    const r2 = await painel('POST', `/conversas/${c.conversaId}/assumir`);
    expect(r2.json().conversa.handoff.em).toBe(em); // nada mudou

    const antes = chamadas.length;
    const nova = await paciente(tel, 'alô?');
    expect(nova.enfileirada).toBe(false);
    expect(chamadas.length).toBe(antes);
    expect((await doBanco(c.conversaId)).modo).toBe('humano');
  });

  it('devolver com pendentes: volta ao bot e enfileira UMA vez (idempotente)', async () => {
    const tel = amb.novoTelefone();
    const c = await paciente(tel, 'primeira');
    await painel('POST', `/conversas/${c.conversaId}/assumir`);
    await paciente(tel, 'segunda (pendente)');

    const antes = chamadas.filter((x) => x.conversaId === c.conversaId).length;
    const r1 = await painel('POST', `/conversas/${c.conversaId}/devolver`);
    expect(r1.statusCode).toBe(200);
    expect(r1.json().conversa).toMatchObject({ modo: 'bot', handoff: null, aguardandoHumano: false });
    const depois = chamadas.filter((x) => x.conversaId === c.conversaId).length;
    expect(depois).toBe(antes + 1);

    const r2 = await painel('POST', `/conversas/${c.conversaId}/devolver`);
    expect(r2.json().conversa.modo).toBe('bot');
    expect(chamadas.filter((x) => x.conversaId === c.conversaId).length).toBe(depois);

    // o agente retoma com TODAS as pendentes
    const p = (await pendentes(c.conversaId, 'retomada')).json();
    expect(p.mensagens.map((m: { conteudo: string }) => m.conteudo)).toEqual(['primeira', 'segunda (pendente)']);
  });

  it('devolver sem pendentes (a recepção já respondeu) não enfileira', async () => {
    const c = await paciente(amb.novoTelefone(), 'dúvida');
    await painel('POST', `/conversas/${c.conversaId}/assumir`);
    await painel('POST', `/conversas/${c.conversaId}/mensagens`, a.headers, { conteudo: 'resolvido' });
    const antes = chamadas.filter((x) => x.conversaId === c.conversaId).length;
    const r = await painel('POST', `/conversas/${c.conversaId}/devolver`);
    expect(r.json().conversa.modo).toBe('bot');
    expect(chamadas.filter((x) => x.conversaId === c.conversaId).length).toBe(antes);
  });
});

describe('POST /painel/conversas/:id/mensagens', () => {
  it('grava como humano, envia ao paciente e marca as pendentes como processadas', async () => {
    const tel = amb.novoTelefone();
    const c = await paciente(tel, 'primeira');
    await paciente(tel, 'segunda');
    await painel('POST', `/conversas/${c.conversaId}/assumir`);
    const antes = enviados.length;

    const res = await painel('POST', `/conversas/${c.conversaId}/mensagens`, a.headers, { conteudo: '  Olá, aqui é a recepção!  ' });
    expect(res.statusCode).toBe(201);
    expect(res.json().mensagem).toMatchObject({ autor: 'humano', conteudo: 'Olá, aqui é a recepção!', toolCalls: null });
    expect(enviados.slice(antes)).toEqual([{ para: tel, texto: 'Olá, aqui é a recepção!' }]);

    const linhas = await msgsDe(c.conversaId);
    expect(linhas.filter((m) => m.autor === 'paciente').every((m) => m.processada_em !== null)).toBe(true);
    expect(linhas.filter((m) => m.autor === 'humano')).toHaveLength(1);
    // o bot não tem mais nada pendente para esta conversa
    expect((await pendentes(c.conversaId, 'depois')).json().mensagens).toEqual([]);
  });

  it('409 conversa_em_modo_bot quando a conversa não foi assumida (nada gravado nem enviado)', async () => {
    const c = await paciente(amb.novoTelefone(), 'oi');
    const antes = enviados.length;
    const res = await painel('POST', `/conversas/${c.conversaId}/mensagens`, a.headers, { conteudo: 'oi' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ erro: 'conversa_em_modo_bot' });
    expect(typeof res.json().mensagem).toBe('string');
    expect(enviados.length).toBe(antes);
    expect((await msgsDe(c.conversaId)).filter((m) => m.autor === 'humano')).toHaveLength(0);
  });

  it('409 fora_da_janela para cloud fora das 24h (não grava nem envia); dentro da janela envia', async () => {
    const fora = await criarConversaDireta(amb.db, clinicaB.clinicaId, amb.novoTelefone(), {
      provider: 'cloud',
      modo: 'humano',
      janelaExpiraEm: new Date(Date.now() - 60_000),
      textos: ['mensagem antiga'],
    });
    const antes = enviados.length;
    const res = await painel('POST', `/conversas/${fora.conversaId}/mensagens`, b.headers, { conteudo: 'tarde demais' });
    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ erro: 'fora_da_janela' });
    expect(enviados.length).toBe(antes);
    const linhas = await msgsDe(fora.conversaId);
    expect(linhas).toHaveLength(1);
    expect(linhas[0]!.processada_em).toBeNull();

    const dentro = await criarConversaDireta(amb.db, clinicaB.clinicaId, amb.novoTelefone(), {
      provider: 'cloud',
      modo: 'humano',
      janelaExpiraEm: new Date(Date.now() + 3_600_000),
    });
    const ok = await painel('POST', `/conversas/${dentro.conversaId}/mensagens`, b.headers, { conteudo: 'dentro da janela' });
    expect(ok.statusCode).toBe(201);
    expect(enviados.at(-1)?.texto).toBe('dentro da janela');
  });

  it('valida o conteúdo (1 a 4000 caracteres)', async () => {
    const c = await paciente(amb.novoTelefone(), 'oi');
    await painel('POST', `/conversas/${c.conversaId}/assumir`);
    expect((await painel('POST', `/conversas/${c.conversaId}/mensagens`, a.headers, { conteudo: '   ' })).statusCode).toBe(400);
    expect((await painel('POST', `/conversas/${c.conversaId}/mensagens`, a.headers, { conteudo: 'x'.repeat(4001) })).statusCode).toBe(400);
    expect((await painel('POST', `/conversas/${c.conversaId}/mensagens`, a.headers, { conteudo: 'x'.repeat(4000) })).statusCode).toBe(201);
  });

  it('falha do provider: 502 e nada gravado', async () => {
    const falho = await criarAmbiente({
      fila,
      providers: () => ({
        nome: 'simulador',
        enviarTexto: async () => {
          throw new Error('Meta fora do ar');
        },
        enviarTemplate: async () => ({}),
        receberWebhook: () => [],
      }),
    });
    try {
      const sessao = await entrar(falho.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.2.0.9');
      const tel = falho.novoTelefone();
      const r = await falho.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone: tel, texto: 'oi' } });
      const { conversaId } = r.json();
      await falho.app.inject({ method: 'POST', url: `/painel/conversas/${conversaId}/assumir`, headers: sessao.headers });
      const res = await falho.app.inject({
        method: 'POST',
        url: `/painel/conversas/${conversaId}/mensagens`,
        headers: sessao.headers,
        payload: { conteudo: 'não vai' },
      });
      expect(res.statusCode).toBe(502);
      expect(res.json().erro).toBe('falha_no_envio');
      expect((await falho.db.select().from(mensagens).where(eq(mensagens.conversa_id, conversaId))).filter((m) => m.autor === 'humano')).toHaveLength(0);
    } finally {
      await falho.encerrar();
    }
  });
});

describe('POST /internal/handoff', () => {
  const corpo = (conversaId: string, clinicaId: string, extra: Record<string, unknown> = {}) => ({
    conversaId,
    clinicaId,
    motivo: 'urgencia',
    resumo: 'Paciente com dor forte há dois dias.',
    ...extra,
  });

  it('exige o token interno (401)', async () => {
    const c = await paciente(amb.novoTelefone(), 'dor');
    const clinicaId = await meuClinicaId();
    expect((await handoff(corpo(c.conversaId, clinicaId), {})).statusCode).toBe(401);
    expect((await handoff(corpo(c.conversaId, clinicaId), { authorization: 'Bearer errado' })).statusCode).toBe(401);
    expect((await doBanco(c.conversaId)).modo).toBe('bot');
  });

  it('marca humano (origem bot) com motivo/resumo/momento; é idempotente; o painel enxerga', async () => {
    const c = await paciente(amb.novoTelefone(), 'estou com muita dor');
    const clinicaId = await meuClinicaId();
    const r1 = await handoff(corpo(c.conversaId, clinicaId));
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toEqual({ conversaId: c.conversaId, modo: 'humano' });

    const linha = await doBanco(c.conversaId);
    expect(linha).toMatchObject({ modo: 'humano', handoff_origem: 'bot', handoff_motivo: 'urgencia', handoff_resumo: 'Paciente com dor forte há dois dias.' });
    expect(linha.handoff_em).toBeInstanceOf(Date);

    // segunda chamada (retry da tool, outro motivo): 200 e nada é sobrescrito
    const r2 = await handoff(corpo(c.conversaId, clinicaId, { motivo: 'outro', resumo: 'outro texto' }));
    expect(r2.json()).toEqual({ conversaId: c.conversaId, modo: 'humano' });
    expect(await doBanco(c.conversaId)).toMatchObject({ handoff_motivo: 'urgencia', handoff_em: linha.handoff_em });

    const conversa = (await painel('GET', `/conversas/${c.conversaId}`)).json().conversa;
    expect(conversa.handoff).toMatchObject({ origem: 'bot', motivo: 'urgencia', resumo: 'Paciente com dor forte há dois dias.' });
    expect(conversa.aguardandoHumano).toBe(true);
    // "Assumir" depois do handoff do bot não troca a origem
    const assumida = (await painel('POST', `/conversas/${c.conversaId}/assumir`)).json().conversa;
    expect(assumida.handoff.origem).toBe('bot');
  });

  it('404 para conversa inexistente ou de outra clínica; valida o corpo (400)', async () => {
    const c = await paciente(amb.novoTelefone(), 'oi');
    expect((await handoff(corpo('11111111-1111-4111-8111-111111111111', await meuClinicaId()))).statusCode).toBe(404);
    const errada = await handoff(corpo(c.conversaId, clinicaB.clinicaId));
    expect(errada.statusCode).toBe(404);
    expect(errada.json()).toEqual({ erro: 'conversa_nao_encontrada' });
    expect((await doBanco(c.conversaId)).modo).toBe('bot');

    const clinicaId = await meuClinicaId();
    expect((await handoff(corpo(c.conversaId, clinicaId, { motivo: 'qualquer' }))).statusCode).toBe(400);
    expect((await handoff(corpo(c.conversaId, clinicaId, { resumo: '' }))).statusCode).toBe(400);
    expect((await handoff(corpo(c.conversaId, clinicaId, { resumo: 'x'.repeat(1001) }))).statusCode).toBe(400);
  });

  it('a última mensagem do bot após o handoff é gravada e enviada mesmo em modo humano', async () => {
    const tel = amb.novoTelefone();
    const c = await paciente(tel, 'quero falar com a recepção');
    const clinicaId = await meuClinicaId();
    await pendentes(c.conversaId, 'job-handoff');
    expect((await handoff(corpo(c.conversaId, clinicaId, { motivo: 'pedido_paciente' }))).statusCode).toBe(200);

    const antes = enviados.length;
    const res = await responderBot({
      conversaId: c.conversaId,
      conteudo: 'Vou chamar a recepção, eles continuam por aqui.',
      ateMensagemId: c.mensagemId,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().descartada).toBeUndefined();
    expect(enviados.slice(antes)).toEqual([{ para: tel, texto: 'Vou chamar a recepção, eles continuam por aqui.' }]);
    const linhas = await msgsDe(c.conversaId);
    expect(linhas.filter((m) => m.autor === 'bot')).toHaveLength(1);
    expect(linhas.find((m) => m.autor === 'paciente')!.processada_em).not.toBeNull();
    expect(travas.has(c.conversaId)).toBe(false); // trava liberada
    expect((await doBanco(c.conversaId)).modo).toBe('humano'); // continua com a recepção
  });
});

describe('corrida: recepção assume enquanto o job do bot está em andamento', () => {
  it('a resposta do bot que chega depois do "assumir" é descartada, a trava é liberada e nada vai ao paciente', async () => {
    const tel = amb.novoTelefone();
    const c = await paciente(tel, 'quero remarcar');
    // o worker pega o job (trava adquirida) e começa a "pensar"
    expect((await pendentes(c.conversaId, 'job-corrida')).json().mensagens).toHaveLength(1);
    expect(travas.has(c.conversaId)).toBe(true);

    // a recepcionista clica em "Assumir" nesse meio-tempo
    await painel('POST', `/conversas/${c.conversaId}/assumir`);

    const antes = enviados.length;
    const res = await responderBot({ conversaId: c.conversaId, conteudo: 'resposta atrasada do bot', ateMensagemId: c.mensagemId });
    expect(res.statusCode).toBe(200); // nunca erro: o worker não repete o job
    expect(res.json()).toMatchObject({ descartada: true });
    expect(typeof res.json().id).toBe('string');

    expect(enviados.length).toBe(antes);
    const linhas = await msgsDe(c.conversaId);
    expect(linhas.filter((m) => m.autor === 'bot')).toHaveLength(0);
    // a mensagem do paciente continua pendente (a recepção a vê; ao devolver o bot retoma)
    expect(linhas.find((m) => m.autor === 'paciente')!.processada_em).toBeNull();
    expect(travas.has(c.conversaId)).toBe(false);
    expect((await doBanco(c.conversaId)).modo).toBe('humano');

    // ao devolver, o bot retoma com a mensagem pendente
    const antesFila = chamadas.filter((x) => x.conversaId === c.conversaId).length;
    await painel('POST', `/conversas/${c.conversaId}/devolver`);
    expect(chamadas.filter((x) => x.conversaId === c.conversaId).length).toBe(antesFila + 1);
    expect((await pendentes(c.conversaId, 'job-retomada')).json().mensagens).toHaveLength(1);
  });

  it('sem "assumir" a resposta do bot segue normal (não descarta)', async () => {
    const c = await paciente(amb.novoTelefone(), 'oi');
    await pendentes(c.conversaId, 'job-normal');
    const res = await responderBot({ conversaId: c.conversaId, conteudo: 'olá', ateMensagemId: c.mensagemId });
    expect(res.json().descartada).toBeUndefined();
    expect((await msgsDe(c.conversaId)).filter((m) => m.autor === 'bot')).toHaveLength(1);
  });

  it('o assumir só vale para quem está em modo bot: filtro por clínica não permite assumir a conversa alheia', async () => {
    const deB = await criarConversaDireta(amb.db, clinicaB.clinicaId, amb.novoTelefone(), { textos: ['oi'] });
    const res = await painel('POST', `/conversas/${deB.conversaId}/assumir`, a.headers);
    expect(res.statusCode).toBe(404);
    expect(await doBanco(deB.conversaId)).toMatchObject({ modo: 'bot', handoff_origem: null });
    expect(
      (await amb.db.select().from(mensagens).where(and(eq(mensagens.conversa_id, deB.conversaId), eq(mensagens.autor, 'bot')))).length,
    ).toBe(0);
  });
});

describe('OpenAPI', () => {
  it('expõe as rotas do painel e o handoff', async () => {
    const paths = (await amb.app.inject({ method: 'GET', url: '/docs/json' })).json().paths;
    for (const p of [
      '/painel/login',
      '/painel/logout',
      '/painel/eu',
      '/painel/conversas',
      '/painel/conversas/{id}',
      '/painel/conversas/{id}/assumir',
      '/painel/conversas/{id}/devolver',
      '/painel/conversas/{id}/mensagens',
      '/painel/eventos',
      '/painel/agenda',
      '/painel/conhecimento',
      '/painel/conhecimento/{id}',
      '/internal/handoff',
    ]) {
      expect(paths[p], p).toBeDefined();
    }
  });
});
