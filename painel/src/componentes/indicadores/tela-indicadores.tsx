'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ChevronRight, Plus } from 'lucide-react';
import { api, mensagemDeErro } from '@/lib/api';
import { rotuloMotivo } from '@/lib/formatar';
import { formatarPeriodo, formatarTaxa, PERIODOS, prepararSerie } from '@/lib/indicadores';
import type { Indicadores } from '@/lib/tipos';
import { CabecalhoPagina, Carregando, Erro } from '../estados';

export function TelaIndicadores() {
  const [dias, setDias] = useState<number>(30);
  const [dados, setDados] = useState<Indicadores | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);

  const carregar = useCallback(async (d: number) => {
    try {
      const r = await api<Indicadores>(`/painel/indicadores?dias=${d}`);
      setDados(r);
      setErro(null);
    } catch (e) {
      setErro(mensagemDeErro(e, 'Não foi possível carregar os indicadores.'));
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void carregar(dias);
  }, [dias, carregar]);

  function trocar(d: number) {
    setCarregando(true);
    setDias(d);
  }

  return (
    <div className="mx-auto max-w-6xl space-y-5 p-4 md:p-6">
      <CabecalhoPagina
        titulo="Indicadores"
        descricao={dados ? `Período: ${formatarPeriodo(dados.periodo)}` : 'Resultados da secretária IA e da confirmação D-1.'}
      >
        <div role="group" aria-label="Período" className="flex gap-1 rounded-lg bg-slate-200/70 p-1">
          {PERIODOS.map((p) => (
            <button
              key={p}
              type="button"
              aria-pressed={dias === p}
              onClick={() => trocar(p)}
              className={`rounded-md px-3 py-1.5 text-sm font-medium ${dias === p ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
            >
              {p} dias
            </button>
          ))}
        </div>
      </CabecalhoPagina>

      {erro ? (
        <div className="rounded-xl border border-slate-200 bg-white">
          <Erro
            texto={erro}
            aoTentarDeNovo={() => {
              setCarregando(true);
              void carregar(dias);
            }}
          />
        </div>
      ) : !dados ? (
        <div className="rounded-xl border border-slate-200 bg-white">
          <Carregando texto="Carregando indicadores…" />
        </div>
      ) : (
        <div className={carregando ? 'space-y-5 opacity-60' : 'space-y-5'} aria-busy={carregando}>
          <Conteudo d={dados} />
        </div>
      )}
    </div>
  );
}

function Cartao({ titulo, valor, detalhe, destaque }: { titulo: string; valor: string; detalhe?: string; destaque?: boolean }) {
  const semDados = valor === 'sem dados';
  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4">
      <p className="text-sm text-slate-600">{titulo}</p>
      <p className={`mt-1 font-semibold tabular-nums ${semDados ? 'text-lg text-slate-500' : 'text-3xl'} ${destaque && !semDados ? 'text-marca-700' : ''}`}>{valor}</p>
      {detalhe && <p className="mt-1 text-xs text-slate-500">{detalhe}</p>}
    </div>
  );
}

function Secao({ titulo, descricao, children }: { titulo: string; descricao?: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-slate-200 bg-white p-4 md:p-5">
      <h2 className="text-base font-semibold">{titulo}</h2>
      {descricao && <p className="mt-0.5 text-sm text-slate-600">{descricao}</p>}
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Conteudo({ d }: { d: Indicadores }) {
  const c = d.confirmacoes;
  const cv = d.conversas;
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <Cartao titulo="Agendamentos pelo bot" valor={String(d.agendamentos.criados)} detalhe="consultas criadas no período" destaque />
        <Cartao titulo="Confirmação D-1" valor={formatarTaxa(c.taxaConfirmacao)} detalhe={`${c.confirmadas} de ${c.enviadas} enviadas`} destaque />
        <Cartao titulo="Conversas transferidas" valor={String(cv.transferidas)} detalhe={`de ${cv.ativas} conversas ativas`} />
        <Cartao titulo="Taxa de transferência" valor={formatarTaxa(cv.taxaTransferencia)} detalhe="transferidas / ativas" />
        <Cartao titulo="Cancelamentos" valor={String(d.agendamentos.cancelados)} detalhe="consultas canceladas" />
      </div>

      <Secao titulo="Agendamentos por dia" descricao="Consultas criadas em cada dia do período.">
        <GraficoDias porDia={d.agendamentos.porDia} />
      </Secao>

      <div className="grid gap-5 lg:grid-cols-2">
        <Secao titulo="Confirmações D-1" descricao="Situação das mensagens de confirmação enviadas na véspera.">
          <Composicao
            itens={[
              { rotulo: 'Confirmadas', valor: c.confirmadas, cor: 'bg-emerald-500' },
              { rotulo: 'Pediram para remarcar', valor: c.pedidosRemarcacao, cor: 'bg-sky-500' },
              { rotulo: 'Sem resposta', valor: c.semResposta, cor: 'bg-rose-500' },
              { rotulo: 'Aguardando', valor: c.aguardando, cor: 'bg-slate-400' },
            ]}
            vazio="Nenhuma confirmação enviada no período."
          />
        </Secao>
        <Secao titulo="Transferências por motivo" descricao="Por que a conversa foi para a recepção.">
          <Composicao
            itens={cv.porMotivo.map((m) => ({ rotulo: rotuloMotivo(m.motivo), valor: m.total, cor: 'bg-amber-500' }))}
            vazio="Nenhuma transferência no período."
          />
        </Secao>
      </div>

      <Secao titulo="Perguntas mais frequentes" descricao="Temas que os pacientes mais perguntaram, agrupados pelo documento do FAQ que respondeu.">
        <Perguntas lista={d.perguntas} />
      </Secao>
    </>
  );
}

/** Barras em CSS. Cada barra tem rótulo de texto (title + lista acessível), não só altura. */
function GraficoDias({ porDia }: { porDia: { data: string; criados: number }[] }) {
  const serie = useMemo(() => prepararSerie(porDia), [porDia]);
  if (serie.vazio) {
    return <p className="rounded-lg bg-slate-50 p-6 text-center text-sm text-slate-500">Nenhum agendamento no período.</p>;
  }
  const passo = Math.ceil(serie.barras.length / 8);
  return (
    <figure>
      <figcaption className="mb-2 text-sm text-slate-600">
        Total: <strong className="text-slate-900">{serie.total}</strong> · maior dia: <strong className="text-slate-900">{serie.maximo}</strong>
      </figcaption>
      <div className="flex h-44 items-end gap-px border-b border-slate-300" aria-hidden="true">
        {serie.barras.map((b) => (
          <div key={b.data} className="group relative flex h-full flex-1 items-end" title={`${b.rotulo}: ${b.valor}`}>
            <div className="w-full rounded-t-sm bg-marca-500 group-hover:bg-marca-700" style={{ height: `${Math.max(b.altura * 100, b.valor > 0 ? 3 : 0)}%` }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex gap-px text-[10px] text-slate-500" aria-hidden="true">
        {serie.barras.map((b, i) => (
          <span key={b.data} className="flex-1 overflow-visible whitespace-nowrap">
            {i % passo === 0 ? b.rotulo : ''}
          </span>
        ))}
      </div>
      <details className="mt-3 text-sm">
        <summary className="cursor-pointer text-slate-600 hover:text-slate-900">Ver valores por dia</summary>
        <ul className="mt-2 grid grid-cols-2 gap-x-6 gap-y-0.5 text-slate-700 sm:grid-cols-4 md:grid-cols-6">
          {serie.barras.map((b) => (
            <li key={b.data} className="flex justify-between gap-2 tabular-nums">
              <span>{b.rotulo}</span>
              <strong>{b.valor}</strong>
            </li>
          ))}
        </ul>
      </details>
    </figure>
  );
}

/** Barras horizontais com valor e porcentagem em texto. */
function Composicao({ itens, vazio }: { itens: { rotulo: string; valor: number; cor: string }[]; vazio: string }) {
  const total = itens.reduce((s, i) => s + i.valor, 0);
  if (total === 0) return <p className="rounded-lg bg-slate-50 p-6 text-center text-sm text-slate-500">{vazio}</p>;
  return (
    <ul className="space-y-3">
      {itens.map((i) => {
        const pct = (i.valor / total) * 100;
        return (
          <li key={i.rotulo}>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span>{i.rotulo}</span>
              <span className="tabular-nums text-slate-600">
                <strong className="text-slate-900">{i.valor}</strong> ({Math.round(pct)}%)
              </span>
            </div>
            <div className="mt-1 h-2.5 overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
              <div className={`h-full rounded-full ${i.cor}`} style={{ width: `${pct}%` }} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Texto inicial do documento novo: as perguntas sem resposta, para a recepção responder. */
function rascunho(exemplos: string[]): string {
  if (exemplos.length === 0) return '';
  const lista = exemplos.map((e) => `- ${e}`).join('\n');
  return `Perguntas de pacientes sem resposta no FAQ:\n${lista}\n\nResposta:\n`;
}

function Perguntas({ lista }: { lista: Indicadores['perguntas'] }) {
  if (lista.length === 0) {
    return <p className="rounded-lg bg-slate-50 p-6 text-center text-sm text-slate-500">Nenhuma pergunta registrada no período.</p>;
  }
  return (
    <ul className="space-y-2">
      {lista.map((p, i) => {
        const semResposta = p.documentoId === null;
        return (
          <li key={`${p.documentoId ?? 'sem'}-${i}`} className={`rounded-lg border ${semResposta ? 'border-amber-300 bg-amber-50' : 'border-slate-200'}`}>
            <details className="group">
              <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2.5 [&::-webkit-details-marker]:hidden">
                <ChevronRight className="h-4 w-4 shrink-0 transition-transform group-open:rotate-90" aria-hidden="true" />
                <span className="min-w-0 flex-1 text-sm font-medium">
                  {semResposta ? 'Sem resposta no FAQ' : p.titulo}
                  {semResposta && <span className="ml-2 rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-white">Precisa de documento</span>}
                </span>
                <span className="shrink-0 text-sm tabular-nums text-slate-600">
                  <strong className="text-slate-900">{p.total}</strong> {p.total === 1 ? 'pergunta' : 'perguntas'}
                </span>
              </summary>
              <div className="border-t border-slate-200/70 px-3 py-2.5">
                {p.exemplos.length > 0 ? (
                  <ul className="list-disc space-y-1 pl-5 text-sm text-slate-700">
                    {p.exemplos.map((e, k) => (
                      <li key={k}>“{e}”</li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-sm text-slate-500">Sem exemplos disponíveis.</p>
                )}
                {semResposta && (
                  <Link
                    href={`/conhecimento?novo=1&conteudo=${encodeURIComponent(rascunho(p.exemplos))}`}
                    className="mt-3 inline-flex items-center gap-1.5 rounded-lg bg-marca-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-marca-700"
                  >
                    <Plus className="h-4 w-4" aria-hidden="true" />
                    Criar documento no Conhecimento
                  </Link>
                )}
              </div>
            </details>
          </li>
        );
      })}
    </ul>
  );
}
