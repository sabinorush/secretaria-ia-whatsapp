import { createHmac } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { construirApp } from '../src/app.js';
import { carregarConfig, validarProducao } from '../src/config.js';
import { criarConexao } from '../src/db/conexao.js';
import { conversas, usuarios } from '../src/db/schema.js';
import { executarSeed, resolverAdmin } from '../src/db/seed.js';
import { criarEncerramento } from '../src/encerramento.js';
import { criarFila } from '../src/fila/fila.js';
import { criarFilaAgenda } from '../src/fila/fila-agenda.js';
import { criarFilaConfirmacao } from '../src/fila/fila-confirmacao.js';
import { LimitadorJanela } from '../src/servicos/sessao.js';
import { assinar, criarAmbiente, criarFilaFalsa, criarProvidersFalsos, env, payloadTexto } from './ajuda.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV, criarClinicaTeste, entrar } from './painel-ajuda.js';

// "Produção" simulada por configuração injetada (o NODE_ENV do processo de teste continua sendo "test")
const PROD = {
  NODE_ENV: 'production',
  INTERNAL_TOKEN: 't'.repeat(40),
  SESSAO_SEGREDO: 's'.repeat(40),
  SIMULADOR_EXIGE_LOGIN: true,
  SIMULADOR_LIMITE_MENSAGENS: 30,
  DOCS_ATIVO: false,
} as const;

const { fila } = criarFilaFalsa();
const { fabrica } = criarProvidersFalsos();
let relogio = Date.now();
const agora = () => new Date(relogio);

let clinicaB: Awaited<ReturnType<typeof criarClinicaTeste>>;
let base: Awaited<ReturnType<typeof criarAmbiente>>; // só para o banco e a limpeza

beforeAll(async () => {
  base = await criarAmbiente({ fila, providers: fabrica });
  clinicaB = await criarClinicaTeste(base.db, 'Clínica de Teste Produção');
});
afterAll(async () => {
  await base.limpar();
  await clinicaB.apagar();
  await base.encerrar();
});

async function ambiente(sobrescrever: Partial<typeof env>) {
  return criarAmbiente({ fila, providers: fabrica, agora, env: sobrescrever });
}

describe('configuração: padrões por ambiente', () => {
  const cfg = (extra: Record<string, string>) =>
    carregarConfig({ DATABASE_URL: 'postgres://x', REDIS_URL: 'redis://x', INTERNAL_TOKEN: 'a'.repeat(40), ...extra } as NodeJS.ProcessEnv);

  it('desenvolvimento: simulador aberto, sem limite, docs ligados, sem trustProxy', () => {
    const c = cfg({ NODE_ENV: 'development' });
    expect([c.SIMULADOR_EXIGE_LOGIN, c.SIMULADOR_LIMITE_MENSAGENS, c.DOCS_ATIVO, c.CONFIAR_PROXY]).toEqual([false, 0, true, false]);
    expect(c.LIMITE_CORPO_KB).toBe(256);
    expect(c.SIMULADOR_LIMITE_JANELA_MIN).toBe(10);
  });

  it('produção: simulador com login, 30 mensagens, docs desligados; tudo sobrescrevível', () => {
    const c = cfg({ NODE_ENV: 'production' });
    expect([c.SIMULADOR_EXIGE_LOGIN, c.SIMULADOR_LIMITE_MENSAGENS, c.DOCS_ATIVO, c.CONFIAR_PROXY]).toEqual([true, 30, false, false]);
    const o = cfg({ NODE_ENV: 'production', SIMULADOR_EXIGE_LOGIN: 'false', SIMULADOR_LIMITE_MENSAGENS: '5', DOCS_ATIVO: 'true', CONFIAR_PROXY: 'true', LIMITE_CORPO_KB: '64' });
    expect([o.SIMULADOR_EXIGE_LOGIN, o.SIMULADOR_LIMITE_MENSAGENS, o.DOCS_ATIVO, o.CONFIAR_PROXY, o.LIMITE_CORPO_KB]).toEqual([false, 5, true, true, 64]);
  });
});

describe('validação do boot em produção', () => {
  it('exige INTERNAL_TOKEN com 32+ caracteres (e não o placeholder)', async () => {
    expect(() => validarProducao({ ...env, ...PROD, INTERNAL_TOKEN: 'curto-demais' })).toThrow(/INTERNAL_TOKEN/);
    expect(() => validarProducao({ ...env, ...PROD, INTERNAL_TOKEN: 'troque-este-token-interno' })).toThrow(/INTERNAL_TOKEN/);
    expect(() => validarProducao({ ...env, ...PROD })).not.toThrow();
    expect(() => validarProducao({ ...env, INTERNAL_TOKEN: 'curto' })).not.toThrow(); // fora de produção nada é exigido
    await expect(construirApp({ env: { ...env, ...PROD, INTERNAL_TOKEN: 'curto' }, db: base.db, fila })).rejects.toThrow(/INTERNAL_TOKEN/);
  });

  it('com WHATSAPP_PROVIDER=cloud exige WHATSAPP_APP_SECRET', () => {
    expect(() => validarProducao({ ...env, ...PROD, WHATSAPP_PROVIDER: 'cloud', WHATSAPP_APP_SECRET: '' })).toThrow(/WHATSAPP_APP_SECRET/);
    expect(() => validarProducao({ ...env, ...PROD, WHATSAPP_PROVIDER: 'cloud', WHATSAPP_APP_SECRET: 'segredo' })).not.toThrow();
  });
});

describe('admin do seed', () => {
  const adm = (extra: object) => ({ NODE_ENV: 'production', ADMIN_EMAIL: 'Dono@Clinica.com', ADMIN_SENHA: 'uma-senha-longa-123', ADMIN_REDEFINIR_SENHA: false, ...extra });

  it('desenvolvimento: ignora ADMIN_* e usa a credencial de desenvolvimento', () => {
    expect(resolverAdmin({ NODE_ENV: 'development', ADMIN_EMAIL: 'x@y.z', ADMIN_SENHA: 'outra-senha-longa', ADMIN_REDEFINIR_SENHA: true })).toEqual({
      email: ADMIN_EMAIL,
      senha: ADMIN_SENHA_DEV,
      redefinirSenha: false,
    });
  });

  it('produção: recusa sem e-mail, sem senha, com senha curta (<12) ou igual à de desenvolvimento', () => {
    expect(() => resolverAdmin(adm({ ADMIN_EMAIL: '' }))).toThrow(/ADMIN_EMAIL/);
    expect(() => resolverAdmin(adm({ ADMIN_EMAIL: 'sem-arroba' }))).toThrow(/ADMIN_EMAIL/);
    expect(() => resolverAdmin(adm({ ADMIN_SENHA: '' }))).toThrow(/ADMIN_SENHA/);
    expect(() => resolverAdmin(adm({ ADMIN_SENHA: 'curta123' }))).toThrow(/12/);
    expect(() => resolverAdmin(adm({ ADMIN_SENHA: ADMIN_SENHA_DEV }))).toThrow(); // 8 caracteres: já cai na regra dos 12
    expect(resolverAdmin(adm({}))).toEqual({ email: 'dono@clinica.com', senha: 'uma-senha-longa-123', redefinirSenha: false });
    expect(resolverAdmin(adm({ ADMIN_REDEFINIR_SENHA: true })).redefinirSenha).toBe(true);
  });

  it('o seed cria o admin, NÃO sobrescreve a senha a cada execução e só redefine com redefinirSenha', async () => {
    const email = `dono-${Date.now()}@teste-producao.local`;
    const limpar = () => base.db.delete(usuarios).where(eq(usuarios.email, email));
    const senhaOk = async (senha: string) => {
      const [u] = await base.db.select().from(usuarios).where(eq(usuarios.email, email));
      return u ? bcrypt.compare(senha, u.senha_hash) : false;
    };
    try {
      await executarSeed(base.db, { admin: { email, senha: 'primeira-senha-123', redefinirSenha: false } });
      expect(await senhaOk('primeira-senha-123')).toBe(true);
      const [u] = await base.db.select().from(usuarios).where(eq(usuarios.email, email));
      expect(u?.papel).toBe('admin');

      // outro deploy com outra senha na variável: a existente é preservada
      await executarSeed(base.db, { admin: { email, senha: 'segunda-senha-456', redefinirSenha: false } });
      expect(await senhaOk('primeira-senha-123')).toBe(true);
      expect(await senhaOk('segunda-senha-456')).toBe(false);

      await executarSeed(base.db, { admin: { email, senha: 'segunda-senha-456', redefinirSenha: true } });
      expect(await senhaOk('segunda-senha-456')).toBe(true);
      expect(await senhaOk('primeira-senha-123')).toBe(false);
    } finally {
      await limpar();
    }
  });
});

describe('simulador atrás de login', () => {
  it('com SIMULADOR_EXIGE_LOGIN: 401 sem sessão, página antiga 404, clínica vem da sessão', async () => {
    const amb = await ambiente(PROD);
    try {
      const telefone = amb.novoTelefone();
      const post = (headers: Record<string, string> = {}) =>
        amb.app.inject({ method: 'POST', url: '/simulador/mensagens', headers, payload: { telefone, texto: 'oi' } });
      const sem = await post();
      expect([sem.statusCode, sem.json()]).toEqual([401, { erro: 'nao_autenticado' }]);
      expect((await amb.app.inject({ method: 'GET', url: `/simulador/conversas/${telefone}/mensagens` })).statusCode).toBe(401);
      expect((await post({ cookie: 'sessao=adulterado.abc' })).statusCode).toBe(401);
      expect((await amb.app.inject({ method: 'GET', url: '/simulador' })).statusCode).toBe(404);

      // com a sessão de OUTRA clínica, a mensagem cai nessa clínica (não na padrão) e o histórico é dela
      const sessao = await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.9.0.1');
      const ok = await post(sessao.headers);
      expect(ok.statusCode).toBe(200);
      const [conv] = await amb.db.select().from(conversas).where(eq(conversas.id, ok.json().conversaId));
      expect(conv?.clinica_id).toBe(clinicaB.clinicaId);
      const hist = await amb.app.inject({ method: 'GET', url: `/simulador/conversas/${telefone}/mensagens`, headers: sessao.headers });
      expect(hist.statusCode).toBe(200);
      expect(hist.json().mensagens).toHaveLength(1);
      // a sessão da clínica padrão não enxerga essa conversa
      const admin = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.9.0.2');
      const outra = await amb.app.inject({ method: 'GET', url: `/simulador/conversas/${telefone}/mensagens`, headers: admin.headers });
      expect(outra.json().mensagens).toHaveLength(0);
    } finally {
      await amb.encerrar();
    }
  });

  it('desenvolvimento (padrão): continua aberto, inclusive a página HTML', async () => {
    const amb = await ambiente({});
    try {
      expect((await amb.app.inject({ method: 'GET', url: '/simulador' })).statusCode).toBe(200);
      const r = await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone: amb.novoTelefone(), texto: 'oi' } });
      expect(r.statusCode).toBe(200);
    } finally {
      await amb.encerrar();
    }
  });
});

describe('limite de uso do simulador', () => {
  it('429 muitas_mensagens por sessão na janela; outra sessão e a janela seguinte não são afetadas', async () => {
    const amb = await ambiente({ ...PROD, SIMULADOR_LIMITE_MENSAGENS: 3, SIMULADOR_LIMITE_JANELA_MIN: 10 });
    try {
      const a = await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.9.1.1');
      const b = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.9.1.1'); // mesmo IP, outra sessão
      const telefone = amb.novoTelefone();
      const enviar = (h: { cookie: string }) =>
        amb.app.inject({ method: 'POST', url: '/simulador/mensagens', headers: h, payload: { telefone, texto: 'oi' }, remoteAddress: '10.9.1.1' });
      for (let i = 0; i < 3; i++) expect((await enviar(a.headers)).statusCode).toBe(200);
      const limite = await enviar(a.headers);
      expect([limite.statusCode, limite.json()]).toEqual([429, { erro: 'muitas_mensagens' }]);
      expect((await enviar(b.headers)).statusCode).toBe(200);
      // o histórico (polling) não conta no limite
      expect((await amb.app.inject({ method: 'GET', url: `/simulador/conversas/${telefone}/mensagens`, headers: a.headers })).statusCode).toBe(200);
      relogio += 11 * 60_000;
      expect((await enviar(a.headers)).statusCode).toBe(200); // janela nova (a sessão de 12 h segue valendo)
    } finally {
      relogio = Date.now();
      await amb.encerrar();
    }
  });

  it('sem login o limite é por IP', async () => {
    const amb = await ambiente({ SIMULADOR_LIMITE_MENSAGENS: 2 });
    try {
      const enviar = (ip: string) =>
        amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone: amb.novoTelefone(), texto: 'oi' }, remoteAddress: ip });
      expect((await enviar('10.9.2.1')).statusCode).toBe(200);
      expect((await enviar('10.9.2.1')).statusCode).toBe(200);
      expect((await enviar('10.9.2.1')).statusCode).toBe(429);
      expect((await enviar('10.9.2.2')).statusCode).toBe(200);
    } finally {
      await amb.encerrar();
    }
  });

  it('LimitadorJanela: janela fixa, recusa não conta, 0 = sem limite', () => {
    const l = new LimitadorJanela(2, 1000);
    expect([l.consumir('k', 0), l.consumir('k', 10), l.consumir('k', 20), l.consumir('k', 999)]).toEqual([true, true, false, false]);
    expect(l.consumir('k', 1001)).toBe(true);
    expect(l.consumir('outra', 20)).toBe(true);
    const livre = new LimitadorJanela(0, 1000);
    expect(Array.from({ length: 50 }, () => livre.consumir('k', 0)).every(Boolean)).toBe(true);
  });
});

describe('/docs', () => {
  it('DOCS_ATIVO=false (padrão em produção): /docs e /docs/json respondem 404', async () => {
    const amb = await ambiente(PROD);
    try {
      expect((await amb.app.inject({ method: 'GET', url: '/docs' })).statusCode).toBe(404);
      expect((await amb.app.inject({ method: 'GET', url: '/docs/json' })).statusCode).toBe(404);
      expect((await amb.app.inject({ method: 'GET', url: '/health' })).statusCode).toBe(200); // o resto segue funcionando
    } finally {
      await amb.encerrar();
    }
  });

  it('DOCS_ATIVO=true: Swagger disponível', async () => {
    const amb = await ambiente({ ...PROD, DOCS_ATIVO: true });
    try {
      expect((await amb.app.inject({ method: 'GET', url: '/docs/json' })).statusCode).toBe(200);
    } finally {
      await amb.encerrar();
    }
  });
});

describe('CONFIAR_PROXY (IP real atrás do proxy)', () => {
  const falhar = (amb: Awaited<ReturnType<typeof criarAmbiente>>, email: string, xff: string) =>
    amb.app.inject({
      method: 'POST',
      url: '/painel/login',
      headers: { 'x-forwarded-for': xff },
      payload: { email, senha: 'errada' },
      remoteAddress: '10.0.0.1', // o IP do proxy: sempre o mesmo
    });

  it('ligado: o limite de login volta a ser por IP real + e-mail', async () => {
    const amb = await ambiente({ ...PROD, CONFIAR_PROXY: true });
    try {
      for (let i = 0; i < 5; i++) expect((await falhar(amb, clinicaB.email, '203.0.113.7')).statusCode).toBe(401);
      expect((await falhar(amb, clinicaB.email, '203.0.113.7')).statusCode).toBe(429);
      expect((await falhar(amb, clinicaB.email, '203.0.113.8')).statusCode).toBe(401); // outro cliente atrás do mesmo proxy
    } finally {
      await amb.encerrar();
    }
  });

  it('desligado (padrão): X-Forwarded-For é ignorado (não dá para falsificar o IP)', async () => {
    const amb = await ambiente({ ...PROD, CONFIAR_PROXY: false });
    try {
      for (let i = 0; i < 5; i++) await falhar(amb, clinicaB.email, `203.0.113.${i}`);
      expect((await falhar(amb, clinicaB.email, '203.0.113.99')).statusCode).toBe(429); // mesmo IP (o do proxy) apesar do cabeçalho
    } finally {
      await amb.encerrar();
    }
  });
});

describe('cookie de sessão atrás de proxy que termina o TLS', () => {
  it('em produção o cookie sai Secure/HttpOnly/Lax mesmo com a API recebendo HTTP puro (com ou sem X-Forwarded-Proto)', async () => {
    for (const confiar of [false, true]) {
      const amb = await ambiente({ ...PROD, CONFIAR_PROXY: confiar });
      try {
        const res = await amb.app.inject({
          method: 'POST',
          url: '/painel/login',
          headers: confiar ? { 'x-forwarded-proto': 'https', 'x-forwarded-for': '203.0.113.50' } : {},
          payload: { email: clinicaB.email, senha: clinicaB.senha },
          remoteAddress: `10.9.3.${confiar ? 2 : 1}`,
        });
        expect(res.statusCode).toBe(200);
        const cookie = String(res.headers['set-cookie']);
        expect(cookie).toContain('; Secure');
        expect(cookie).toContain('HttpOnly');
        expect(cookie).toContain('SameSite=Lax');
        // o logout também sai Secure (o navegador só apaga o cookie se os atributos casarem)
        const out = await amb.app.inject({ method: 'POST', url: '/painel/logout' });
        expect(String(out.headers['set-cookie'])).toContain('; Secure');
      } finally {
        await amb.encerrar();
      }
    }
  });
});

describe('webhook em produção', () => {
  const postar = (amb: Awaited<ReturnType<typeof criarAmbiente>>, corpo: string, assinatura: string | undefined, tipo = 'application/json') =>
    amb.app.inject({
      method: 'POST',
      url: '/webhook',
      headers: { 'content-type': tipo, ...(assinatura ? { 'x-hub-signature-256': assinatura } : {}) },
      payload: corpo,
    });

  it('WHATSAPP_APP_SECRET vazio: fechado (401), até com uma assinatura "válida" calculada com chave vazia', async () => {
    const amb = await ambiente({ ...PROD, WHATSAPP_APP_SECRET: '' });
    try {
      const corpo = JSON.stringify(payloadTexto(amb.novoTelefone(), 'não deve gravar'));
      const comChaveVazia = `sha256=${createHmac('sha256', '').update(corpo).digest('hex')}`;
      for (const assinatura of [comChaveVazia, undefined, 'sha256=', 'lixo']) {
        expect((await postar(amb, corpo, assinatura)).statusCode, String(assinatura)).toBe(401);
      }
    } finally {
      await amb.encerrar();
    }
  });

  it('a assinatura vale sobre os bytes recebidos: espaços, escapes \\u e charset no content-type não a quebram', async () => {
    const amb = await ambiente({ ...PROD, WHATSAPP_APP_SECRET: 'segredo-de-producao-de-teste' });
    try {
      const tel = amb.novoTelefone();
      const bonito = JSON.stringify(payloadTexto(tel, 'olá, ação'), null, 4).replace(/ã/g, '\\u00e3') + '\r\n';
      const assinar2 = (c: string) => `sha256=${createHmac('sha256', 'segredo-de-producao-de-teste').update(c).digest('hex')}`;
      expect((await postar(amb, bonito, assinar2(bonito), 'application/json; charset=utf-8')).statusCode).toBe(200);
      await amb.app.aguardarProcessamentos();
      // um byte alterado depois de assinar (como um proxy que reformata o JSON) é recusado
      const minificado = JSON.stringify(JSON.parse(bonito));
      expect((await postar(amb, minificado, assinar2(bonito))).statusCode).toBe(401);
      // e com o segredo do ambiente de teste (errado para este app) também
      expect((await postar(amb, bonito, assinar(bonito))).statusCode).toBe(401);
    } finally {
      await amb.encerrar();
    }
  });
});

describe('limite de tamanho do corpo', () => {
  it('LIMITE_CORPO_KB vale para todas as rotas, inclusive o webhook (413)', async () => {
    const amb = await ambiente({ LIMITE_CORPO_KB: 1, WHATSAPP_APP_SECRET: 'segredo-de-producao-de-teste' });
    try {
      const grande = 'x'.repeat(2048);
      const sim = await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone: '5598111111111', texto: grande } });
      expect(sim.statusCode).toBe(413);
      const corpo = JSON.stringify({ lixo: grande });
      const assin = `sha256=${createHmac('sha256', 'segredo-de-producao-de-teste').update(corpo).digest('hex')}`;
      const web = await amb.app.inject({ method: 'POST', url: '/webhook', headers: { 'content-type': 'application/json', 'x-hub-signature-256': assin }, payload: corpo });
      expect(web.statusCode).toBe(413);
      const login = await amb.app.inject({ method: 'POST', url: '/painel/login', payload: { email: 'a@b.c', senha: grande } });
      expect(login.statusCode).toBe(413);
    } finally {
      await amb.encerrar();
    }
  });
});

describe('encerramento limpo (SIGTERM)', () => {
  it('fecha HTTP, SSE aberto, as três filas e o pool bem dentro do prazo', async () => {
    const sufixo = `teste-enc-${process.pid}`;
    const { pool, db } = criarConexao(env.DATABASE_URL);
    const filaConversas = criarFila({ redisUrl: env.REDIS_URL, nome: `conversas-${sufixo}`, debounceMs: 100 });
    const filaAgenda = criarFilaAgenda(env.REDIS_URL, `agenda-${sufixo}`);
    const filaConfirmacao = criarFilaConfirmacao(env.REDIS_URL, `confirmacoes-${sufixo}`);
    const log = { error: () => {}, warn: () => {} };
    filaAgenda.iniciarWorker(async () => {}, log);
    filaConfirmacao.iniciarWorker(async () => {}, log);
    await filaConfirmacao.agendar();
    const app = await construirApp({ env: { ...env, SESSAO_SEGREDO: 's'.repeat(40) }, db, fila: filaConversas, filaAgenda });
    await app.listen({ port: 0, host: '127.0.0.1' });
    const porta = (app.server.address() as { port: number }).port;
    const sessao = await entrar(app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.9.4.1');
    const sse = await fetch(`http://127.0.0.1:${porta}/painel/eventos`, { headers: sessao.headers });
    const leitor = sse.body!.getReader();
    await leitor.read();
    const temporizador = setInterval(() => {}, 60_000);

    const encerrar = criarEncerramento({
      app,
      temporizadores: [temporizador],
      fechadores: [
        { nome: 'fila-conversas', fechar: () => filaConversas.fechar() },
        { nome: 'fila-agenda', fechar: () => filaAgenda.fechar() },
        { nome: 'fila-confirmacao', fechar: () => filaConfirmacao.fechar() },
      ],
      pool,
    });
    const [r1, r2] = await Promise.all([encerrar(), encerrar()]); // sinais repetidos reutilizam a execução
    expect(r1).toBe(r2);
    expect(r1.limpo).toBe(true);
    expect(r1.duracaoMs).toBeLessThan(5000);
    // o stream SSE terminou e o pool foi fechado
    let terminou = false;
    for (let i = 0; i < 100 && !terminou; i++) {
      terminou = (await leitor.read()).done;
    }
    expect(terminou).toBe(true);
    await expect(db.select().from(usuarios).limit(1)).rejects.toThrow();

    const redis = new Redis(env.REDIS_URL);
    const chaves = await redis.keys(`bull:*-${sufixo}*`);
    if (chaves.length) await redis.del(...chaves);
    redis.disconnect();
  });

  it('um passo travado não segura o processo além do prazo (limpo: false)', async () => {
    const fechada: string[] = [];
    const encerrar = criarEncerramento({
      app: { close: (async () => {}) as never, log: { error: () => {} } as never },
      fechadores: [
        { nome: 'trava', fechar: () => new Promise(() => {}) },
        { nome: 'ok', fechar: async () => void fechada.push('ok') },
      ],
      pool: { end: async () => {} },
      prazoMs: 150,
    });
    const r = await encerrar();
    expect(r.limpo).toBe(false);
    expect(r.duracaoMs).toBeLessThan(2000);
    expect(fechada).toEqual(['ok']);
  });

  it('um passo que falha é registrado e os demais continuam', async () => {
    const erros: unknown[] = [];
    const fechada: string[] = [];
    const encerrar = criarEncerramento({
      app: { close: (async () => {}) as never, log: { error: (o: unknown) => erros.push(o) } as never },
      fechadores: [
        { nome: 'quebra', fechar: async () => { throw new Error('falha de teste'); } },
        { nome: 'ok', fechar: async () => void fechada.push('ok') },
      ],
      pool: { end: async () => void fechada.push('pool') },
    });
    expect((await encerrar()).limpo).toBe(false);
    expect(fechada).toEqual(['ok', 'pool']);
    expect(erros.length).toBeGreaterThan(0);
  });
});
