import type { FastifyInstance } from 'fastify';
import type { Contexto } from '../../servicos/contexto.js';

const INTERVALO_PING_MS = 25_000;

/**
 * SSE do painel: `event: mensagem` (toda mensagem nova) e `event: conversa` (modo, handoff ou última mensagem
 * mudaram), só da clínica da sessão, mais `: ping` a cada 25 s. O barramento é em processo (instância única).
 */
export async function rotasPainelEventos(app: FastifyInstance, { ctx }: { ctx: Contexto }) {
  const abertas = new Set<() => void>();

  // O app.close() espera as conexões terminarem; o preClose roda ANTES de o servidor parar de aceitar conexões e
  // encerra os streams SSE, para o shutdown não ficar pendurado
  app.addHook('preClose', async () => {
    for (const fechar of [...abertas]) fechar();
  });

  app.get(
    '/eventos',
    {
      schema: {
        tags: ['painel'],
        security: [{ cookieSessao: [] }],
        summary: 'Eventos em tempo real (SSE, text/event-stream) da clínica da sessão',
        description:
          '`event: mensagem` -> `{ conversaId, mensagem }`; `event: conversa` -> `{ conversa }`; comentário `: ping` a cada 25 s. ' +
          'O barramento é em processo: vale para uma única instância da API.',
      },
    },
    (req, reply) => {
      const clinicaId = req.sessao!.clinicaId;
      reply.hijack();
      const raw = reply.raw;
      raw.socket?.setTimeout(0);
      raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      });
      const escrever = (texto: string) => {
        if (!raw.writableEnded && !raw.destroyed) raw.write(texto);
      };
      escrever('retry: 3000\n: conectado\n\n');

      const cancelar = ctx.eventos.assinar(clinicaId, (evento) => {
        if (evento.tipo === 'mensagem') {
          escrever(`event: mensagem\ndata: ${JSON.stringify({ conversaId: evento.conversaId, mensagem: evento.mensagem })}\n\n`);
        } else {
          escrever(`event: conversa\ndata: ${JSON.stringify({ conversa: evento.conversa })}\n\n`);
        }
      });
      const ping = setInterval(() => escrever(': ping\n\n'), INTERVALO_PING_MS);

      const fechar = () => {
        clearInterval(ping);
        cancelar();
        abertas.delete(fechar);
        if (!raw.writableEnded) raw.end();
      };
      abertas.add(fechar);
      raw.on('close', fechar);
    },
  );
}
