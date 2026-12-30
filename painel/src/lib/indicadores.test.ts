import { describe, expect, it } from 'vitest';
import {
  botoesHabilitados, contarSemResposta, formatarPeriodo, formatarTaxa, prepararSerie, resumoEnvio, ROTULO_SITUACAO, textoSemResposta,
} from './indicadores';
import { rotuloMotivo } from './formatar';

describe('formatarTaxa', () => {
  it('formata 0..1 em porcentagem', () => {
    expect(formatarTaxa(0.734)).toBe('73%');
    expect(formatarTaxa(1)).toBe('100%');
    expect(formatarTaxa(0)).toBe('0%');
  });
  it('nulo, indefinido e NaN viram "sem dados"', () => {
    expect(formatarTaxa(null)).toBe('sem dados');
    expect(formatarTaxa(undefined)).toBe('sem dados');
    expect(formatarTaxa(Number.NaN)).toBe('sem dados');
  });
});

describe('formatarPeriodo', () => {
  it('mostra dd/mm a dd/mm e a quantidade de dias', () => {
    expect(formatarPeriodo({ inicio: '2026-09-11', fim: '2026-10-10', dias: 30 })).toBe('11/09 a 10/10 (30 dias)');
  });
});

describe('prepararSerie', () => {
  it('normaliza alturas pelo maior valor', () => {
    const s = prepararSerie([{ data: '2026-10-01', criados: 2 }, { data: '2026-10-02', criados: 4 }, { data: '2026-10-03', criados: 0 }]);
    expect(s.barras.map((b) => b.altura)).toEqual([0.5, 1, 0]);
    expect(s.total).toBe(6);
    expect(s.maximo).toBe(4);
    expect(s.vazio).toBe(false);
  });
  it('período todo zerado: vazio, sem NaN', () => {
    const s = prepararSerie([{ data: '2026-10-01', criados: 0 }, { data: '2026-10-02', criados: 0 }]);
    expect(s.vazio).toBe(true);
    expect(s.barras.every((b) => b.altura === 0)).toBe(true);
  });
  it('lista vazia não quebra', () => {
    expect(prepararSerie([])).toEqual({ barras: [], maximo: 0, total: 0, vazio: true });
  });
});

describe('rótulos', () => {
  it('situação de confirmação e motivo de transferência em português', () => {
    expect(ROTULO_SITUACAO.sem_resposta).toBe('Sem resposta');
    expect(ROTULO_SITUACAO.remarcacao_pedida).toBe('Pediu para remarcar');
    expect(rotuloMotivo('urgencia')).toBe('Urgência');
    expect(rotuloMotivo('assumida_painel')).toBe('Assumida pela recepção');
    expect(rotuloMotivo('algo_novo')).toBe('algo novo');
  });
  it('conta consultas sem resposta ignorando canceladas', () => {
    const c = [
      { status: 'agendada', confirmacao: { situacao: 'sem_resposta' as const } },
      { status: 'cancelada', confirmacao: { situacao: 'sem_resposta' as const } },
      { status: 'agendada', confirmacao: { situacao: 'aguardando' as const } },
      { status: 'agendada' },
    ];
    expect(contarSemResposta(c)).toBe(1);
    expect(textoSemResposta(0)).toBe('Nenhuma consulta sem resposta');
    expect(textoSemResposta(1)).toBe('1 consulta sem resposta');
    expect(textoSemResposta(3)).toBe('3 consultas sem resposta');
  });
  it('resumo do envio', () => {
    expect(resumoEnvio({ enviadas: 1, ignoradas: 0, falhas: 2 })).toBe('1 enviada, 0 ignoradas, 2 falhas.');
  });
});

describe('botoesHabilitados (simulador)', () => {
  it('habilitado enquanto não há mensagem do paciente depois', () => {
    expect(botoesHabilitados([{ autor: 'paciente' }, { autor: 'bot' }], 1)).toBe(true);
  });
  it('desabilitado depois que o paciente respondeu', () => {
    const l = [{ autor: 'bot' }, { autor: 'paciente' }, { autor: 'bot' }];
    expect(botoesHabilitados(l, 0)).toBe(false);
    expect(botoesHabilitados(l, 2)).toBe(true);
  });
  it('resposta da recepção não conta como resposta do paciente', () => {
    expect(botoesHabilitados([{ autor: 'bot' }, { autor: 'humano' }], 0)).toBe(true);
  });
});
