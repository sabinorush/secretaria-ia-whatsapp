'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, CalendarX, CheckCircle2, ChevronLeft, ChevronRight, Clock, Loader2, RefreshCw, Send, X } from 'lucide-react';
import { api, mensagemDeErro } from '@/lib/api';
import {
  diaNoFuso,
  diasDaSemana,
  formatarDataLonga,
  formatarDiaMes,
  formatarHora,
  hojeNoFuso,
  inicioDaSemana,
  nomeCurtoDia,
  somarDias,
} from '@/lib/agenda-datas';
import { STATUS } from '@/lib/agenda-status';
import { formatarTelefone, nomeOuTelefone } from '@/lib/formatar';
import { contarSemResposta, resumoEnvio, ROTULO_SITUACAO, ROTULO_SITUACAO_CURTO, textoSemResposta } from '@/lib/indicadores';
import type { ConsultaAgenda, Eu, RespostaAgenda, ResultadoEnvioConfirmacoes, SituacaoConfirmacao, StatusConsulta } from '@/lib/tipos';
import { Carregando, CabecalhoPagina, Erro } from '../estados';

const SELO_CONFIRMACAO: Record<SituacaoConfirmacao, { classe: string; Icone: typeof Clock }> = {
  nao_enviada: { classe: '', Icone: Clock },
  aguardando: { classe: 'bg-slate-200 text-slate-800', Icone: Clock },
  sem_resposta: { classe: 'bg-rose-600 text-white font-bold', Icone: AlertCircle },
  confirmada: { classe: 'bg-emerald-600 text-white', Icone: CheckCircle2 },
  remarcacao_pedida: { classe: 'bg-sky-600 text-white', Icone: RefreshCw },
};

function SeloConfirmacao({ situacao }: { situacao?: SituacaoConfirmacao }) {
  if (!situacao) return null;
  const rotulo = ROTULO_SITUACAO_CURTO[situacao];
  if (!rotulo) return null;
  const { classe, Icone } = SELO_CONFIRMACAO[situacao];
  return (
    <span className={`mt-0.5 inline-flex items-center gap-1 rounded px-1.5 py-px text-[10px] font-semibold ${classe}`}>
      <Icone className="h-2.5 w-2.5" aria-hidden="true" />
      {rotulo}
    </span>
  );
}

export function TelaAgenda() {
  const [segunda, setSegunda] = useState(() => inicioDaSemana(new Date().toLocaleDateString('en-CA')));
  const [dados, setDados] = useState<RespostaAgenda | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [carregando, setCarregando] = useState(true);
  const [profissionalId, setProfissionalId] = useState('');
  const [detalhe, setDetalhe] = useState<ConsultaAgenda | null>(null);
  const navegou = useRef(false);
  const [admin, setAdmin] = useState(false);
  const [enviando, setEnviando] = useState(false);
  const [dialogoEnvio, setDialogoEnvio] = useState(false);
  const [resultadoEnvio, setResultadoEnvio] = useState<{ ok: boolean; texto: string } | null>(null);

  const carregar = useCallback(async (inicio: string) => {
    try {
      const r = await api<RespostaAgenda>(`/painel/agenda?inicio=${inicio}&fim=${somarDias(inicio, 6)}`);
      setDados(r);
      setErro(null);
      // Na primeira carga, "hoje" passa a valer no fuso da clínica (pode divergir do navegador).
      if (!navegou.current) {
        const semanaHoje = inicioDaSemana(hojeNoFuso(r.fuso));
        if (semanaHoje !== inicio) setSegunda(semanaHoje);
      }
    } catch (e) {
      setErro(mensagemDeErro(e, 'Não foi possível carregar a agenda.'));
    } finally {
      setCarregando(false);
    }
  }, []);

  useEffect(() => {
    // Carga de dados: os setState acontecem depois do await.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void carregar(segunda);
  }, [segunda, carregar]);

  useEffect(() => {
    api<Eu>('/painel/eu').then((e) => setAdmin(e.usuario.papel === 'admin')).catch(() => {});
  }, []);

  async function enviarConfirmacoes() {
    setEnviando(true);
    try {
      const r = await api<ResultadoEnvioConfirmacoes>('/painel/confirmacoes/enviar', { corpo: {} });
      setResultadoEnvio({ ok: r.falhas === 0, texto: `Confirmações de ${formatarDiaMes(r.data)}: ${resumoEnvio(r)}` });
      await carregar(segunda);
    } catch (e) {
      setResultadoEnvio({ ok: false, texto: mensagemDeErro(e, 'Não foi possível enviar as confirmações.') });
    } finally {
      setEnviando(false);
      setDialogoEnvio(false);
    }
  }

  function ir(nova: string) {
    navegou.current = true;
    setDetalhe(null);
    setCarregando(true);
    setSegunda(nova);
  }

  const fuso = dados?.fuso ?? 'America/Sao_Paulo';
  const hoje = hojeNoFuso(fuso);
  const dias = diasDaSemana(segunda);

  const feriados = useMemo(() => new Map((dados?.feriados ?? []).map((f) => [f.data.slice(0, 10), f.descricao])), [dados]);

  // consultas agrupadas por profissional e dia (no fuso da clínica)
  const grupos = useMemo(() => {
    const m = new Map<string, ConsultaAgenda[]>();
    for (const c of dados?.consultas ?? []) {
      const chave = `${c.profissionalId}|${diaNoFuso(c.inicio, fuso)}`;
      const l = m.get(chave) ?? [];
      l.push(c);
      m.set(chave, l);
    }
    for (const l of m.values()) l.sort((a, b) => Date.parse(a.inicio) - Date.parse(b.inicio));
    return m;
  }, [dados, fuso]);

  const profissionais = (dados?.profissionais ?? []).filter((p) => !profissionalId || p.id === profissionalId);
  const semResposta = contarSemResposta(dados?.consultas ?? []);
  const total = (dados?.consultas ?? []).filter((c) => c.status !== 'cancelada').length;
  const fimSemana = dias[6]!;
  const rotuloSemana = `${formatarDiaMes(segunda)} a ${formatarDiaMes(fimSemana)}`;

  return (
    <div className="flex h-full min-h-0 flex-col p-4 md:p-6">
      <CabecalhoPagina titulo="Agenda" descricao={dados ? `Horários no fuso da clínica (${fuso}). Somente leitura.` : undefined}>
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="filtro-prof" className="sr-only">Profissional</label>
          <select
            id="filtro-prof"
            value={profissionalId}
            onChange={(e) => setProfissionalId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm"
          >
            <option value="">Todos os profissionais</option>
            {(dados?.profissionais ?? []).map((p) => (
              <option key={p.id} value={p.id}>{p.nome}</option>
            ))}
          </select>
          {admin && (
            <button
              type="button"
              onClick={() => setDialogoEnvio(true)}
              disabled={enviando}
              className="flex items-center gap-1.5 rounded-lg border border-marca-600 bg-white px-3 py-1.5 text-sm font-medium text-marca-700 hover:bg-marca-50 disabled:opacity-60"
            >
              <Send className="h-4 w-4" aria-hidden="true" />
              Enviar confirmações de amanhã
            </button>
          )}
          <div className="flex items-center rounded-lg border border-slate-300 bg-white">
            <button type="button" onClick={() => ir(somarDias(segunda, -7))} aria-label="Semana anterior" className="rounded-l-lg p-2 hover:bg-slate-50">
              <ChevronLeft className="h-4 w-4" aria-hidden="true" />
            </button>
            <button type="button" onClick={() => ir(inicioDaSemana(hoje))} className="border-x border-slate-300 px-3 py-1.5 text-sm font-medium hover:bg-slate-50">
              Hoje
            </button>
            <button type="button" onClick={() => ir(somarDias(segunda, 7))} aria-label="Próxima semana" className="rounded-r-lg p-2 hover:bg-slate-50">
              <ChevronRight className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>
      </CabecalhoPagina>

      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
        <p className="font-medium" aria-live="polite">Semana de {rotuloSemana}</p>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600" aria-label="Legenda">
          {(Object.keys(STATUS) as StatusConsulta[]).map((s) => (
            <li key={s} className="flex items-center gap-1.5">
              <span className={`h-2.5 w-2.5 rounded-full ${STATUS[s].ponto}`} aria-hidden="true" />
              {STATUS[s].rotulo}
            </li>
          ))}
          <li className="flex items-center gap-1.5">
            <span className="h-2.5 w-2.5 rounded-sm bg-amber-200" aria-hidden="true" />
            Feriado
          </li>
        </ul>
        <ul className="flex flex-wrap gap-x-3 gap-y-1 text-xs text-slate-600" aria-label="Legenda da confirmação D-1">
          {(['aguardando', 'confirmada', 'remarcacao_pedida', 'sem_resposta'] as SituacaoConfirmacao[]).map((k) => (
            <li key={k}>
              <SeloConfirmacao situacao={k} />
            </li>
          ))}
        </ul>
        {dados && <p className="ml-auto text-xs text-slate-500">{total} consultas ativas na semana</p>}
      </div>

      {resultadoEnvio && (
        <p role="status" className={`mt-3 flex items-start justify-between gap-3 rounded-lg px-3 py-2 text-sm ${resultadoEnvio.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900'}`}>
          {resultadoEnvio.texto}
          <button type="button" onClick={() => setResultadoEnvio(null)} aria-label="Fechar aviso" className="shrink-0">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </p>
      )}
      {dados && (
        <p
          className={`mt-3 rounded-lg px-3 py-2 text-sm ${semResposta > 0 ? 'border border-rose-300 bg-rose-50 font-semibold text-rose-900' : 'bg-slate-100 text-slate-600'}`}
          role={semResposta > 0 ? 'alert' : undefined}
        >
          {textoSemResposta(semResposta)} na semana{semResposta > 0 ? ': ligue para confirmar.' : '.'}
        </p>
      )}

      <div className="mt-3 min-h-0 flex-1 overflow-auto rounded-xl border border-slate-200 bg-white">
        {erro ? (
          <Erro texto={erro} aoTentarDeNovo={() => {
              setCarregando(true);
              void carregar(segunda);
            }} />
        ) : !dados ? (
          <Carregando texto="Carregando agenda…" />
        ) : profissionais.length === 0 ? (
          <div className="flex flex-col items-center gap-2 p-8 text-center text-sm text-slate-500">
            <CalendarX className="h-6 w-6 text-slate-400" aria-hidden="true" />
            Nenhum profissional cadastrado.
          </div>
        ) : (
          <div className={`min-w-[60rem] ${carregando ? 'opacity-60' : ''}`} aria-busy={carregando}>
            {/* Cabeçalho dos dias */}
            <div className="sticky top-0 z-10 grid grid-cols-[9rem_repeat(7,minmax(0,1fr))] border-b border-slate-200 bg-slate-50 text-xs">
              <div className="p-2 font-medium text-slate-500">Profissional</div>
              {dias.map((d) => {
                const feriado = feriados.get(d);
                return (
                  <div key={d} className={`border-l border-slate-200 p-2 ${d === hoje ? 'bg-marca-50' : ''} ${feriado ? 'bg-amber-100' : ''}`}>
                    <p className={`font-semibold capitalize ${d === hoje ? 'text-marca-700' : 'text-slate-700'}`}>
                      {nomeCurtoDia(d)} {formatarDiaMes(d)}
                    </p>
                    {feriado && <p className="truncate text-amber-900" title={feriado}>{feriado}</p>}
                  </div>
                );
              })}
            </div>

            {profissionais.map((p) => (
              <div key={p.id} className="grid grid-cols-[9rem_repeat(7,minmax(0,1fr))] border-b border-slate-200 last:border-b-0">
                <div className="p-2 text-sm font-semibold text-slate-800">{p.nome}</div>
                {dias.map((d) => {
                  const lista = grupos.get(`${p.id}|${d}`) ?? [];
                  const feriado = feriados.has(d);
                  return (
                    <div
                      key={d}
                      className={`min-h-24 space-y-1 border-l border-slate-200 p-1.5 ${feriado ? 'bg-amber-50' : d === hoje ? 'bg-marca-50/40' : ''}`}
                    >
                      {lista.map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setDetalhe(c)}
                          aria-label={`${formatarHora(c.inicio, fuso)}, ${nomeOuTelefone(c.paciente)}, ${c.procedimento.nome}, ${STATUS[c.status].rotulo}${c.confirmacao ? `, ${ROTULO_SITUACAO[c.confirmacao.situacao]}` : ''}`}
                          className={`block w-full rounded-md border px-1.5 py-1 text-left text-xs ${STATUS[c.status].cartao} ${c.status !== 'cancelada' && c.confirmacao?.situacao === 'sem_resposta' ? 'ring-2 ring-rose-500' : ''}`}
                        >
                          <span className="block font-semibold tabular-nums">
                            {formatarHora(c.inicio, fuso)}–{formatarHora(c.fim, fuso)}
                          </span>
                          <span className="block truncate">{nomeOuTelefone(c.paciente)}</span>
                          <span className="block truncate opacity-80">{c.procedimento.nome}</span>
                          {c.status !== 'cancelada' && <SeloConfirmacao situacao={c.confirmacao?.situacao} />}
                        </button>
                      ))}
                    </div>
                  );
                })}
              </div>
            ))}

            {dados.consultas.length === 0 && (
              <p className="border-t border-slate-200 p-6 text-center text-sm text-slate-500">Nenhuma consulta nesta semana.</p>
            )}
          </div>
        )}
      </div>

      {dialogoEnvio && (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-900/40 p-4" onClick={() => !enviando && setDialogoEnvio(false)}>
          <div role="alertdialog" aria-modal="true" aria-labelledby="titulo-envio" className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h2 id="titulo-envio" className="text-base font-semibold">Enviar confirmações de amanhã?</h2>
            <p className="mt-2 text-sm text-slate-600">
              Os pacientes com consulta amanhã vão receber agora a mensagem com os botões Confirmar e Remarcar. O envio automático acontece todo dia às 18h; este disparo é para demonstração.
            </p>
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setDialogoEnvio(false)} disabled={enviando} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium hover:bg-slate-50">
                Cancelar
              </button>
              <button type="button" autoFocus onClick={() => void enviarConfirmacoes()} disabled={enviando} className="flex items-center gap-2 rounded-lg bg-marca-600 px-4 py-2 text-sm font-semibold text-white hover:bg-marca-700 disabled:opacity-60">
                {enviando && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                {enviando ? 'Enviando…' : 'Enviar agora'}
              </button>
            </div>
          </div>
        </div>
      )}

      {detalhe && <DetalheConsulta consulta={detalhe} fuso={fuso} profissional={dados?.profissionais.find((p) => p.id === detalhe.profissionalId)?.nome} aoFechar={() => setDetalhe(null)} />}
    </div>
  );
}

function DetalheConsulta({
  consulta: c,
  fuso,
  profissional,
  aoFechar,
}: {
  consulta: ConsultaAgenda;
  fuso: string;
  profissional?: string;
  aoFechar: () => void;
}) {
  const botao = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    botao.current?.focus();
    const tecla = (e: KeyboardEvent) => e.key === 'Escape' && aoFechar();
    window.addEventListener('keydown', tecla);
    return () => window.removeEventListener('keydown', tecla);
  }, [aoFechar]);

  const dia = diaNoFuso(c.inicio, fuso);
  const linhas: [string, string][] = [
    ['Paciente', nomeOuTelefone(c.paciente)],
    ['Telefone', formatarTelefone(c.paciente.telefone)],
    ['Procedimento', c.procedimento.nome],
    ['Profissional', profissional ?? '—'],
    ['Data', formatarDataLonga(dia)],
    ['Horário', `${formatarHora(c.inicio, fuso)} às ${formatarHora(c.fim, fuso)}`],
    ['Confirmação D-1', c.confirmacao ? ROTULO_SITUACAO[c.confirmacao.situacao] : '—'],
    ['Remarcações', c.remarcacoes === 0 ? 'Nenhuma' : `${c.remarcacoes}${c.remarcadaDe ? ` (antes: ${new Date(c.remarcadaDe).toLocaleString('pt-BR', { timeZone: fuso, dateStyle: 'short', timeStyle: 'short' })})` : ''}`],
  ];
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-slate-900/40 p-4 sm:items-center" onClick={aoFechar}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="titulo-consulta"
        className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <h2 id="titulo-consulta" className="text-base font-semibold">Detalhes da consulta</h2>
            <p className="mt-1 inline-flex items-center gap-1.5 text-xs text-slate-600">
              <span className={`h-2.5 w-2.5 rounded-full ${STATUS[c.status].ponto}`} aria-hidden="true" />
              {STATUS[c.status].rotulo}
            </p>
          </div>
          <button ref={botao} type="button" onClick={aoFechar} aria-label="Fechar" className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100">
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
        <dl className="mt-4 divide-y divide-slate-100 text-sm">
          {linhas.map(([k, v]) => (
            <div key={k} className="flex justify-between gap-4 py-2">
              <dt className="text-slate-500">{k}</dt>
              <dd className="text-right font-medium">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
    </div>
  );
}
