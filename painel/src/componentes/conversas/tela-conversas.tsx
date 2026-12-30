'use client';

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { MessageSquare } from 'lucide-react';
import { api, mensagemDeErro } from '@/lib/api';
import { estadoInicial, passaFiltro, reduzir } from '@/lib/conversas-estado';
import type { ConversaResumo, Mensagem } from '@/lib/tipos';
import { useEventos } from '@/lib/use-eventos';
import { Erro, Vazio } from '../estados';
import { Chat } from './chat';
import { ListaConversas } from './lista';

type Modo = '' | 'bot' | 'humano';

export function TelaConversas() {
  const [estado, despachar] = useReducer(reduzir, estadoInicial);
  const [modo, setModo] = useState<Modo>('');
  const [busca, setBusca] = useState('');
  const [buscaAplicada, setBuscaAplicada] = useState('');
  const [carregando, setCarregando] = useState(true);
  const [erroLista, setErroLista] = useState<string | null>(null);
  const [selecionadaId, setSelecionadaId] = useState<string | null>(null);
  const [erroChat, setErroChat] = useState<string | null>(null);
  const [acaoEmAndamento, setAcaoEmAndamento] = useState(false);
  const [erroAcao, setErroAcao] = useState<string | null>(null);
  // Conversa aberta que não está na lista filtrada (ex.: aberta e depois mudou de modo com filtro ativo)
  const [conversaAberta, setConversaAberta] = useState<ConversaResumo | null>(null);
  const [idsDaCarga, setIdsDaCarga] = useState<Set<string>>(() => new Set());

  const filtros = useRef({ modo, busca: buscaAplicada, selecionadaId });
  useEffect(() => {
    filtros.current = { modo, busca: buscaAplicada, selecionadaId };
  });

  // Debounce da busca
  useEffect(() => {
    const t = setTimeout(() => setBuscaAplicada(busca), 300);
    return () => clearTimeout(t);
  }, [busca]);

  const carregarLista = useCallback(async () => {
    const { modo: m, busca: b } = filtros.current;
    const qs = new URLSearchParams();
    if (m) qs.set('modo', m);
    if (b.trim()) qs.set('busca', b.trim());
    try {
      const r = await api<{ conversas: ConversaResumo[] }>(`/painel/conversas${qs.size ? `?${qs}` : ''}`);
      setIdsDaCarga(new Set(r.conversas.map((c) => c.id)));
      despachar({ tipo: 'carga', conversas: r.conversas });
      setErroLista(null);
    } catch (e) {
      setErroLista(mensagemDeErro(e, 'Não foi possível carregar as conversas.'));
    } finally {
      setCarregando(false);
    }
  }, []);

  const carregarConversa = useCallback(async (id: string) => {
    try {
      const r = await api<{ conversa: ConversaResumo; mensagens: Mensagem[] }>(`/painel/conversas/${id}`);
      if (filtros.current.selecionadaId !== id) return;
      despachar({ tipo: 'mensagens', conversaId: id, mensagens: r.mensagens });
      despachar({ tipo: 'conversa', conversa: r.conversa });
      setConversaAberta(r.conversa);
      setErroChat(null);
    } catch (e) {
      if (filtros.current.selecionadaId === id) setErroChat(mensagemDeErro(e, 'Não foi possível carregar a conversa.'));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void carregarLista();
  }, [modo, buscaAplicada, carregarLista]);

  useEffect(() => {
    if (!selecionadaId) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setErroChat(null);
    setErroAcao(null);
    void carregarConversa(selecionadaId);
  }, [selecionadaId, carregarConversa]);

  const ligacao = useEventos({
    aoMensagem: (e) => despachar({ tipo: 'mensagem', evento: e }),
    aoConversa: (e) => {
      despachar({ tipo: 'conversa', conversa: e.conversa });
      if (e.conversa.id === filtros.current.selecionadaId) setConversaAberta(e.conversa);
    },
    aoReconectar: () => {
      void carregarLista();
      const id = filtros.current.selecionadaId;
      if (id) void carregarConversa(id);
    },
  });

  const visiveis = useMemo(
    () => estado.conversas.filter((c) => passaFiltro(c, modo, '') && (!buscaAplicada.trim() || idsDaCarga.has(c.id) || passaFiltro(c, modo, buscaAplicada))),
    [estado.conversas, modo, buscaAplicada, idsDaCarga],
  );

  const atual: ConversaResumo | null = selecionadaId
    ? (estado.conversas.find((c) => c.id === selecionadaId) ?? (conversaAberta?.id === selecionadaId ? conversaAberta : null))
    : null;
  const mensagens = selecionadaId ? (estado.mensagens[selecionadaId] ?? null) : null;

  async function mudarModo(acao: 'assumir' | 'devolver') {
    if (!atual) return;
    setAcaoEmAndamento(true);
    setErroAcao(null);
    try {
      const r = await api<{ conversa: ConversaResumo }>(`/painel/conversas/${atual.id}/${acao}`, { metodo: 'POST' });
      despachar({ tipo: 'conversa', conversa: r.conversa });
      setConversaAberta(r.conversa);
    } catch (e) {
      setErroAcao(mensagemDeErro(e, 'Não foi possível alterar o modo da conversa.'));
    } finally {
      setAcaoEmAndamento(false);
    }
  }

  async function enviar(texto: string): Promise<string | null> {
    if (!atual) return 'Nenhuma conversa selecionada.';
    try {
      const r = await api<{ mensagem: Mensagem }>(`/painel/conversas/${atual.id}/mensagens`, { corpo: { conteudo: texto } });
      despachar({ tipo: 'mensagem', evento: { conversaId: atual.id, mensagem: r.mensagem } });
      return null;
    } catch (e) {
      // Estado local pode estar defasado (modo/janela): recarrega para refletir a realidade.
      void carregarConversa(atual.id);
      return mensagemDeErro(e, 'Não foi possível enviar a mensagem.');
    }
  }

  return (
    <div className="relative grid h-full min-h-0 grid-cols-[minmax(0,1fr)] md:grid-cols-[22rem_minmax(0,1fr)]">
      <div className={`${selecionadaId ? 'hidden md:block' : ''} min-h-0 border-slate-200 md:border-r`}>
        <ListaConversas
          conversas={visiveis}
          ligacao={ligacao}
          selecionadaId={selecionadaId}
          carregando={carregando}
          erro={erroLista}
          modo={modo}
          busca={busca}
          aoMudarModo={setModo}
          aoMudarBusca={setBusca}
          aoSelecionar={setSelecionadaId}
          aoTentarDeNovo={() => {
            setCarregando(true);
            void carregarLista();
          }}
        />
      </div>
      <div className={`${selecionadaId ? '' : 'hidden md:block'} min-h-0`}>
        {atual ? (
          <Chat
            key={atual.id}
            conversa={atual}
            mensagens={mensagens}
            erro={erroChat}
            acaoEmAndamento={acaoEmAndamento}
            erroAcao={erroAcao}
            aoVoltar={() => setSelecionadaId(null)}
            aoAssumir={() => void mudarModo('assumir')}
            aoDevolver={() => void mudarModo('devolver')}
            aoEnviar={enviar}
            aoTentarDeNovo={() => selecionadaId && void carregarConversa(selecionadaId)}
          />
        ) : erroChat ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 bg-slate-50">
            <Erro texto={erroChat} aoTentarDeNovo={() => selecionadaId && void carregarConversa(selecionadaId)} />
            <button type="button" onClick={() => setSelecionadaId(null)} className="text-sm text-slate-600 underline md:hidden">
              Voltar para a lista
            </button>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center bg-slate-50">
            <Vazio
              icone={<MessageSquare className="h-8 w-8" aria-hidden="true" />}
              titulo={selecionadaId ? 'Carregando conversa…' : 'Selecione uma conversa'}
              texto={selecionadaId ? undefined : 'Escolha uma conversa à esquerda para ver as mensagens e o que a secretária IA fez.'}
            />
          </div>
        )}
      </div>
    </div>
  );
}
