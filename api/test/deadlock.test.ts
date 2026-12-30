import { describe, expect, it } from 'vitest';
import { comRetentativaDeDeadlock } from '../src/servicos/consultas.js';

const deadlock = () => Object.assign(new Error('deadlock detected'), { cause: { code: '40P01' } });

describe('comRetentativaDeDeadlock', () => {
  it('refaz a transação quando o Postgres aborta por deadlock (40P01), até 3 tentativas', async () => {
    let chamadas = 0;
    const r = await comRetentativaDeDeadlock(async () => {
      if (++chamadas < 3) throw deadlock();
      return 'ok';
    });
    expect([r, chamadas]).toEqual(['ok', 3]);

    let n = 0;
    await expect(
      comRetentativaDeDeadlock(async () => {
        n++;
        throw deadlock();
      }),
    ).rejects.toThrow(/deadlock/);
    expect(n).toBe(3);
  });

  it('outros erros (inclusive a violação 23P01 que vira 409) propagam sem repetir', async () => {
    let n = 0;
    await expect(
      comRetentativaDeDeadlock(async () => {
        n++;
        throw Object.assign(new Error('exclusao'), { code: '23P01' });
      }),
    ).rejects.toThrow('exclusao');
    expect(n).toBe(1);
  });
});
