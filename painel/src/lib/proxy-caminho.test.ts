import { describe, expect, it } from 'vitest';
import { caminhoPermitido, origemPermitida } from './proxy-caminho';

describe('caminhoPermitido: o que passa', () => {
  it.each([
    ['/painel/login', '/painel/login'],
    ['/painel/eventos', '/painel/eventos'],
    ['/painel/conversas/abc-123/mensagens', '/painel/conversas/abc-123/mensagens'],
    ['/simulador/mensagens', '/simulador/mensagens'],
    ['/simulador/conversas/5511999990001/mensagens', '/simulador/conversas/5511999990001/mensagens'],
  ])('%s', (entrada, saida) => {
    expect(caminhoPermitido(entrada)).toBe(saida);
  });

  it('segmento com codificação legítima é recodificado, não reaberto', () => {
    expect(caminhoPermitido('/painel/conhecimento/a%20b')).toBe('/painel/conhecimento/a%20b');
  });
});

describe('caminhoPermitido: o que não passa', () => {
  it.each([
    '/internal/conversas/x/pendentes',
    '/docs',
    '/docs/json',
    '/health',
    '/webhook',
    '/simulador', // página HTML da API
    '/simulador/conversas', // sem telefone
    '/simulador/conversas/5511/outra',
    '/simulador/mensagens/extra',
    '/painel', // sem sub-rota
    '/',
    '',
  ])('%s', (c) => {
    expect(caminhoPermitido(c)).toBeNull();
  });

  it.each([
    '/painel/../internal/x',
    '/painel/%2e%2e/internal/x',
    '/painel/%2E%2E/internal/x',
    '/painel/..%2finternal/x',
    '/painel/%2e%2e%2finternal',
    '/painel/a%2fb',
    '/painel/a%5cb',
    '/painel/a\\b',
    '/painel//login',
    '/painel/./login',
    '/painel/%252e%252e/x', // dupla codificação
    '/painel/%00',
    '/painel/%zz',
    '//painel/login',
    '/PAINEL/login',
    '/Painel/login',
    '/Simulador/mensagens',
    '/simulador/Mensagens',
    '/internal/../painel/login',
    '/painel/login/..',
  ])('contorno %s', (c) => {
    expect(caminhoPermitido(c)).toBeNull();
  });
});

describe('origemPermitida (CSRF)', () => {
  it('GET sempre passa', () => {
    expect(origemPermitida('GET', 'https://evil.com', 'painel.exemplo.com')).toBe(true);
  });
  it('POST sem Origin passa; com Origin igual ao host passa; de outro site não', () => {
    expect(origemPermitida('POST', null, 'painel.exemplo.com')).toBe(true);
    expect(origemPermitida('POST', 'https://painel.exemplo.com', 'painel.exemplo.com')).toBe(true);
    expect(origemPermitida('POST', 'https://evil.com', 'painel.exemplo.com')).toBe(false);
    expect(origemPermitida('DELETE', 'null', 'painel.exemplo.com')).toBe(false);
  });
});
