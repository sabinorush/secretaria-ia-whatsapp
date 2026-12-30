'use client';

import { Search, MessageSquareOff } from 'lucide-react';
import type { ConversaResumo } from '@/lib/tipos';
import { horarioCurto, iniciais, nomeOuTelefone } from '@/lib/formatar';
import { Carregando, Erro, Vazio } from '../estados';
import type { EstadoLigacao } from '@/lib/use-eventos';
import { IndicadorLigacao, SeloAguardando, SeloModo } from './selos';

type Props = {
  conversas: ConversaResumo[];
  ligacao: EstadoLigacao;
  selecionadaId: string | null;
  carregando: boolean;
  erro: string | null;
  modo: '' | 'bot' | 'humano';
  busca: string;
  aoMudarModo: (m: '' | 'bot' | 'humano') => void;
  aoMudarBusca: (b: string) => void;
  aoSelecionar: (id: string) => void;
  aoTentarDeNovo: () => void;
};

const FILTROS: { valor: '' | 'bot' | 'humano'; rotulo: string }[] = [
  { valor: '', rotulo: 'Todas' },
  { valor: 'humano', rotulo: 'Humano' },
  { valor: 'bot', rotulo: 'Bot' },
];

export function ListaConversas(p: Props) {
  const aguardando = p.conversas.filter((c) => c.aguardandoHumano).length;
  return (
    <section aria-label="Lista de conversas" className="flex h-full min-h-0 flex-col bg-white">
      <div className="space-y-3 border-b border-slate-200 p-3">
        <div className="flex items-center justify-between">
          <h1 className="text-base font-semibold">Conversas</h1>
          <div className="flex items-center gap-2">
            {aguardando > 0 && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-900">
                {aguardando} aguardando
              </span>
            )}
            <IndicadorLigacao estado={p.ligacao} />
          </div>
        </div>
        <div className="relative">
          <label htmlFor="busca-conversas" className="sr-only">Buscar conversas</label>
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-4 w-4 text-slate-400" aria-hidden="true" />
          <input
            id="busca-conversas"
            type="search"
            value={p.busca}
            onChange={(e) => p.aoMudarBusca(e.target.value)}
            placeholder="Buscar por nome ou telefone"
            className="w-full rounded-lg border border-slate-300 py-2 pl-8 pr-3 text-sm"
          />
        </div>
        <div role="group" aria-label="Filtrar por modo" className="flex gap-1 rounded-lg bg-slate-100 p-1">
          {FILTROS.map((f) => (
            <button
              key={f.valor}
              type="button"
              aria-pressed={p.modo === f.valor}
              onClick={() => p.aoMudarModo(f.valor)}
              className={`flex-1 rounded-md px-2 py-1 text-xs font-medium ${
                p.modo === f.valor ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {f.rotulo}
            </button>
          ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {p.erro ? (
          <Erro texto={p.erro} aoTentarDeNovo={p.aoTentarDeNovo} />
        ) : p.carregando && p.conversas.length === 0 ? (
          <Carregando texto="Carregando conversas…" />
        ) : p.conversas.length === 0 ? (
          <Vazio
            icone={<MessageSquareOff className="h-6 w-6" aria-hidden="true" />}
            titulo={p.busca || p.modo ? 'Nenhuma conversa encontrada' : 'Nenhuma conversa ainda'}
            texto={
              p.busca || p.modo
                ? 'Ajuste a busca ou o filtro.'
                : 'Quando um paciente escrever, a conversa aparece aqui. Use o Simulador para testar.'
            }
          />
        ) : (
          <ul>
            {p.conversas.map((c) => {
              const nome = nomeOuTelefone(c.paciente);
              const ativa = c.id === p.selecionadaId;
              return (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => p.aoSelecionar(c.id)}
                    aria-current={ativa ? 'true' : undefined}
                    className={`flex w-full gap-3 border-b border-slate-100 px-3 py-3 text-left hover:bg-slate-50 ${
                      c.aguardandoHumano ? 'border-l-4 border-l-amber-500 bg-amber-50 hover:bg-amber-100/70' : 'border-l-4 border-l-transparent'
                    } ${ativa ? 'bg-marca-50 hover:bg-marca-50' : ''}`}
                  >
                    <span
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-slate-200 text-sm font-semibold text-slate-700"
                      aria-hidden="true"
                    >
                      {iniciais(c.paciente.nome ?? '#')}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span className={`truncate text-sm ${c.aguardandoHumano ? 'font-bold' : 'font-semibold'}`}>{nome}</span>
                        <span className="shrink-0 text-xs text-slate-500">{horarioCurto(c.ultimaMensagemEm)}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-sm text-slate-600">
                        {c.ultimaMensagem
                          ? `${c.ultimaMensagem.autor === 'paciente' ? '' : c.ultimaMensagem.autor === 'bot' ? 'Bot: ' : 'Você: '}${c.ultimaMensagem.conteudo}`
                          : 'Sem mensagens'}
                      </span>
                      <span className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <SeloModo modo={c.modo} />
                        {c.aguardandoHumano && <SeloAguardando />}
                        {c.provider === 'simulador' && (
                          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600">Simulador</span>
                        )}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
