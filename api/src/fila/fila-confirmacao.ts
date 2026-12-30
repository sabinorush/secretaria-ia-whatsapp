import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { resumirErro, type LogAgenda } from './fila-agenda.js';

export const NOME_JOB_CONFIRMACAO = 'confirmacao-d1';
export const ID_AGENDADOR_CONFIRMACAO = 'confirmacao-d1-horaria';

export interface FilaConfirmacao {
  /**
   * Registra (ou atualiza) o job agendado: dispara no minuto 0 de toda hora; a rodada decide por clínica se a hora
   * local é a `CONFIRMACAO_HORA` (assim cada clínica usa o seu fuso). `upsertJobScheduler` é idempotente: duas
   * instâncias da API registram o MESMO agendador (mesmo id) e só um job é criado por disparo.
   */
  agendar(): Promise<void>;
  /** Remove o agendador (quando `CONFIRMACAO_ATIVA=false`). */
  desagendar(): Promise<void>;
  /** `processar` recebe o número da tentativa (0 = primeira execução do disparo). */
  iniciarWorker(processar: (tentativa: number) => Promise<unknown>, log: LogAgenda): Worker;
  fechar(): Promise<void>;
}

/** Fila própria da confirmação D-1 (job scheduler do BullMQ + worker dentro da API). */
export function criarFilaConfirmacao(redisUrl: string, nome: string): FilaConfirmacao {
  const conexao = new Redis(redisUrl, { maxRetriesPerRequest: null });
  conexao.on('error', () => {});
  const fila = new Queue(nome, { connection: conexao });
  const workers: Worker[] = [];
  return {
    async agendar() {
      await fila.upsertJobScheduler(
        ID_AGENDADOR_CONFIRMACAO,
        { pattern: '0 * * * *' },
        {
          name: NOME_JOB_CONFIRMACAO,
          data: {},
          opts: {
            // falha => nova tentativa com backoff (5, 10, 20 e 40 min), dentro da janela de retry da rodada
            attempts: 5,
            backoff: { type: 'exponential', delay: 5 * 60_000 },
            removeOnComplete: { age: 24 * 3600, count: 100 },
            removeOnFail: { age: 7 * 24 * 3600, count: 100 },
          },
        },
      );
    },
    async desagendar() {
      await fila.removeJobScheduler(ID_AGENDADOR_CONFIRMACAO);
    },
    iniciarWorker(processar, log) {
      const w = new Worker(nome, (job) => processar(job.attemptsMade), {
        connection: new Redis(redisUrl, { maxRetriesPerRequest: null }),
        concurrency: 1,
      });
      // Nada de handler vazio: toda falha deixa rastro
      w.on('failed', (job, erro) => {
        const max = job?.opts.attempts ?? 1;
        log.error(
          { tentativa: job?.attemptsMade, tentativasMax: max, definitiva: (job?.attemptsMade ?? 0) >= max, ...resumirErro(erro) },
          'Rodada de confirmações D-1 falhou',
        );
      });
      w.on('error', (erro) => log.error({ ...resumirErro(erro) }, 'Erro no worker da fila de confirmações'));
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
