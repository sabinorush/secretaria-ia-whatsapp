/** Healthcheck leve do contêiner: não depende da API nem de sessão. */
export const dynamic = 'force-dynamic';

export function GET() {
  return Response.json({ ok: true }, { headers: { 'cache-control': 'no-store' } });
}
