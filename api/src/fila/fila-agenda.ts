import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import type { FilaAgenda } from '../servicos/contexto.js';

export const NOME_JOB_AGENDA = 'sincronizar-agenda';

export interface LogAgenda {
  error(obj: Record<string, unknown>, msg: string): void;
  warn(obj: Record<string, unknown>, msg: string): void;
}

/** Resumo seguro de um erro (mensagem e status HTTP; nunca o objeto inteiro, que pode carregar cabeçalhos/credenciais). */
export function resumirErro(erro: unknown): { mensagem: string; status?: number } {
  const e = erro as { message?: string; status?: number; response?: { status?: number }; code?: number | string };
  const status = e?.response?.status ?? e?.status ?? (typeof e?.code === 'number' ? e.code : undefined);
  return { mensagem: String(e?.message ?? erro).slice(0, 500), ...(status ? { status } : {}) };
}

export type FilaAgendaComWorker = FilaAgenda & {
  iniciarWorker(processar: (consultaId: string) => Promise<unknown>, log: LogAgenda): Worker;
};

/**
 * Fila de sincronização com o Google Agenda: um job por consulta alterada, com retry e backoff
 * exponencial. A falha do Google nunca afeta o agendamento (que já está no Postgres).
 */
export function criarFilaAgenda(redisUrl: string, nome: string): FilaAgendaComWorker {
  const conexao = new Redis(redisUrl, { maxRetriesPerRequest: null });
  conexao.on('error', () => {});
  const fila = new Queue<{ consultaId: string }>(nome, {
    connection: conexao,
    defaultJobOptions: {
      attempts: 6,
      backoff: { type: 'exponential', delay: 5000 },
      removeOnComplete: { age: 3600, count: 500 },
      removeOnFail: { age: 7 * 24 * 3600, count: 500 },
    },
  });
  const workers: Worker[] = [];
  return {
    async enfileirar(consultaId) {
      await fila.add(NOME_JOB_AGENDA, { consultaId });
    },
    iniciarWorker(processar, log) {
      const w = new Worker<{ consultaId: string }>(nome, (job) => processar(job.data.consultaId), {
        connection: new Redis(redisUrl, { maxRetriesPerRequest: null }),
        concurrency: 1,
      });
      // Nada de handler vazio: toda falha do job e do worker precisa deixar rastro
      w.on('failed', (job, erro) => {
        const tentativas = job?.opts.attempts ?? 1;
        const definitiva = (job?.attemptsMade ?? 0) >= tentativas;
        log.error(
          { consultaId: job?.data.consultaId, tentativa: job?.attemptsMade, tentativasMax: tentativas, definitiva, ...resumirErro(erro) },
          definitiva ? 'Sincronização da agenda FALHOU definitivamente (fica pendente para o varrimento)' : 'Falha na sincronização da agenda (nova tentativa agendada)',
        );
      });
      w.on('error', (erro) => log.error({ ...resumirErro(erro) }, 'Erro no worker da fila de agenda'));
      workers.push(w);
      return w;
    },
    async fechar() {
      await Promise.all(workers.map((w) => w.close()));
      await fila.close();
      conexao.disconnect();
    },
  };
}
