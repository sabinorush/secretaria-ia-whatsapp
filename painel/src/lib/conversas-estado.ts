/** Estado puro da tela de Conversas: reduz lista e mensagens a partir de cargas e eventos SSE. */
import type { ConversaResumo, EventoMensagem, Mensagem } from './tipos';

export type EstadoConversas = {
  /** Lista ordenada da mais recente para a mais antiga. */
  conversas: ConversaResumo[];
  /** Mensagens por conversa já carregada (ordem cronológica). */
  mensagens: Record<string, Mensagem[]>;
};

export const estadoInicial: EstadoConversas = { conversas: [], mensagens: {} };

export type Acao =
  | { tipo: 'carga'; conversas: ConversaResumo[] }
  | { tipo: 'mensagens'; conversaId: string; mensagens: Mensagem[] }
  | { tipo: 'conversa'; conversa: ConversaResumo }
  | { tipo: 'mensagem'; evento: EventoMensagem };

const tempo = (c: ConversaResumo) => (c.ultimaMensagemEm ? Date.parse(c.ultimaMensagemEm) : 0);

export function ordenar(conversas: ConversaResumo[]): ConversaResumo[] {
  return [...conversas].sort((a, b) => tempo(b) - tempo(a));
}

function inserirOuSubstituir(lista: ConversaResumo[], c: ConversaResumo): ConversaResumo[] {
  return ordenar([...lista.filter((x) => x.id !== c.id), c]);
}

/** Junta mensagens sem duplicar por id e mantém a ordem cronológica. */
export function mesclarMensagens(atuais: Mensagem[], novas: Mensagem[]): Mensagem[] {
  const porId = new Map<string, Mensagem>();
  for (const m of atuais) porId.set(m.id, m);
  for (const m of novas) porId.set(m.id, m);
  return [...porId.values()].sort((a, b) => Date.parse(a.criadoEm) - Date.parse(b.criadoEm));
}

export function reduzir(estado: EstadoConversas, acao: Acao): EstadoConversas {
  switch (acao.tipo) {
    case 'carga':
      return { ...estado, conversas: ordenar(acao.conversas) };
    case 'mensagens':
      // A carga completa vence, mas não perde mensagem mais nova já recebida por SSE.
      return {
        ...estado,
        mensagens: {
          ...estado.mensagens,
          [acao.conversaId]: mesclarMensagens(acao.mensagens, estado.mensagens[acao.conversaId] ?? []),
        },
      };
    case 'conversa': {
      // Ignora evento mais antigo que o estado atual da conversa (fora de ordem).
      const atual = estado.conversas.find((c) => c.id === acao.conversa.id);
      if (atual && tempo(acao.conversa) < tempo(atual)) return estado;
      return { ...estado, conversas: inserirOuSubstituir(estado.conversas, acao.conversa) };
    }
    case 'mensagem': {
      const { conversaId, mensagem } = acao.evento;
      const existentes = estado.mensagens[conversaId];
      let mensagens = estado.mensagens;
      if (existentes) {
        if (existentes.some((m) => m.id === mensagem.id)) return estado; // evento duplicado
        mensagens = { ...mensagens, [conversaId]: mesclarMensagens(existentes, [mensagem]) };
      }
      // Atualiza o resumo na lista sem esperar o evento "conversa".
      const c = estado.conversas.find((x) => x.id === conversaId);
      if (!c) return mensagens === estado.mensagens ? estado : { ...estado, mensagens };
      if (c.ultimaMensagemEm && Date.parse(mensagem.criadoEm) < Date.parse(c.ultimaMensagemEm)) {
        return { ...estado, mensagens };
      }
      const atualizada: ConversaResumo = {
        ...c,
        ultimaMensagem: { conteudo: mensagem.conteudo, autor: mensagem.autor, criadoEm: mensagem.criadoEm },
        ultimaMensagemEm: mensagem.criadoEm,
        aguardandoHumano: c.modo === 'humano' && mensagem.autor === 'paciente',
      };
      return { conversas: inserirOuSubstituir(estado.conversas, atualizada), mensagens };
    }
  }
}

/** Filtros de modo e busca (no servidor na carga; aqui para eventos ao vivo). */
export function passaFiltro(c: ConversaResumo, modo: '' | 'bot' | 'humano', busca: string): boolean {
  if (modo && c.modo !== modo) return false;
  const termo = busca.trim().toLowerCase();
  if (!termo) return true;
  const digitos = termo.replace(/\D/g, '');
  return (
    (c.paciente.nome ?? '').toLowerCase().includes(termo) ||
    (digitos.length > 0 && c.paciente.telefone.includes(digitos)) ||
    (c.ultimaMensagem?.conteudo ?? '').toLowerCase().includes(termo)
  );
}
