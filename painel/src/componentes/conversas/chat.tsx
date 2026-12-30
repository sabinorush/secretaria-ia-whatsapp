'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowLeft, ChevronRight, Info, Loader2, Send, Wrench } from 'lucide-react';
import type { ConversaResumo, Mensagem } from '@/lib/tipos';
import { dataCompleta, formatarTelefone, horaMensagem, nomeOuTelefone, rotuloDiaMensagem, rotuloMotivo } from '@/lib/formatar';
import { normalizarToolCalls, resumir, ROTULO_TOOL } from '@/lib/tool-calls';
import { Carregando, Erro } from '../estados';
import { SeloAguardando, SeloModo } from './selos';

type Props = {
  conversa: ConversaResumo;
  mensagens: Mensagem[] | null;
  erro: string | null;
  acaoEmAndamento: boolean;
  erroAcao: string | null;
  aoVoltar: () => void;
  aoAssumir: () => void;
  aoDevolver: () => void;
  /** Devolve uma mensagem de erro, ou null se enviou. */
  aoEnviar: (texto: string) => Promise<string | null>;
  aoTentarDeNovo: () => void;
};

export function Chat(p: Props) {
  const { conversa, mensagens } = p;
  const rolagem = useRef<HTMLDivElement>(null);
  const noFim = useRef(true);
  const ultimoId = useRef<string | null>(null);
  const conversaAnterior = useRef<string | null>(null);
  const [novasAbaixo, setNovasAbaixo] = useState(false);

  // Rolagem acompanha mensagens novas só se o usuário já estava no fim.
  useLayoutEffect(() => {
    const el = rolagem.current;
    if (!el || !mensagens) return;
    const trocouConversa = conversaAnterior.current !== conversa.id;
    const id = mensagens[mensagens.length - 1]?.id ?? null;
    if (trocouConversa || noFim.current) {
      el.scrollTop = el.scrollHeight;
      noFim.current = true;
      setNovasAbaixo(false);
    } else if (id !== ultimoId.current) {
      setNovasAbaixo(true);
    }
    conversaAnterior.current = conversa.id;
    ultimoId.current = id;
  }, [mensagens, conversa.id]);

  function aoRolar() {
    const el = rolagem.current;
    if (!el) return;
    noFim.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
    if (noFim.current) setNovasAbaixo(false);
  }

  function irParaOFim() {
    const el = rolagem.current;
    if (el) el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }

  const nome = nomeOuTelefone(conversa.paciente);
  const itens = (mensagens ?? []).map((m, i, todas) => {
    const dia = rotuloDiaMensagem(m.criadoEm);
    const anterior = i > 0 ? rotuloDiaMensagem(todas[i - 1]!.criadoEm) : null;
    return { m, dia: dia !== anterior ? dia : null };
  });

  return (
    <section aria-label={`Conversa com ${nome}`} className="flex h-full min-h-0 flex-col bg-slate-50">
      <header className="flex flex-wrap items-center gap-3 border-b border-slate-200 bg-white px-3 py-3 md:px-4">
        <button
          type="button"
          onClick={p.aoVoltar}
          aria-label="Voltar para a lista"
          className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:hidden"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-sm font-semibold">{nome}</h2>
          <p className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>{formatarTelefone(conversa.paciente.telefone)}</span>
            <SeloModo modo={conversa.modo} />
            {conversa.aguardandoHumano && <SeloAguardando />}
          </p>
        </div>
        {conversa.modo === 'bot' ? (
          <button
            type="button"
            onClick={p.aoAssumir}
            disabled={p.acaoEmAndamento}
            className="flex items-center gap-2 rounded-lg bg-marca-600 px-3 py-2 text-sm font-semibold text-white hover:bg-marca-700 disabled:opacity-60"
          >
            {p.acaoEmAndamento && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Assumir conversa
          </button>
        ) : (
          <button
            type="button"
            onClick={p.aoDevolver}
            disabled={p.acaoEmAndamento}
            className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-60"
          >
            {p.acaoEmAndamento && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
            Devolver ao bot
          </button>
        )}
      </header>

      {p.erroAcao && (
        <p role="alert" className="border-b border-red-200 bg-red-50 px-4 py-2 text-sm text-red-800">
          {p.erroAcao}
        </p>
      )}

      {conversa.handoff && <CartaoHandoff conversa={conversa} />}

      <div className="relative min-h-0 flex-1">
        <div
          ref={rolagem}
          onScroll={aoRolar}
          className="h-full overflow-y-auto px-3 py-4 md:px-6"
          role="log"
          aria-live="polite"
          aria-label="Mensagens"
        >
          {p.erro ? (
            <Erro texto={p.erro} aoTentarDeNovo={p.aoTentarDeNovo} />
          ) : mensagens === null ? (
            <Carregando texto="Carregando mensagens…" />
          ) : mensagens.length === 0 ? (
            <p className="p-8 text-center text-sm text-slate-500">Nenhuma mensagem nesta conversa.</p>
          ) : (
            <ol className="mx-auto flex max-w-3xl flex-col gap-2">
              {itens.map(({ m, dia }) => {
                return (
                  <li key={m.id} className="flex flex-col gap-2">
                    {dia && (
                      <p className="my-2 self-center rounded-full bg-slate-200 px-3 py-0.5 text-xs text-slate-600">{dia}</p>
                    )}
                    <Balao mensagem={m} />
                  </li>
                );
              })}
            </ol>
          )}
        </div>
        {novasAbaixo && (
          <button
            type="button"
            onClick={irParaOFim}
            className="absolute bottom-3 left-1/2 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-slate-900 px-3 py-1.5 text-xs font-medium text-white shadow-lg"
          >
            <ArrowDown className="h-3.5 w-3.5" aria-hidden="true" />
            Novas mensagens
          </button>
        )}
      </div>

      <CampoResposta conversa={conversa} aoEnviar={p.aoEnviar} />
    </section>
  );
}

function CartaoHandoff({ conversa }: { conversa: ConversaResumo }) {
  const h = conversa.handoff!;
  const origem = h.origem === 'bot' ? 'O bot transferiu esta conversa' : 'Conversa assumida pelo painel';
  return (
    <div className="border-b border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
      <p className="flex flex-wrap items-center gap-2 font-semibold">
        <Info className="h-4 w-4 shrink-0" aria-hidden="true" />
        {origem}
        <span className="rounded-full bg-amber-200 px-2 py-0.5 text-xs">{rotuloMotivo(h.motivo)}</span>
        <span className="text-xs font-normal text-amber-900/80">{dataCompleta(h.em)}</span>
      </p>
      {h.resumo && <p className="mt-1.5 whitespace-pre-wrap pl-6 text-amber-950/90">{h.resumo}</p>}
    </div>
  );
}

function Balao({ mensagem: m }: { mensagem: Mensagem }) {
  const paciente = m.autor === 'paciente';
  const bot = m.autor === 'bot';
  const classes = paciente
    ? 'self-start bg-white border border-slate-200 text-slate-900'
    : bot
      ? 'self-end bg-sky-100 text-sky-950'
      : 'self-end bg-marca-600 text-white';
  const rotulo = paciente ? 'Paciente' : bot ? 'Bot' : 'Recepção';
  return (
    <div className={`max-w-[85%] rounded-2xl px-3.5 py-2 text-sm shadow-sm md:max-w-[75%] ${classes} ${paciente ? 'rounded-bl-md' : 'rounded-br-md'}`}>
      <p className={`mb-0.5 text-[11px] font-semibold ${paciente ? 'text-slate-500' : bot ? 'text-sky-800' : 'text-white/85'}`}>{rotulo}</p>
      <p className="whitespace-pre-wrap break-words">{m.conteudo}</p>
      {m.botoes && m.botoes.length > 0 && (
        <div className="mt-2 space-y-1" role="group" aria-label="Botões enviados ao paciente">
          {m.botoes.map((b) => (
            <span
              key={b.id}
              className={`block rounded-md border px-3 py-1.5 text-center text-xs font-semibold ${bot ? 'border-sky-300 bg-white/80 text-sky-900' : paciente ? 'border-slate-300 bg-slate-50 text-slate-700' : 'border-white/50 bg-white/15 text-white'}`}
            >
              {b.titulo}
            </span>
          ))}
          <span className="block text-[10px] opacity-70">Botões enviados ao paciente (registro)</span>
        </div>
      )}
      <p className={`mt-1 text-right text-[11px] ${paciente ? 'text-slate-400' : bot ? 'text-sky-800/70' : 'text-white/75'}`}>
        {horaMensagem(m.criadoEm)}
      </p>
      {bot && <LogFerramentas toolCalls={m.toolCalls} />}
    </div>
  );
}

function LogFerramentas({ toolCalls }: { toolCalls: unknown }) {
  const n = normalizarToolCalls(toolCalls);
  if (n.tipo === 'vazio') return null;
  const qtd = n.tipo === 'lista' ? n.itens.length : null;
  return (
    <details className="group mt-2 rounded-lg bg-white/70 text-xs text-slate-800">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 px-2.5 py-1.5 font-medium [&::-webkit-details-marker]:hidden">
        <ChevronRight className="h-3.5 w-3.5 transition-transform group-open:rotate-90" aria-hidden="true" />
        <Wrench className="h-3.5 w-3.5" aria-hidden="true" />
        {qtd !== null ? `${qtd} ${qtd === 1 ? 'ferramenta usada' : 'ferramentas usadas'}` : 'Log das ferramentas'}
      </summary>
      <div className="space-y-2 border-t border-sky-200 px-2.5 py-2">
        {n.tipo === 'bruto' ? (
          <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px]">{n.json}</pre>
        ) : (
          n.itens.map((t, i) => (
            <div key={i} className="rounded-md border border-sky-200 bg-white px-2 py-1.5">
              <p className="flex items-center justify-between gap-2 font-semibold">
                <span>
                  {ROTULO_TOOL[t.nome] ?? t.nome} <code className="font-mono text-[10px] font-normal text-slate-500">{t.nome}</code>
                </span>
                {t.duracaoMs !== null && <span className="font-normal text-slate-500">{t.duracaoMs} ms</span>}
              </p>
              {t.entrada && (
                <p className="mt-1 break-words">
                  <span className="font-medium text-slate-600">Entrada: </span>
                  <span className="font-mono text-[11px]">{resumir(t.entrada)}</span>
                </p>
              )}
              {t.saida && (
                <p className="mt-1 break-words">
                  <span className="font-medium text-slate-600">Resultado: </span>
                  <span className="font-mono text-[11px]">{resumir(t.saida)}</span>
                </p>
              )}
            </div>
          ))
        )}
      </div>
    </details>
  );
}

function CampoResposta({
  conversa,
  aoEnviar,
}: {
  conversa: ConversaResumo;
  aoEnviar: (t: string) => Promise<string | null>;
}) {
  const [texto, setTexto] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);

  const emBot = conversa.modo !== 'humano';
  const foraDaJanela = !conversa.janelaAberta;
  const desabilitado = emBot || foraDaJanela;
  const motivo = emBot
    ? 'A secretária IA está respondendo esta conversa. Clique em "Assumir conversa" para escrever como recepção.'
    : foraDaJanela
      ? 'A janela de 24h do WhatsApp está fechada: só é possível enviar texto livre até 24h depois da última mensagem do paciente. Fora disso, apenas mensagens-modelo aprovadas pela Meta.'
      : null;

  async function enviar() {
    const t = texto.trim();
    if (!t || enviando || desabilitado) return;
    setEnviando(true);
    setErro(null);
    const e = await aoEnviar(t);
    setEnviando(false);
    if (e) setErro(e);
    else setTexto('');
  }

  return (
    <div className="border-t border-slate-200 bg-white p-3 md:px-4">
      {motivo && (
        <p id="motivo-desabilitado" className="mb-2 flex gap-2 rounded-lg bg-slate-100 px-3 py-2 text-xs text-slate-700">
          <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {motivo}
        </p>
      )}
      {erro && (
        <p role="alert" className="mb-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-800">
          {erro}
        </p>
      )}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void enviar();
        }}
        className="flex items-end gap-2"
      >
        <label htmlFor="resposta" className="sr-only">Resposta ao paciente</label>
        <textarea
          id="resposta"
          rows={2}
          maxLength={4000}
          value={texto}
          disabled={desabilitado}
          aria-describedby={motivo ? 'motivo-desabilitado' : undefined}
          onChange={(e) => setTexto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              void enviar();
            }
          }}
          placeholder={desabilitado ? 'Resposta indisponível' : 'Escreva sua resposta (Enter envia, Shift+Enter quebra a linha)'}
          className="min-h-[3rem] flex-1 resize-none rounded-lg border border-slate-300 px-3 py-2 text-sm disabled:cursor-not-allowed disabled:bg-slate-100"
        />
        <button
          type="submit"
          disabled={desabilitado || enviando || !texto.trim()}
          className="flex h-10 items-center gap-2 rounded-lg bg-marca-600 px-4 text-sm font-semibold text-white hover:bg-marca-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {enviando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
          Enviar
        </button>
      </form>
    </div>
  );
}
