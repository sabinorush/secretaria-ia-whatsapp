import { describe, expect, it } from 'vitest';
import { construirApp } from '../src/app.js';
import { carregarConfig } from '../src/config.js';
import type { Db } from '../src/db/conexao.js';
import type { Fila } from '../src/fila/fila.js';

const fila: Fila = {
  enfileirar: async () => {},
  travaAdquirir: async () => 'adquirida',
  travaLiberar: async () => {},
  travaAtiva: async () => false,
  fechar: async () => {},
};

const env = carregarConfig({
  DATABASE_URL: 'postgres://x',
  REDIS_URL: 'redis://x',
  INTERNAL_TOKEN: 'token-de-teste',
} as NodeJS.ProcessEnv);

describe('GET /health', () => {
  it('retorna 200 quando o banco responde', async () => {
    const db = { execute: async () => [{ '?column?': 1 }] } as unknown as Db;
    const app = await construirApp({ env, db, fila });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok', banco: 'ok' });
  });

  it('retorna 503 quando o banco falha', async () => {
    const db = { execute: async () => { throw new Error('sem conexão'); } } as unknown as Db;
    const app = await construirApp({ env, db, fila });
    const res = await app.inject({ method: 'GET', url: '/health' });
    expect(res.statusCode).toBe(503);
    expect(res.json()).toEqual({ status: 'erro', banco: 'indisponivel' });
  });

  it('expõe o OpenAPI em /docs/json', async () => {
    const db = {} as Db;
    const app = await construirApp({ env, db, fila });
    const res = await app.inject({ method: 'GET', url: '/docs/json' });
    expect(res.statusCode).toBe(200);
    expect(res.json().paths['/health']).toBeDefined();
  });
});
