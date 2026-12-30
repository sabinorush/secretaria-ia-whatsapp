import { describe, expect, it } from 'vitest';
import { estadoInicial, passaFiltro, reduzir, type EstadoConversas } from './conversas-estado';
import type { ConversaResumo, Mensagem } from './tipos';

function conversa(id: string, em: string | null, extra: Partial<ConversaResumo> = {}): ConversaResumo {
  return {
    id,
    modo: 'bot',
    provider: 'simulador',
    paciente: { id: `p-${id}`, nome: `Paciente ${id}`, telefone: '5511999990001' },
    ultimaMensagem: em ? { conteudo: 'oi', autor: 'paciente', criadoEm: em } : null,
    ultimaMensagemEm: em,
    aguardandoHumano: false,
    janelaAberta: true,
    handoff: null,
    ...extra,
  };
}

function msg(id: string, criadoEm: string, autor: Mensagem['autor'] = 'paciente'): Mensagem {
  return { id, autor, conteudo: `msg ${id}`, criadoEm, toolCalls: null };
}

const T1 = '2026-10-10T10:00:00.000Z';
const T2 = '2026-10-10T10:05:00.000Z';
const T3 = '2026-10-10T10:10:00.000Z';

describe('reduzir (eventos SSE)', () => {
  it('ordena a carga da mais recente para a mais antiga', () => {
    const e = reduzir(estadoInicial, { tipo: 'carga', conversas: [conversa('a', T1), conversa('b', T3), conversa('c', T2)] });
    expect(e.conversas.map((c) => c.id)).toEqual(['b', 'c', 'a']);
  });

  it('conversa nova entra no topo', () => {
    let e = reduzir(estadoInicial, { tipo: 'carga', conversas: [conversa('a', T1)] });
    e = reduzir(e, { tipo: 'conversa', conversa: conversa('n', T3) });
    expect(e.conversas.map((c) => c.id)).toEqual(['n', 'a']);
  });

  it('mensagem nova reordena a lista, atualiza o resumo e anexa ao chat aberto', () => {
    let e: EstadoConversas = reduzir(estadoInicial, { tipo: 'carga', conversas: [conversa('a', T1), conversa('b', T2)] });
    e = reduzir(e, { tipo: 'mensagens', conversaId: 'a', mensagens: [msg('1', T1)] });
    e = reduzir(e, { tipo: 'mensagem', evento: { conversaId: 'a', mensagem: msg('2', T3) } });
    expect(e.conversas.map((c) => c.id)).toEqual(['a', 'b']);
    expect(e.conversas[0]?.ultimaMensagem?.conteudo).toBe('msg 2');
    expect(e.mensagens.a?.map((m) => m.id)).toEqual(['1', '2']);
  });

  it('evento duplicado não altera o estado', () => {
    let e = reduzir(estadoInicial, { tipo: 'carga', conversas: [conversa('a', T1)] });
    e = reduzir(e, { tipo: 'mensagens', conversaId: 'a', mensagens: [msg('1', T1)] });
    const antes = reduzir(e, { tipo: 'mensagem', evento: { conversaId: 'a', mensagem: msg('2', T2) } });
    const depois = reduzir(antes, { tipo: 'mensagem', evento: { conversaId: 'a', mensagem: msg('2', T2) } });
    expect(depois).toBe(antes);
    expect(depois.mensagens.a).toHaveLength(2);
  });

  it('troca de modo e handoff chegam pelo evento de conversa', () => {
    let e = reduzir(estadoInicial, { tipo: 'carga', conversas: [conversa('a', T1)] });
    e = reduzir(e, {
      tipo: 'conversa',
      conversa: conversa('a', T1, {
        modo: 'humano',
        aguardandoHumano: true,
        handoff: { origem: 'bot', motivo: 'urgencia', resumo: 'dor forte', em: T1 },
      }),
    });
    expect(e.conversas).toHaveLength(1);
    expect(e.conversas[0]?.modo).toBe('humano');
    expect(e.conversas[0]?.handoff?.motivo).toBe('urgencia');
  });

  it('mensagem de paciente em conversa humana marca aguardandoHumano; resposta da recepção desmarca', () => {
    let e = reduzir(estadoInicial, { tipo: 'carga', conversas: [conversa('a', T1, { modo: 'humano' })] });
    e = reduzir(e, { tipo: 'mensagem', evento: { conversaId: 'a', mensagem: msg('1', T2, 'paciente') } });
    expect(e.conversas[0]?.aguardandoHumano).toBe(true);
    e = reduzir(e, { tipo: 'mensagem', evento: { conversaId: 'a', mensagem: msg('2', T3, 'humano') } });
    expect(e.conversas[0]?.aguardandoHumano).toBe(false);
  });

  it('evento de conversa mais antigo que o estado é ignorado', () => {
    const e = reduzir(estadoInicial, { tipo: 'carga', conversas: [conversa('a', T3)] });
    const r = reduzir(e, { tipo: 'conversa', conversa: conversa('a', T1, { modo: 'humano' }) });
    expect(r).toBe(e);
  });

  it('recarga ao reconectar não perde mensagem mais nova recebida por SSE', () => {
    let e = reduzir(estadoInicial, { tipo: 'carga', conversas: [conversa('a', T1)] });
    e = reduzir(e, { tipo: 'mensagens', conversaId: 'a', mensagens: [msg('1', T1)] });
    e = reduzir(e, { tipo: 'mensagem', evento: { conversaId: 'a', mensagem: msg('3', T3) } });
    e = reduzir(e, { tipo: 'mensagens', conversaId: 'a', mensagens: [msg('1', T1), msg('2', T2)] });
    expect(e.mensagens.a?.map((m) => m.id)).toEqual(['1', '2', '3']);
  });

  it('mensagem de conversa fora da lista não quebra', () => {
    const e = reduzir(estadoInicial, { tipo: 'mensagem', evento: { conversaId: 'x', mensagem: msg('1', T1) } });
    expect(e.conversas).toHaveLength(0);
  });
});

describe('passaFiltro', () => {
  it('filtra por modo e por nome/telefone', () => {
    const c = conversa('a', T1, { modo: 'humano' });
    expect(passaFiltro(c, 'bot', '')).toBe(false);
    expect(passaFiltro(c, 'humano', 'paciente a')).toBe(true);
    expect(passaFiltro(c, '', '9999')).toBe(true);
    expect(passaFiltro(c, '', 'zzz')).toBe(false);
  });
});
