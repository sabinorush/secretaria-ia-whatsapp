import { Queue } from 'bullmq';
import { Redis } from 'ioredis';

export const NOME_JOB = 'processar-conversa';

export interface PayloadJob {
  conversaId: string;
  clinicaId: string;
}

/** Fila de conversas a processar pelo worker do agente. */
export interface Fila {
  /** Enfileira (ou reagenda) o processamento da conversa com debounce. */
  enfileirar(payload: PayloadJob): Promise<void>;
  /**
   * Trava por conversa (Redis `processando:<conversaId>`, SET NX + TTL) que impede dois jobs de
   * processarem a mesma conversa em paralelo. Retorna 'adquirida', 'renovada' (mesmo dono, ex.: retry)
   * ou 'ocupada' (outro dono).
   */
  travaAdquirir(conversaId: string, dono: string): Promise<'adquirida' | 'renovada' | 'ocupada'>;
  travaLiberar(conversaId: string): Promise<void>;
  travaAtiva(conversaId: string): Promise<boolean>;
  fechar(): Promise<void>;
}

export interface OpcoesFila {
  redisUrl: string;
  nome: string;
  debounceMs: number;
  /** TTL da trava por conversa; expira sozinha se o worker morrer. */
  travaTtlMs?: number;
}

const chaveTrava = (conversaId: string) => `processando:${conversaId}`;

// Atômico: 1 = adquirida, 2 = mesmo dono (renova o TTL), 0 = outro dono
const LUA_ADQUIRIR = `
if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end
if redis.call('GET', KEYS[1]) == ARGV[1] then redis.call('PEXPIRE', KEYS[1], ARGV[2]) return 2 end
return 0`;

/**
 * Fila BullMQ com debounce por conversa.
 *
 * Os grupos do BullMQ são recurso Pro, então o isolamento por conversa é feito com a
 * deduplicação em modo debounce: o job nasce atrasado (`delay`) e cada nova mensagem da mesma
 * conversa, dentro da janela, SUBSTITUI o job ainda atrasado (`replace`) e estende o TTL da chave
 * de deduplicação (`extend`), reiniciando a contagem. Resultado: um job por conversa, só depois
 * que o paciente para de digitar por `debounceMs`.
 *
 * A trava por conversa (Redis) evita que um segundo job processe a mesma conversa em paralelo.
 *
 * Não usamos `jobId` fixo de propósito: um jobId igual ao de um job ATIVO faria o BullMQ descartar
 * o re-enfileiramento feito pelo POST /internal/mensagens (mensagem órfã), e um job falho
 * retido bloquearia as próximas mensagens da conversa. Sem jobId fixo, mensagens que chegam com o
 * job ativo geram um novo job atrasado, e `POST /internal/mensagens` re-enfileira o que sobrar.
 */
export function criarFila({ redisUrl, nome, debounceMs, travaTtlMs = 120_000 }: OpcoesFila): Fila {
  const conexao = new Redis(redisUrl, { maxRetriesPerRequest: null });
  const fila = new Queue<PayloadJob>(nome, {
    connection: conexao,
    defaultJobOptions: {
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
      removeOnComplete: { age: 3600, count: 500 },
      // Jobs falhos ficam só para inspeção; as mensagens continuam pendentes no banco e são
      // reprocessadas quando a próxima mensagem da conversa chegar.
      removeOnFail: { age: 24 * 3600, count: 500 },
    },
  });
  // Evita derrubar o processo em quedas momentâneas do Redis
  conexao.on('error', () => {});

  return {
    async enfileirar(payload) {
      await fila.add(NOME_JOB, payload, {
        delay: debounceMs,
        ...(debounceMs > 0
          ? {
              deduplication: {
                id: `conversa-${payload.conversaId}`,
                ttl: debounceMs,
                extend: true,
                replace: true,
              },
            }
          : {}),
      });
    },
    async travaAdquirir(conversaId, dono) {
      const r = await conexao.eval(LUA_ADQUIRIR, 1, chaveTrava(conversaId), dono, String(travaTtlMs));
      return r === 1 ? 'adquirida' : r === 2 ? 'renovada' : 'ocupada';
    },
    async travaLiberar(conversaId) {
      await conexao.del(chaveTrava(conversaId));
    },
    async travaAtiva(conversaId) {
      return (await conexao.exists(chaveTrava(conversaId))) === 1;
    },
    async fechar() {
      await fila.close();
      conexao.disconnect();
    },
  };
}
