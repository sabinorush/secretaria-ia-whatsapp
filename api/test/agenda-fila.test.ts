import { randomUUID } from 'node:crypto';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { afterAll, describe, expect, it } from 'vitest';
import { criarFilaAgenda } from '../src/fila/fila-agenda.js';
import { GoogleCalendarProvider, type ClienteHttp } from '../src/providers/agenda/GoogleCalendarProvider.js';
import { env } from './ajuda.js';

const nomeFila = `${env.AGENDA_FILA_NOME}-teste-${process.pid}`;

describe('worker da fila de agenda', () => {
  const fila = criarFilaAgenda(env.REDIS_URL, nomeFila);
  const conexao = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const inspecao = new Queue(nomeFila, { connection: conexao });

  afterAll(async () => {
    await inspecao.obliterate({ force: true });
    await inspecao.close();
    await fila.fechar();
    conexao.disconnect();
  });

  it('NÃO engole erro: processador que lança deixa rastro (consulta, tentativa e mensagem) e o job é reagendado', async () => {
    const logs: { obj: Record<string, unknown>; msg: string }[] = [];
    const log = {
      error: (obj: Record<string, unknown>, msg: string) => logs.push({ obj, msg }),
      warn: () => {},
    };
    const consultaId = randomUUID();
    fila.iniciarWorker(async () => {
      throw new Error('Google Agenda (criar) respondeu 403: sem permissão');
    }, log);
    await fila.enfileirar(consultaId);

    const inicio = Date.now();
    while (logs.length === 0 && Date.now() - inicio < 8000) await new Promise((r) => setTimeout(r, 50));

    expect(logs.length).toBeGreaterThanOrEqual(1);
    expect(logs[0]!.obj).toMatchObject({
      consultaId,
      tentativa: 1,
      tentativasMax: 6,
      definitiva: false,
      mensagem: 'Google Agenda (criar) respondeu 403: sem permissão',
    });
    expect(logs[0]!.msg).toContain('nova tentativa');
    // o job continua na fila (atrasado, para o backoff), não foi dado como concluído
    const contagem = await inspecao.getJobCounts('delayed', 'completed');
    expect(contagem.delayed).toBe(1);
    expect(contagem.completed).toBe(0);
  });
});

describe('GoogleCalendarProvider (cliente HTTP falso)', () => {
  const evento = {
    titulo: 'Limpeza - Maria',
    descricao: 'Paciente: Maria',
    inicio: new Date('2026-10-13T09:00:00-03:00'),
    fim: new Date('2026-10-13T09:45:00-03:00'),
    fuso: 'America/Sao_Paulo',
  };

  function comResposta(status: number, data: unknown) {
    const chamadas: { url: string; method: string; data?: unknown }[] = [];
    const cliente: ClienteHttp = {
      request: async (o) => {
        chamadas.push({ url: o.url, method: o.method, data: o.data });
        return { status, data };
      },
    };
    return { provider: new GoogleCalendarProvider('nao-usado.json', cliente), chamadas };
  }

  it('cria o evento com horário e fuso da clínica e devolve o id', async () => {
    const { provider, chamadas } = comResposta(200, { id: 'abc123' });
    expect(await provider.criarEvento('cal@group.calendar.google.com', evento)).toBe('abc123');
    expect(chamadas[0]).toMatchObject({ method: 'POST' });
    expect(chamadas[0]!.url).toContain('/calendars/cal%40group.calendar.google.com/events');
    expect(chamadas[0]!.data).toMatchObject({
      summary: 'Limpeza - Maria',
      start: { dateTime: '2026-10-13T09:00:00-03:00', timeZone: 'America/Sao_Paulo' },
      end: { dateTime: '2026-10-13T09:45:00-03:00', timeZone: 'America/Sao_Paulo' },
    });
  });

  it('propaga o status e a mensagem do Google (sem engolir) em criar e mover', async () => {
    const erro = { error: { message: 'Forbidden' } };
    await expect(comResposta(403, erro).provider.criarEvento('c', evento)).rejects.toThrow(/criar\) respondeu 403: Forbidden/);
    await expect(comResposta(404, erro).provider.moverEvento('c', 'e', evento)).rejects.toThrow(/mover\) respondeu 404/);
  });

  it('remover trata 404/410 como sucesso, mas não 500', async () => {
    await expect(comResposta(404, {}).provider.removerEvento('c', 'e')).resolves.toBeUndefined();
    await expect(comResposta(410, {}).provider.removerEvento('c', 'e')).resolves.toBeUndefined();
    await expect(comResposta(500, {}).provider.removerEvento('c', 'e')).rejects.toThrow(/500/);
  });
});
