import type { FastifyInstance } from 'fastify';

export interface DependenciasEncerramento {
  app: Pick<FastifyInstance, 'close' | 'log'>;
  /** Cada item fecha uma fila/worker/conexão (ex.: fila.fechar). */
  fechadores: { nome: string; fechar: () => Promise<unknown> }[];
  pool: { end: () => Promise<unknown> };
  /** Temporizadores a cancelar (ex.: varrimento da agenda). */
  temporizadores?: NodeJS.Timeout[];
  /** Prazo total antes de desistir do encerramento limpo (o Compose espera 10 s por padrão antes do SIGKILL). */
  prazoMs?: number;
}

export interface ResultadoEncerramento {
  /** Falso se algum passo falhou ou o prazo estourou. */
  limpo: boolean;
  duracaoMs: number;
}

/**
 * Encerramento limpo (SIGTERM/SIGINT): para os temporizadores, fecha o servidor HTTP (os streams SSE são encerrados pelo
 * hook preClose, senão `app.close()` ficaria pendurado), depois as filas/workers do BullMQ (as três filas) e, por fim, o
 * pool do Postgres. Idempotente (sinais repetidos reutilizam a mesma execução) e com prazo: passado `prazoMs` devolve
 * `limpo: false` para o chamador sair mesmo assim, em vez de ser morto pelo SIGKILL no meio de um passo.
 */
export function criarEncerramento(dep: DependenciasEncerramento): () => Promise<ResultadoEncerramento> {
  const { app, fechadores, pool, temporizadores = [], prazoMs = 8000 } = dep;
  let execucao: Promise<ResultadoEncerramento> | null = null;

  const passos = async (): Promise<boolean> => {
    let limpo = true;
    const tentar = async (nome: string, fn: () => Promise<unknown>) => {
      try {
        await fn();
      } catch (erro) {
        limpo = false;
        app.log.error({ err: erro, passo: nome }, 'Falha ao encerrar');
      }
    };
    for (const t of temporizadores) clearInterval(t);
    await tentar('http', () => app.close());
    await Promise.all(fechadores.map((f) => tentar(f.nome, f.fechar)));
    await tentar('postgres', () => pool.end());
    return limpo;
  };

  return () => {
    execucao ??= (async () => {
      const inicio = Date.now();
      let temporizadorPrazo: NodeJS.Timeout | undefined;
      const estouro = new Promise<false>((resolve) => {
        temporizadorPrazo = setTimeout(() => resolve(false), prazoMs);
      });
      const limpo = await Promise.race([passos(), estouro]);
      clearTimeout(temporizadorPrazo);
      if (!limpo) app.log.error({ prazoMs }, 'Encerramento não foi limpo (falha ou prazo estourado)');
      return { limpo, duracaoMs: Date.now() - inicio };
    })();
    return execucao;
  };
}
