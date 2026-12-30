import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BarramentoEventos } from '../src/servicos/eventos.js';
import { AUTH, criarAmbiente, criarFilaFalsa, criarProvidersFalsos } from './ajuda.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV, criarClinicaTeste, entrar } from './painel-ajuda.js';

const { fila } = criarFilaFalsa();
const { fabrica } = criarProvidersFalsos();
const eventos = new BarramentoEventos();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let clinicaB: Awaited<ReturnType<typeof criarClinicaTeste>>;
let clinicaAId: string;
let url: string;
let cookieA: string;
let cookieB: string;

beforeAll(async () => {
  amb = await criarAmbiente({ fila, providers: fabrica, eventos });
  clinicaB = await criarClinicaTeste(amb.db);
  await amb.app.listen({ port: 0, host: '127.0.0.1' });
  const endereco = amb.app.server.address() as { port: number };
  url = `http://127.0.0.1:${endereco.port}`;
  const a = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.3.0.1');
  cookieA = a.cookie;
  cookieB = (await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.3.0.2')).cookie;
  clinicaAId = (await amb.app.inject({ method: 'GET', url: '/painel/eu', headers: a.headers })).json().clinica.id;
});
afterAll(async () => {
  await amb.limpar();
  await clinicaB.apagar();
  await amb.encerrar();
});

/** Cliente SSE mínimo sobre fetch: acumula o texto recebido e permite esperar um trecho. */
async function abrirSSE(cookie: string) {
  const ac = new AbortController();
  const res = await fetch(`${url}/painel/eventos`, { headers: { cookie }, signal: ac.signal });
  let texto = '';
  let fim = false;
  const leitor = res.body?.getReader();
  const decodificador = new TextDecoder();
  const laco = (async () => {
    try {
      while (leitor) {
        const { done, value } = await leitor.read();
        if (done) break;
        texto += decodificador.decode(value, { stream: true });
      }
    } catch {
      /* abortado */
    }
    fim = true;
  })();
  const esperar = async (trecho: string, ms = 4000) => {
    const limite = Date.now() + ms;
    while (!texto.includes(trecho)) {
      if (Date.now() > limite) throw new Error(`Não recebeu "${trecho}". Recebido:\n${texto}`);
      await new Promise((r) => setTimeout(r, 20));
    }
  };
  return { res, esperar, texto: () => texto, terminou: () => fim, laco, fechar: () => ac.abort() };
}

const enviarPaciente = async (telefone: string, texto: string) => {
  const r = await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone, texto } });
  return r.json() as { conversaId: string; mensagemId: string };
};

/** Extrai os eventos `event: X` / `data: {...}` do texto recebido. */
function parse(texto: string): { evento: string; dados: any }[] {
  return texto
    .split('\n\n')
    .map((bloco) => bloco.split('\n'))
    .filter((linhas) => linhas.some((l) => l.startsWith('event: ')))
    .map((linhas) => ({
      evento: linhas.find((l) => l.startsWith('event: '))!.slice(7),
      dados: JSON.parse(linhas.find((l) => l.startsWith('data: '))!.slice(6)),
    }));
}

describe('GET /painel/eventos (SSE)', () => {
  it('exige sessão (401 em JSON)', async () => {
    const res = await fetch(`${url}/painel/eventos`);
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ erro: 'nao_autenticado' });
  });

  it('cabeçalhos de SSE sem buffer e eventos de mensagem e conversa da própria clínica', async () => {
    const sse = await abrirSSE(cookieA);
    try {
      expect(sse.res.status).toBe(200);
      expect(sse.res.headers.get('content-type')).toContain('text/event-stream');
      expect(sse.res.headers.get('x-accel-buffering')).toBe('no');
      expect(sse.res.headers.get('cache-control')).toContain('no-cache');
      await sse.esperar(': conectado');

      const tel = amb.novoTelefone();
      const c = await enviarPaciente(tel, 'olá pelo SSE');
      await sse.esperar('event: conversa');
      await sse.esperar('olá pelo SSE');
      const eventosRecebidos = parse(sse.texto());
      const msg = eventosRecebidos.find((e) => e.evento === 'mensagem' && e.dados.mensagem.conteudo === 'olá pelo SSE')!;
      expect(msg.dados).toMatchObject({ conversaId: c.conversaId, mensagem: { id: c.mensagemId, autor: 'paciente', toolCalls: null } });
      const conv = eventosRecebidos.find((e) => e.evento === 'conversa' && e.dados.conversa.id === c.conversaId)!;
      expect(conv.dados.conversa).toMatchObject({ modo: 'bot', paciente: { telefone: tel }, ultimaMensagem: { conteudo: 'olá pelo SSE' } });

      // assumir -> evento de conversa com handoff; resposta humana -> mensagem
      const { headers } = { headers: { cookie: cookieA } };
      await amb.app.inject({ method: 'POST', url: `/painel/conversas/${c.conversaId}/assumir`, headers });
      await sse.esperar('"modo":"humano"');
      await amb.app.inject({
        method: 'POST',
        url: `/painel/conversas/${c.conversaId}/mensagens`,
        headers,
        payload: { conteudo: 'resposta humana' },
      });
      await sse.esperar('"autor":"humano"');

      // em modo humano a mensagem do paciente continua gerando evento
      await enviarPaciente(tel, 'ainda em modo humano');
      await sse.esperar('ainda em modo humano');

      // resposta do bot e handoff do agente também geram eventos
      const c2 = await enviarPaciente(amb.novoTelefone(), 'dor de dente');
      await amb.app.inject({
        method: 'POST',
        url: '/internal/handoff',
        headers: AUTH,
        payload: { conversaId: c2.conversaId, clinicaId: clinicaAId, motivo: 'urgencia', resumo: 'Dor de dente' },
      });
      await sse.esperar('"origem":"bot"');
      await amb.app.inject({
        method: 'POST',
        url: '/internal/mensagens',
        headers: AUTH,
        payload: { conversaId: c2.conversaId, conteudo: 'A recepção vai continuar.', ateMensagemId: c2.mensagemId },
      });
      await sse.esperar('A recepção vai continuar.');
    } finally {
      sse.fechar();
    }
  });

  it('não entrega eventos de outra clínica', async () => {
    const sseB = await abrirSSE(cookieB);
    const sseA = await abrirSSE(cookieA);
    try {
      await sseB.esperar(': conectado');
      await sseA.esperar(': conectado');
      await enviarPaciente(amb.novoTelefone(), 'só para a clínica A');
      await sseA.esperar('só para a clínica A');
      await new Promise((r) => setTimeout(r, 300));
      expect(sseB.texto()).not.toContain('event:');
      expect(sseB.texto()).not.toContain('só para a clínica A');
    } finally {
      sseA.fechar();
      sseB.fechar();
    }
  });

  it('cancela a assinatura quando o cliente desconecta', async () => {
    const sse = await abrirSSE(cookieA);
    await sse.esperar(': conectado');
    expect(eventos.temAssinantes(clinicaAId)).toBe(true);
    sse.fechar();
    await sse.laco;
    const limite = Date.now() + 3000;
    while (eventos.temAssinantes(clinicaAId) && Date.now() < limite) await new Promise((r) => setTimeout(r, 20));
    expect(eventos.temAssinantes(clinicaAId)).toBe(false);
  });
});

describe('encerramento da API', () => {
  it('app.close() não fica pendurado com conexões SSE abertas', async () => {
    const outro = await criarAmbiente({ fila, providers: fabrica });
    await outro.app.listen({ port: 0, host: '127.0.0.1' });
    const porta = (outro.app.server.address() as { port: number }).port;
    const { cookie } = await entrar(outro.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.3.0.9');
    const res = await fetch(`http://127.0.0.1:${porta}/painel/eventos`, { headers: { cookie } });
    const leitor = res.body!.getReader();
    await leitor.read(); // primeira escrita: a conexão está ativa

    const inicio = Date.now();
    await Promise.race([
      outro.encerrar(),
      new Promise((_, rej) => setTimeout(() => rej(new Error('app.close() ficou pendurado')), 5000)),
    ]);
    expect(Date.now() - inicio).toBeLessThan(5000);
    // o cliente vê o fim do stream
    const fim = await Promise.race([
      (async () => {
        for (;;) {
          const { done } = await leitor.read();
          if (done) return true;
        }
      })(),
      new Promise((r) => setTimeout(() => r(false), 2000)),
    ]);
    expect(fim).toBe(true);
  });
});
