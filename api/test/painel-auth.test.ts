import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { construirApp } from '../src/app.js';
import { carregarConfig } from '../src/config.js';
import { cookieSessao, criarToken, resolverSegredoSessao, verificarToken } from '../src/servicos/sessao.js';
import { criarAmbiente, criarFilaFalsa, criarProvidersFalsos, env } from './ajuda.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV, criarClinicaTeste, criarConversaDireta, entrar } from './painel-ajuda.js';

const { fila } = criarFilaFalsa();
const { fabrica } = criarProvidersFalsos();
let relogio = Date.now();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let clinicaB: Awaited<ReturnType<typeof criarClinicaTeste>>;

beforeAll(async () => {
  amb = await criarAmbiente({ fila, providers: fabrica, agora: () => new Date(relogio) });
  clinicaB = await criarClinicaTeste(amb.db);
});
afterAll(async () => {
  await amb.limpar();
  await clinicaB.apagar();
  await amb.encerrar();
});

const login = (email: string, senha: string, ip = '10.1.0.1') =>
  amb.app.inject({ method: 'POST', url: '/painel/login', payload: { email, senha }, remoteAddress: ip });

describe('POST /painel/login', () => {
  it('credenciais corretas: 200, usuário e cookie httpOnly/Lax/12h assinado', async () => {
    const res = await login(ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.1.0.2');
    expect(res.statusCode).toBe(200);
    expect(res.json().usuario).toMatchObject({ email: ADMIN_EMAIL, papel: 'admin' });
    expect(Object.keys(res.json().usuario).sort()).toEqual(['email', 'id', 'nome', 'papel']);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/^sessao=[\w-]+\.[\w-]+;/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Max-Age=43200');
    expect(cookie).not.toContain('Secure'); // só em produção
  });

  it('e-mail não diferencia maiúsculas', async () => {
    expect((await login(ADMIN_EMAIL.toUpperCase(), ADMIN_SENHA_DEV, '10.1.0.3')).statusCode).toBe(200);
  });

  it('senha errada e e-mail inexistente: mesma resposta 401 (não revela se o e-mail existe)', async () => {
    const errada = await login(ADMIN_EMAIL, 'senha-errada', '10.1.0.4');
    const inexistente = await login('ninguem@demosorriso.com.br', 'senha-errada', '10.1.0.4');
    expect(errada.statusCode).toBe(401);
    expect(inexistente.statusCode).toBe(401);
    expect(errada.json()).toEqual({ erro: 'credenciais_invalidas' });
    expect(inexistente.json()).toEqual(errada.json());
    expect(errada.headers['set-cookie']).toBeUndefined();
  });

  it('limita tentativas falhas por IP + e-mail (429), sem afetar outro IP nem outro e-mail', async () => {
    const ip = '10.1.0.50';
    for (let i = 0; i < 5; i++) expect((await login(clinicaB.email, 'errada', ip)).statusCode).toBe(401);
    const bloqueada = await login(clinicaB.email, 'errada', ip);
    expect(bloqueada.statusCode).toBe(429);
    expect(bloqueada.json()).toEqual({ erro: 'muitas_tentativas' });
    // mesmo com a senha certa, enquanto bloqueado
    expect((await login(clinicaB.email, clinicaB.senha, ip)).statusCode).toBe(429);
    // outro IP e outro e-mail no mesmo IP seguem normais
    expect((await login(clinicaB.email, clinicaB.senha, '10.1.0.51')).statusCode).toBe(200);
    expect((await login(ADMIN_EMAIL, ADMIN_SENHA_DEV, ip)).statusCode).toBe(200);
    // passada a janela de 15 min o bloqueio cai
    relogio += 16 * 60_000;
    expect((await login(clinicaB.email, clinicaB.senha, ip)).statusCode).toBe(200);
  });

  it('valida o corpo (400)', async () => {
    expect((await amb.app.inject({ method: 'POST', url: '/painel/login', payload: { email: 'a@b.c' } })).statusCode).toBe(400);
  });
});

describe('sessão', () => {
  it('GET /painel/eu devolve usuário e clínica', async () => {
    const { headers } = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.1.0.5');
    const res = await amb.app.inject({ method: 'GET', url: '/painel/eu', headers });
    expect(res.statusCode).toBe(200);
    expect(res.json().usuario.email).toBe(ADMIN_EMAIL);
    expect(res.json().clinica).toMatchObject({ nome: 'Clínica Demo Sorriso' });

    const b = await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.1.0.6');
    const eu = await amb.app.inject({ method: 'GET', url: '/painel/eu', headers: b.headers });
    expect(eu.json().clinica.id).toBe(clinicaB.clinicaId);
  });

  const protegidas: [string, string][] = [
    ['GET', '/painel/eu'],
    ['GET', '/painel/conversas'],
    ['GET', '/painel/conversas/11111111-1111-4111-8111-111111111111'],
    ['POST', '/painel/conversas/11111111-1111-4111-8111-111111111111/assumir'],
    ['POST', '/painel/conversas/11111111-1111-4111-8111-111111111111/devolver'],
    ['POST', '/painel/conversas/11111111-1111-4111-8111-111111111111/mensagens'],
    ['GET', '/painel/eventos'],
    ['GET', '/painel/agenda?inicio=2026-10-01&fim=2026-10-07'],
    ['GET', '/painel/conhecimento'],
    ['POST', '/painel/conhecimento'],
    ['PUT', '/painel/conhecimento/11111111-1111-4111-8111-111111111111'],
    ['DELETE', '/painel/conhecimento/11111111-1111-4111-8111-111111111111'],
  ];

  it.each(protegidas)('%s %s exige sessão (401 nao_autenticado)', async (method, url) => {
    const res = await amb.app.inject({ method: method as 'GET', url, payload: method === 'GET' || method === 'DELETE' ? undefined : {} });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ erro: 'nao_autenticado' });
  });

  it('recusa cookie adulterado (assinatura ou conteúdo) e lixo', async () => {
    const { cookie } = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.1.0.7');
    const [nome, token] = cookie.split('=') as [string, string];
    const [dados, assinatura] = token.split('.') as [string, string];
    const trocarUltimo = (v: string) => v.slice(0, -1) + (v.endsWith('A') ? 'B' : 'A');

    const casos = [
      `${nome}=${dados}.${trocarUltimo(assinatura)}`, // assinatura alterada
      `${nome}=${Buffer.from('{"u":"11111111-1111-4111-8111-111111111111","exp":9999999999}').toString('base64url')}.${assinatura}`, // conteúdo trocado
      `${nome}=${dados}`,
      `${nome}=lixo`,
      `${nome}=`,
    ];
    for (const c of casos) {
      const res = await amb.app.inject({ method: 'GET', url: '/painel/eu', headers: { cookie: c } });
      expect(res.statusCode, c).toBe(401);
    }
    // o original segue valendo
    expect((await amb.app.inject({ method: 'GET', url: '/painel/eu', headers: { cookie } })).statusCode).toBe(200);
  });

  it('sessão expira após 12 h', async () => {
    const { headers } = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.1.0.8');
    relogio += 11 * 3_600_000;
    expect((await amb.app.inject({ method: 'GET', url: '/painel/eu', headers })).statusCode).toBe(200);
    relogio += 2 * 3_600_000;
    expect((await amb.app.inject({ method: 'GET', url: '/painel/eu', headers })).statusCode).toBe(401);
  });

  it('token assinado com outro segredo é recusado', () => {
    const agora = new Date();
    const token = criarToken('segredo-a'.repeat(5), 'u1', agora);
    expect(verificarToken('segredo-a'.repeat(5), token, agora)).toBe('u1');
    expect(verificarToken('segredo-b'.repeat(5), token, agora)).toBeNull();
  });

  it('POST /painel/logout apaga o cookie (204)', async () => {
    const res = await amb.app.inject({ method: 'POST', url: '/painel/logout' });
    expect(res.statusCode).toBe(204);
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toContain('sessao=;');
    expect(cookie).toContain('Max-Age=0');
  });
});

describe('segredo da sessão e cookie seguro', () => {
  const aviso: string[] = [];
  const log = { warn: (m: string) => aviso.push(m) };

  it('em produção o segredo é obrigatório (e com 32+ caracteres)', () => {
    const prod = (s: string) => carregarConfig({ ...process.env, NODE_ENV: 'production', SESSAO_SEGREDO: s } as NodeJS.ProcessEnv);
    expect(() => resolverSegredoSessao(prod(''), log)).toThrow(/SESSAO_SEGREDO/);
    expect(() => resolverSegredoSessao(prod('curto'), log)).toThrow(/32/);
    expect(resolverSegredoSessao(prod('x'.repeat(40)), log)).toBe('x'.repeat(40));
  });

  it('construirApp não sobe em produção sem SESSAO_SEGREDO', async () => {
    const prod = carregarConfig({ ...process.env, NODE_ENV: 'production', SESSAO_SEGREDO: '', INTERNAL_TOKEN: 'x'.repeat(40) } as NodeJS.ProcessEnv);
    await expect(construirApp({ env: prod, db: amb.db, fila })).rejects.toThrow(/SESSAO_SEGREDO/);
  });

  it('em desenvolvimento, sem segredo gera um aleatório e avisa', () => {
    const a = resolverSegredoSessao(env, log);
    const b = resolverSegredoSessao(env, log);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(a).not.toBe(b);
    expect(aviso.length).toBe(2);
  });

  it('cookie leva Secure em produção', () => {
    expect(cookieSessao('t', true)).toContain('; Secure');
    expect(cookieSessao('t', false)).not.toContain('Secure');
  });
});

describe('isolamento entre clínicas (login)', () => {
  it('usuário de uma clínica não lê a conversa de outra', async () => {
    const tel = amb.novoTelefone();
    const { conversaId } = await criarConversaDireta(amb.db, clinicaB.clinicaId, tel, { textos: ['oi da B'] });
    const a = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.1.0.9');
    const b = await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.1.0.10');

    expect((await amb.app.inject({ method: 'GET', url: `/painel/conversas/${conversaId}`, headers: b.headers })).statusCode).toBe(200);
    const deA = await amb.app.inject({ method: 'GET', url: `/painel/conversas/${conversaId}`, headers: a.headers });
    expect(deA.statusCode).toBe(404);
    expect(deA.json()).toEqual({ erro: 'conversa_nao_encontrada' });
  });
});
