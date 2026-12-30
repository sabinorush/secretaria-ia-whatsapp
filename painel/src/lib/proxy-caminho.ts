/**
 * Lista de permissão do proxy /api/*. Em produção o proxy é a porta de entrada da internet para a API,
 * então só o que o painel realmente usa pode passar. Tudo o mais (/internal, /docs, /health, /webhook...)
 * responde 404 sem tocar na API.
 */

/** Resultado: caminho canônico a enviar à API (já com segmentos recodificados) ou null (404). */
export function caminhoPermitido(caminhoBruto: string): string | null {
  if (!caminhoBruto.startsWith('/')) return null;
  const segmentos = caminhoBruto.slice(1).split('/');
  const limpos: string[] = [];
  for (const bruto of segmentos) {
    let seg: string;
    try {
      seg = decodeURIComponent(bruto);
    } catch {
      return null; // codificação inválida
    }
    // Nada de segmento vazio (barras duplas), "." / "..", separadores escondidos em %2f/%5c,
    // dupla codificação (%252e), bytes nulos ou controle.
    if (seg === '' || seg === '.' || seg === '..') return null;
    if (/[/\\%\u0000-\u001f\u007f]/.test(seg)) return null;
    limpos.push(seg);
  }
  const [raiz, a, b, c] = limpos;
  // Maiúsculas não casam: comparação exata, em minúsculas.
  const permitido =
    (raiz === 'painel' && limpos.length >= 2) ||
    (raiz === 'simulador' && a === 'mensagens' && limpos.length === 2) ||
    (raiz === 'simulador' && a === 'conversas' && b !== undefined && c === 'mensagens' && limpos.length === 4);
  if (!permitido) return null;
  return '/' + limpos.map(encodeURIComponent).join('/');
}

/** Cabeçalhos da requisição que seguem para a API (nada além disso, em especial nunca `authorization`). */
export const CABECALHOS_REQ_PERMITIDOS = ['cookie', 'content-type', 'accept', 'x-forwarded-for', 'x-real-ip'] as const;

/** Cabeçalhos da resposta da API que voltam ao navegador. `set-cookie` é tratado à parte. */
export const CABECALHOS_RESP_PERMITIDOS = ['content-type', 'cache-control', 'retry-after'] as const;

/** Métodos aceitos pelo proxy. */
export const METODOS_PERMITIDOS = new Set(['GET', 'POST', 'PUT', 'DELETE']);

/**
 * Proteção extra contra CSRF: requisição que muda estado com `Origin` de outro site é recusada.
 * Sem `Origin` (curl, mesma origem em alguns casos) passa; o cookie SameSite da API cobre o resto.
 */
export function origemPermitida(metodo: string, origin: string | null, host: string | null): boolean {
  if (metodo === 'GET' || metodo === 'HEAD') return true;
  if (!origin) return true;
  if (!host) return false;
  try {
    return new URL(origin).host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
}
