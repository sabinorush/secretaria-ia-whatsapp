/** Utilidades só do servidor (route handlers e layouts de servidor). */
import { cookies } from 'next/headers';
import type { Eu } from './tipos';

export function urlApi(): string {
  return (process.env.API_URL ?? 'http://localhost:3000').replace(/\/+$/, '');
}

export type ResultadoSessao = { tipo: 'ok'; eu: Eu } | { tipo: 'sem_sessao' } | { tipo: 'api_fora' };

/** Confere a sessão chamando GET /painel/eu com o cookie do navegador. */
export async function obterSessao(): Promise<ResultadoSessao> {
  const jar = await cookies();
  const cookie = jar.toString();
  if (!jar.has('sessao')) return { tipo: 'sem_sessao' };
  try {
    const resp = await fetch(`${urlApi()}/painel/eu`, { headers: { cookie }, cache: 'no-store' });
    if (resp.status === 401) return { tipo: 'sem_sessao' };
    if (!resp.ok) return { tipo: 'api_fora' };
    return { tipo: 'ok', eu: (await resp.json()) as Eu };
  } catch {
    return { tipo: 'api_fora' };
  }
}
