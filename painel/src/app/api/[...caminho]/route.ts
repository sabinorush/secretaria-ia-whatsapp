/**
 * Proxy /api/* -> ${API_URL}/* , com lista de permissão (ver lib/proxy-caminho.ts).
 *
 * É um route handler (e não `rewrites`) para garantir que o SSE (`/api/painel/eventos`) seja repassado
 * em streaming, sem buffer, e para controlar quais cabeçalhos atravessam nos dois sentidos.
 */
import type { NextRequest } from 'next/server';
import {
  CABECALHOS_REQ_PERMITIDOS,
  CABECALHOS_RESP_PERMITIDOS,
  METODOS_PERMITIDOS,
  caminhoPermitido,
  origemPermitida,
} from '@/lib/proxy-caminho';
import { urlApi } from '@/lib/servidor';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const naoEncontrado = () => Response.json({ erro: 'nao_encontrado' }, { status: 404 });

async function proxy(req: NextRequest): Promise<Response> {
  if (!METODOS_PERMITIDOS.has(req.method)) return Response.json({ erro: 'metodo_nao_permitido' }, { status: 405 });

  // Caminho cru da URL (sem a normalização do Next), sem o prefixo /api
  const bruto = new URL(req.url).pathname;
  if (!bruto.startsWith('/api/')) return naoEncontrado();
  const caminho = caminhoPermitido(bruto.slice('/api'.length));
  if (!caminho) return naoEncontrado();

  const host = req.headers.get('x-forwarded-host') ?? req.headers.get('host');
  if (!origemPermitida(req.method, req.headers.get('origin'), host)) {
    return Response.json({ erro: 'origem_nao_permitida' }, { status: 403 });
  }

  const cabecalhos = new Headers();
  for (const nome of CABECALHOS_REQ_PERMITIDOS) {
    const v = req.headers.get(nome);
    if (v) cabecalhos.set(nome, v);
  }

  const temCorpo = req.method !== 'GET';
  let resp: Response;
  try {
    resp = await fetch(`${urlApi()}${caminho}${req.nextUrl.search}`, {
      method: req.method,
      headers: cabecalhos,
      body: temCorpo ? req.body : undefined,
      // @ts-expect-error `duplex` é exigido pelo Node para corpo em stream e ainda não está nos tipos do DOM
      duplex: temCorpo ? 'half' : undefined,
      redirect: 'manual',
      cache: 'no-store',
      // Se o navegador fechar o SSE, a conexão com a API também fecha.
      signal: req.signal,
    });
  } catch {
    return Response.json({ erro: 'api_indisponivel' }, { status: 502 });
  }

  const saida = new Headers();
  for (const nome of CABECALHOS_RESP_PERMITIDOS) {
    const v = resp.headers.get(nome);
    if (v) saida.set(nome, v);
  }
  for (const c of resp.headers.getSetCookie()) saida.append('set-cookie', c);

  if ((resp.headers.get('content-type') ?? '').includes('text/event-stream')) {
    saida.set('cache-control', 'no-cache, no-transform');
    saida.set('x-accel-buffering', 'no');
  }

  // O corpo é repassado como stream: nada fica retido aqui.
  return new Response(resp.status === 204 || resp.status === 304 ? null : resp.body, {
    status: resp.status,
    headers: saida,
  });
}

export const GET = proxy;
export const POST = proxy;
export const PUT = proxy;
export const DELETE = proxy;
