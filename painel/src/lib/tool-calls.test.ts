import { describe, expect, it } from 'vitest';
import { normalizarToolCalls, resumir } from './tool-calls';

describe('normalizarToolCalls', () => {
  it('lê o formato do agente (nome, entrada, saida, duracao_ms)', () => {
    const r = normalizarToolCalls([
      { nome: 'listar_horarios', entrada: { procedimento: 'Limpeza' }, saida: '{"horarios": [1, 2]}', duracao_ms: 120 },
    ]);
    expect(r).toEqual({
      tipo: 'lista',
      itens: [{ nome: 'listar_horarios', entrada: '{"procedimento":"Limpeza"}', saida: '{"horarios":[1,2]}', duracaoMs: 120 }],
    });
  });

  it('aceita variações de nomes de campo', () => {
    const r = normalizarToolCalls([{ name: 'agendar', input: { a: 1 }, output: 'ok', duracaoMs: 5 }]);
    expect(r.tipo).toBe('lista');
    if (r.tipo === 'lista') expect(r.itens[0]).toMatchObject({ nome: 'agendar', saida: 'ok', duracaoMs: 5 });
  });

  it('interpreta JSON em string', () => {
    expect(normalizarToolCalls('[{"nome":"cancelar"}]').tipo).toBe('lista');
  });

  it('nulo e lista vazia viram "vazio"', () => {
    expect(normalizarToolCalls(null).tipo).toBe('vazio');
    expect(normalizarToolCalls([]).tipo).toBe('vazio');
  });

  it('formato inesperado cai no JSON formatado', () => {
    const r = normalizarToolCalls({ qualquer: 'coisa' });
    expect(r).toEqual({ tipo: 'bruto', json: '{\n  "qualquer": "coisa"\n}' });
    expect(normalizarToolCalls([{ sem_nome: true }]).tipo).toBe('bruto');
    expect(normalizarToolCalls('texto solto').tipo).toBe('bruto');
  });

  it('saída truncada (JSON inválido) é mantida como veio', () => {
    const r = normalizarToolCalls([{ nome: 'x', saida: '{"a": [1, 2' }]);
    if (r.tipo === 'lista') expect(r.itens[0]?.saida).toBe('{"a": [1, 2');
  });
});

describe('resumir', () => {
  it('compacta espaços e corta com reticências', () => {
    expect(resumir('a   b\n c')).toBe('a b c');
    expect(resumir('x'.repeat(50), 10)).toBe(`${'x'.repeat(9)}…`);
  });
});
