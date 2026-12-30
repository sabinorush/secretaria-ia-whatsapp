import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import type { Env } from '../config.js';

export const NOME_COOKIE = 'sessao';
export const DURACAO_SESSAO_S = 12 * 60 * 60;

interface ConteudoToken {
  /** id do usuário */
  u: string;
  /** expiração (segundos desde a época) */
  exp: number;
}

/**
 * Resolve o segredo de assinatura da sessão. Em produção é obrigatório (e com pelo menos 32 caracteres);
 * em desenvolvimento, se vazio, gera um segredo aleatório a cada boot (as sessões caem ao reiniciar)
 * e registra um aviso.
 */
export function resolverSegredoSessao(env: Env, log: { warn: (msg: string) => void }): string {
  if (env.SESSAO_SEGREDO) {
    if (env.NODE_ENV === 'production' && env.SESSAO_SEGREDO.length < 32) {
      throw new Error('SESSAO_SEGREDO precisa ter pelo menos 32 caracteres em produção (ex.: openssl rand -hex 32)');
    }
    return env.SESSAO_SEGREDO;
  }
  if (env.NODE_ENV === 'production') {
    throw new Error('SESSAO_SEGREDO é obrigatório quando NODE_ENV=production (ex.: openssl rand -hex 32)');
  }
  log.warn('SESSAO_SEGREDO não definido: usando um segredo aleatório deste boot (as sessões do painel caem ao reiniciar a API)');
  return randomBytes(32).toString('hex');
}

const assinatura = (segredo: string, dados: string) => createHmac('sha256', segredo).update(dados).digest('base64url');

/** Token sem estado: base64url(JSON) + "." + HMAC-SHA256. */
export function criarToken(segredo: string, usuarioId: string, agora: Date): string {
  const conteudo: ConteudoToken = { u: usuarioId, exp: Math.floor(agora.getTime() / 1000) + DURACAO_SESSAO_S };
  const dados = Buffer.from(JSON.stringify(conteudo)).toString('base64url');
  return `${dados}.${assinatura(segredo, dados)}`;
}

/** Devolve o id do usuário se o token é autêntico e não expirou; senão null. */
export function verificarToken(segredo: string, token: string, agora: Date): string | null {
  const partes = token.split('.');
  if (partes.length !== 2) return null;
  const [dados, assin] = partes as [string, string];
  const esperada = Buffer.from(assinatura(segredo, dados));
  const recebida = Buffer.from(assin);
  if (esperada.length !== recebida.length || !timingSafeEqual(esperada, recebida)) return null;
  try {
    const conteudo = JSON.parse(Buffer.from(dados, 'base64url').toString('utf8')) as Partial<ConteudoToken>;
    if (typeof conteudo.u !== 'string' || typeof conteudo.exp !== 'number') return null;
    if (conteudo.exp * 1000 <= agora.getTime()) return null;
    return conteudo.u;
  } catch {
    return null;
  }
}

/** Lê um cookie do cabeçalho `Cookie` (sem dependência extra). */
export function lerCookie(cabecalho: string | undefined, nome: string): string | null {
  if (!cabecalho) return null;
  for (const par of cabecalho.split(';')) {
    const i = par.indexOf('=');
    if (i < 0) continue;
    if (par.slice(0, i).trim() === nome) return par.slice(i + 1).trim();
  }
  return null;
}

export function cookieSessao(token: string, seguro: boolean): string {
  return `${NOME_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${DURACAO_SESSAO_S}${seguro ? '; Secure' : ''}`;
}

export function cookieSessaoExpirado(seguro: boolean): string {
  return `${NOME_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT${seguro ? '; Secure' : ''}`;
}

/**
 * Limite de tentativas de login FALHAS por chave (IP + e-mail), em memória e em janela fixa que começa
 * na primeira falha. Sucesso zera o contador. Por ser em memória, vale por instância da API.
 */
export class LimitadorLogin {
  private readonly falhas = new Map<string, { contagem: number; expiraEm: number }>();

  constructor(
    private readonly max = 5,
    private readonly janelaMs = 15 * 60_000,
  ) {}

  bloqueado(chave: string, agora: number): boolean {
    const f = this.falhas.get(chave);
    if (!f) return false;
    if (f.expiraEm <= agora) {
      this.falhas.delete(chave);
      return false;
    }
    return f.contagem >= this.max;
  }

  registrarFalha(chave: string, agora: number): void {
    if (this.falhas.size > 10_000) this.limpar(agora);
    const f = this.falhas.get(chave);
    if (!f || f.expiraEm <= agora) this.falhas.set(chave, { contagem: 1, expiraEm: agora + this.janelaMs });
    else f.contagem += 1;
  }

  registrarSucesso(chave: string): void {
    this.falhas.delete(chave);
  }

  private limpar(agora: number): void {
    for (const [k, f] of this.falhas) if (f.expiraEm <= agora) this.falhas.delete(k);
  }
}

/**
 * Limite de N eventos por chave em janela fixa que começa no primeiro evento (em memória, por instância).
 * `consumir` devolve false quando o limite da janela foi atingido (e não conta a tentativa recusada).
 */
export class LimitadorJanela {
  private readonly contagens = new Map<string, { contagem: number; expiraEm: number }>();

  constructor(
    private readonly max: number,
    private readonly janelaMs: number,
  ) {}

  consumir(chave: string, agora: number): boolean {
    if (this.max <= 0) return true; // sem limite
    if (this.contagens.size > 10_000) {
      for (const [k, v] of this.contagens) if (v.expiraEm <= agora) this.contagens.delete(k);
    }
    const c = this.contagens.get(chave);
    if (!c || c.expiraEm <= agora) {
      this.contagens.set(chave, { contagem: 1, expiraEm: agora + this.janelaMs });
      return true;
    }
    if (c.contagem >= this.max) return false;
    c.contagem += 1;
    return true;
  }
}
