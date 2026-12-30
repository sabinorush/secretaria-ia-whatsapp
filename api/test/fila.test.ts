import { randomUUID } from 'node:crypto';
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { criarFila, NOME_JOB } from '../src/fila/fila.js';
import { env } from './ajuda.js';

// Fila própria de teste (nunca "conversas": o worker real pode estar consumindo essa).
const nome = `${env.FILA_NOME}-fila`;
const debounceMs = 400;
const conexao = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
const inspecao = new Queue(nome, { connection: conexao });
const fila = criarFila({ redisUrl: env.REDIS_URL, nome, debounceMs });

beforeAll(async () => {
  await inspecao.obliterate({ force: true });
});
afterAll(async () => {
  await inspecao.obliterate({ force: true });
  await inspecao.close();
  await fila.fechar();
  conexao.disconnect();
});

const espera = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('fila com debounce por conversa', () => {
  it('três mensagens rápidas geram um único job, que só vence depois da última', async () => {
    const payload = { conversaId: randomUUID(), clinicaId: randomUUID() };
    for (let i = 0; i < 3; i++) {
      await fila.enfileirar(payload);
      await espera(150);
    }
    const jobs = await inspecao.getJobs(['delayed', 'waiting', 'active']);
    const doConv = jobs.filter((j) => j.data.conversaId === payload.conversaId);
    expect(doConv).toHaveLength(1);
    expect(doConv[0]!.name).toBe(NOME_JOB);
    expect(doConv[0]!.data).toEqual(payload);
    // a janela foi reiniciada: ainda falta mais que o tempo desde a primeira adição
    const restante = doConv[0]!.timestamp + doConv[0]!.delay - Date.now();
    expect(restante).toBeGreaterThan(debounceMs - 300 - 150);
    await doConv[0]!.remove();
  });

  it('conversas diferentes têm jobs independentes', async () => {
    const a = { conversaId: randomUUID(), clinicaId: randomUUID() };
    const b = { conversaId: randomUUID(), clinicaId: randomUUID() };
    await fila.enfileirar(a);
    await fila.enfileirar(b);
    const jobs = await inspecao.getJobs(['delayed']);
    const ids = jobs.map((j) => j.data.conversaId);
    expect(ids).toContain(a.conversaId);
    expect(ids).toContain(b.conversaId);
    await Promise.all(jobs.map((j) => j.remove()));
  });

  it('mensagem durante o job ativo gera um novo job (não fica órfã) que roda depois do primeiro', async () => {
    const payload = { conversaId: randomUUID(), clinicaId: randomUUID() };
    const ordem: string[] = [];
    let liberar!: () => void;
    const travado = new Promise<void>((r) => (liberar = r));
    const worker = new Worker(
      nome,
      async (job) => {
        if (job.data.conversaId !== payload.conversaId) return;
        ordem.push(`inicio-${ordem.length}`);
        if (ordem.length === 1) await travado;
        ordem.push('fim');
      },
      { connection: new Redis(env.REDIS_URL, { maxRetriesPerRequest: null }) },
    );
    try {
      await fila.enfileirar(payload);
      await espera(debounceMs + 600);
      expect((await inspecao.getJobs(['active'])).some((j) => j.data.conversaId === payload.conversaId)).toBe(true);

      // chega mensagem (ou re-enfileiramento do POST /internal/mensagens) com o job ativo
      await fila.enfileirar(payload);
      const delayed = await inspecao.getJobs(['delayed']);
      expect(delayed.filter((j) => j.data.conversaId === payload.conversaId)).toHaveLength(1);

      liberar();
      await espera(debounceMs + 800);
      expect(ordem).toEqual(['inicio-0', 'fim', 'inicio-2', 'fim']);
    } finally {
      await worker.close();
    }
  });
});

describe('trava por conversa no Redis', () => {
  it('adquire, renova para o mesmo dono, bloqueia outro, libera e expira por TTL', async () => {
    const curta = criarFila({ redisUrl: env.REDIS_URL, nome, debounceMs, travaTtlMs: 300 });
    const id = randomUUID();
    try {
      expect(await curta.travaAdquirir(id, 'a')).toBe('adquirida');
      expect(await curta.travaAdquirir(id, 'a')).toBe('renovada');
      expect(await curta.travaAdquirir(id, 'b')).toBe('ocupada');
      expect(await curta.travaAtiva(id)).toBe(true);
      await curta.travaLiberar(id);
      expect(await curta.travaAtiva(id)).toBe(false);
      expect(await curta.travaAdquirir(id, 'b')).toBe('adquirida');
      await espera(450); // worker "morreu": a trava expira sozinha
      expect(await curta.travaAtiva(id)).toBe(false);
    } finally {
      await curta.travaLiberar(id);
      await curta.fechar();
    }
  });
});
