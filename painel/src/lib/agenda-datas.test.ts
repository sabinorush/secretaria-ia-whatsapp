import { describe, expect, it } from 'vitest';
import { diaNoFuso, diasDaSemana, formatarHora, hojeNoFuso, inicioDaSemana, somarDias } from './agenda-datas';

const SP = 'America/Sao_Paulo';

describe('fuso da clínica', () => {
  it('converte UTC para o horário de São Paulo (UTC-3)', () => {
    expect(formatarHora('2026-10-13T12:00:00.000Z', SP)).toBe('09:00');
    expect(formatarHora('2026-10-13T09:00:00-03:00', SP)).toBe('09:00');
  });

  it('não usa o fuso da máquina: o mesmo instante muda de hora conforme o fuso informado', () => {
    expect(formatarHora('2026-10-13T12:00:00.000Z', 'Asia/Tokyo')).toBe('21:00');
    expect(formatarHora('2026-10-13T12:00:00.000Z', 'UTC')).toBe('12:00');
  });

  it('o dia pode mudar entre UTC e a clínica (02:00Z ainda é o dia anterior em SP)', () => {
    expect(diaNoFuso('2026-10-14T02:00:00.000Z', SP)).toBe('2026-10-13');
    expect(diaNoFuso('2026-10-14T02:00:00.000Z', 'UTC')).toBe('2026-10-14');
  });

  it('hoje no fuso da clínica', () => {
    expect(hojeNoFuso(SP, new Date('2026-10-14T01:30:00.000Z'))).toBe('2026-10-13');
  });

  it('meia-noite é 00:00 (ciclo h23)', () => {
    expect(formatarHora('2026-10-13T03:00:00.000Z', SP)).toBe('00:00');
  });
});

describe('semana', () => {
  it('começa na segunda-feira', () => {
    expect(inicioDaSemana('2026-10-10')).toBe('2026-10-05'); // sábado
    expect(inicioDaSemana('2026-10-11')).toBe('2026-10-05'); // domingo
    expect(inicioDaSemana('2026-10-05')).toBe('2026-10-05'); // segunda
  });

  it('gera 7 dias e soma dias atravessando mês e ano', () => {
    expect(diasDaSemana('2026-12-28')).toEqual([
      '2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03',
    ]);
    expect(somarDias('2026-03-01', -1)).toBe('2026-02-28');
  });
});
