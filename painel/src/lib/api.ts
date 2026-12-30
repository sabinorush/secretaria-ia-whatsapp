/** Cliente HTTP do painel: sempre via proxy same-origin `/api/*`. */

export class ErroApi extends Error {
  constructor(
    public status: number,
    public codigo: string,
    mensagem: string,
  ) {
    super(mensagem);
  }
}

const MSG_INDISPONIVEL = 'Não foi possível falar com o servidor. Verifique se a API está no ar.';

const MENSAGENS: Record<string, string> = {
  credenciais_invalidas: 'E-mail ou senha incorretos.',
  muitas_tentativas: 'Muitas tentativas de login. Aguarde alguns minutos e tente de novo.',
  conversa_nao_encontrada: 'Conversa não encontrada.',
  conversa_em_modo_bot: 'A conversa está em modo bot. Assuma a conversa para responder.',
  fora_da_janela: 'A janela de 24h do WhatsApp está fechada para este paciente.',
  documento_gerado: 'Este documento é gerado a partir do cadastro de procedimentos e não pode ser alterado aqui.',
  titulo_duplicado: 'Já existe um documento com este título.',
  muitas_mensagens: 'Muitas mensagens em pouco tempo. Aguarde um instante e tente de novo.',
  nao_encontrado: 'Recurso não encontrado.',
  api_indisponivel: MSG_INDISPONIVEL,
};

export function mensagemDeErro(e: unknown, padrao = 'Algo deu errado. Tente novamente.'): string {
  if (e instanceof ErroApi) return e.message || MENSAGENS[e.codigo] || padrao;
  return padrao;
}

/** Chamado em qualquer 401 no cliente: manda para o login. */
function irParaLogin() {
  if (typeof window !== 'undefined' && !window.location.pathname.startsWith('/login')) {
    window.location.assign('/login');
  }
}

type Opcoes = { metodo?: string; corpo?: unknown; sinal?: AbortSignal };

export async function api<T>(caminho: string, opcoes: Opcoes = {}): Promise<T> {
  let resp: Response;
  try {
    resp = await fetch(`/api${caminho}`, {
      method: opcoes.metodo ?? (opcoes.corpo !== undefined ? 'POST' : 'GET'),
      headers: opcoes.corpo !== undefined ? { 'content-type': 'application/json' } : undefined,
      body: opcoes.corpo !== undefined ? JSON.stringify(opcoes.corpo) : undefined,
      signal: opcoes.sinal,
      cache: 'no-store',
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === 'AbortError') throw e;
    throw new ErroApi(0, 'api_indisponivel', MSG_INDISPONIVEL);
  }
  if (resp.status === 204) return undefined as T;
  let dados: unknown = null;
  try {
    dados = await resp.json();
  } catch {
    /* corpo vazio ou não JSON */
  }
  if (resp.ok) return dados as T;
  const d = (dados ?? {}) as { erro?: string; mensagem?: string; message?: string };
  if (resp.status === 401 && !caminho.startsWith('/painel/login')) irParaLogin();
  if (resp.status === 502 || resp.status === 503 || resp.status === 504) {
    throw new ErroApi(resp.status, 'api_indisponivel', MSG_INDISPONIVEL);
  }
  const codigo = d.erro ?? `http_${resp.status}`;
  const msg = d.mensagem ?? MENSAGENS[codigo] ?? d.message ?? 'Algo deu errado. Tente novamente.';
  throw new ErroApi(resp.status, codigo, msg);
}
