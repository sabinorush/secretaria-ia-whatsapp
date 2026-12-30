'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Loader2, Send } from 'lucide-react';
import { api, mensagemDeErro } from '@/lib/api';
import { horaMensagem } from '@/lib/formatar';
import { botoesHabilitados } from '@/lib/indicadores';

type MensagemSim = {
  id: string;
  autor: 'paciente' | 'bot' | 'humano';
  conteudo: string;
  criado_em: string;
  processada: boolean;
  botoes?: { id: string; titulo: string }[] | null;
};
type Historico = { telefone?: string; conversaId: string | null; modo: 'bot' | 'humano' | null; mensagens: MensagemSim[] };

const INTERVALO_MS = 2500;

export function TelaSimulador() {
  const [telefone, setTelefone] = useState('5511999990001');
  const [nome, setNome] = useState('');
  const [texto, setTexto] = useState('');
  const [histBruto, setHist] = useState<Historico>({ conversaId: null, modo: null, mensagens: [] });
  const [enviando, setEnviando] = useState(false);
  // Erro da atualização (polling) e do envio ficam separados: o polling bem-sucedido não apaga o erro do envio.
  const [erroAtualizar, setErroAtualizar] = useState<string | null>(null);
  const [erroEnvio, setErroEnvio] = useState<string | null>(null);
  const erro = erroEnvio ?? erroAtualizar;
  const rolagem = useRef<HTMLDivElement>(null);
  const noFim = useRef(true);

  const digitos = telefone.replace(/\D/g, '');
  const telefoneValido = digitos.length >= 8 && digitos.length <= 15;
  // Histórico de outro telefone (troca recente) não é mostrado.
  const hist: Historico = histBruto.telefone === digitos ? histBruto : { conversaId: null, modo: null, mensagens: [] };

  const carregar = useCallback(async () => {
    if (!telefoneValido) return;
    try {
      const h = await api<Historico>(`/simulador/conversas/${digitos}/mensagens`);
      setHist({ ...h, telefone: digitos });
      setErroAtualizar(null);
    } catch (e) {
      setErroAtualizar(mensagemDeErro(e, 'Não foi possível atualizar a conversa.'));
    }
  }, [digitos, telefoneValido]);

  // Polling a cada ~2,5 s, só com a aba visível; ao voltar para a aba, atualiza na hora.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void carregar();
    let timer: ReturnType<typeof setInterval> | null = null;
    const iniciar = () => {
      if (timer === null) timer = setInterval(() => void carregar(), INTERVALO_MS);
    };
    const parar = () => {
      if (timer !== null) clearInterval(timer);
      timer = null;
    };
    const visibilidade = () => {
      if (document.visibilityState === 'visible') {
        void carregar();
        iniciar();
      } else {
        parar();
      }
    };
    if (document.visibilityState === 'visible') iniciar();
    document.addEventListener('visibilitychange', visibilidade);
    return () => {
      parar();
      document.removeEventListener('visibilitychange', visibilidade);
    };
  }, [carregar]);

  useLayoutEffect(() => {
    const el = rolagem.current;
    if (el && noFim.current) el.scrollTop = el.scrollHeight;
  }, [hist.mensagens]);

  async function enviar(e: React.FormEvent) {
    e.preventDefault();
    const t = texto.trim();
    if (!t) return;
    await enviarCorpo({ texto: t }, true);
  }

  /** Envia texto ou clique de botão (exatamente um dos dois). */
  async function enviarCorpo(parte: { texto: string } | { botaoId: string }, limpar = false) {
    if (enviando || !telefoneValido) return;
    setEnviando(true);
    setErroEnvio(null);
    try {
      await api('/simulador/mensagens', { corpo: { telefone: digitos, ...parte, ...(nome.trim() ? { nome: nome.trim() } : {}) } });
      if (limpar) setTexto('');
      noFim.current = true;
      await carregar();
    } catch (err) {
      setErroEnvio(mensagemDeErro(err, 'Não foi possível enviar a mensagem.'));
    } finally {
      setEnviando(false);
    }
  }

  const ultima = hist.mensagens[hist.mensagens.length - 1];
  const aguardandoResposta = hist.modo === 'bot' && ultima?.autor === 'paciente';

  return (
    <div className="flex min-h-full flex-col items-center gap-6 p-4 md:flex-row md:items-start md:justify-center md:p-8">
      <section aria-label="Dados do paciente de teste" className="w-full max-w-sm space-y-4 md:mt-4">
        <div>
          <h1 className="text-xl font-semibold">Simulador</h1>
          <p className="mt-1 text-sm text-slate-600">
            Converse como se fosse o paciente no WhatsApp. Abra a tela de Conversas em outra aba para ver a recepção em tempo real.
          </p>
        </div>
        <div>
          <label htmlFor="sim-telefone" className="mb-1 block text-sm font-medium">Telefone do paciente</label>
          <input
            id="sim-telefone"
            inputMode="tel"
            value={telefone}
            onChange={(e) => setTelefone(e.target.value)}
            aria-invalid={!telefoneValido}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          />
          {!telefoneValido && <p className="mt-1 text-xs text-red-700">Use de 8 a 15 dígitos.</p>}
        </div>
        <div>
          <label htmlFor="sim-nome" className="mb-1 block text-sm font-medium">Nome (opcional)</label>
          <input
            id="sim-nome"
            value={nome}
            maxLength={80}
            onChange={(e) => setNome(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm"
          />
        </div>
        <p className="text-xs text-slate-500">
          Trocar o telefone abre outra conversa. {hist.modo && <>Modo atual: <strong>{hist.modo === 'bot' ? 'Bot' : 'Humano'}</strong>.</>}
        </p>
      </section>

      <section
        aria-label="Celular do paciente"
        className="flex h-[36rem] w-full max-w-sm flex-col overflow-hidden rounded-[2rem] border-[10px] border-slate-800 bg-[#efeae2] shadow-xl"
      >
        <div className="bg-[#075e54] px-4 py-3 text-white">
          <p className="text-sm font-semibold">Clínica Demo Sorriso</p>
          <p className="text-xs text-white/75">{aguardandoResposta ? 'digitando…' : hist.modo === 'humano' ? 'atendimento humano' : 'secretária virtual'}</p>
        </div>
        <div
          ref={rolagem}
          onScroll={() => {
            const el = rolagem.current;
            if (el) noFim.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}
          role="log"
          aria-live="polite"
          aria-label="Mensagens do simulador"
          className="flex-1 space-y-1.5 overflow-y-auto px-3 py-3"
        >
          {hist.mensagens.length === 0 && (
            <p className="mx-auto mt-6 max-w-[14rem] rounded-lg bg-white/70 px-3 py-2 text-center text-xs text-slate-600">
              Sem mensagens para este telefone. Diga “oi” para começar.
            </p>
          )}
          {hist.mensagens.map((m, i) => {
            const meu = m.autor === 'paciente';
            return (
              <div
                key={m.id}
                className={`max-w-[80%] rounded-lg px-2.5 py-1.5 text-sm shadow-sm ${meu ? 'ml-auto bg-[#d9fdd3]' : 'bg-white'}`}
              >
                {m.autor === 'humano' && <p className="text-[11px] font-semibold text-marca-700">Recepção</p>}
                <p className="whitespace-pre-wrap break-words">{m.conteudo}</p>
                {m.botoes && m.botoes.length > 0 && (
                  <div className="mt-1.5 space-y-1">
                    {m.botoes.map((b) => {
                      const ativo = botoesHabilitados(hist.mensagens, i);
                      return (
                        <button
                          key={b.id}
                          type="button"
                          disabled={!ativo || enviando}
                          onClick={() => void enviarCorpo({ botaoId: b.id })}
                          className="block w-full rounded-md border border-slate-200 bg-white px-3 py-1.5 text-center text-sm font-medium text-[#0a7cff] hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400 disabled:hover:bg-white"
                        >
                          {b.titulo}
                        </button>
                      );
                    })}
                  </div>
                )}
                <p className="mt-0.5 text-right text-[10px] text-slate-500">{horaMensagem(m.criado_em)}</p>
              </div>
            );
          })}
          {aguardandoResposta && (
            <div className="flex w-14 gap-1 rounded-lg bg-white px-3 py-2.5 shadow-sm" aria-hidden="true">
              {[0, 1, 2].map((i) => (
                <span key={i} className="h-1.5 w-1.5 rounded-full bg-slate-400" style={{ animation: `piscar 1s ${i * 0.2}s infinite` }} />
              ))}
            </div>
          )}
        </div>
        {erro && <p role="alert" className="bg-red-50 px-3 py-1.5 text-xs text-red-800">{erro}</p>}
        <form onSubmit={enviar} className="flex items-center gap-2 bg-[#f0f2f5] p-2">
          <label htmlFor="sim-texto" className="sr-only">Mensagem</label>
          <input
            id="sim-texto"
            value={texto}
            maxLength={4000}
            onChange={(e) => {
              setTexto(e.target.value);
              setErroEnvio(null);
            }}
            placeholder="Mensagem"
            autoComplete="off"
            className="min-w-0 flex-1 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm"
          />
          <button
            type="submit"
            disabled={enviando || !texto.trim() || !telefoneValido}
            aria-label="Enviar"
            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[#00a884] text-white disabled:opacity-50"
          >
            {enviando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Send className="h-4 w-4" aria-hidden="true" />}
          </button>
        </form>
      </section>
    </div>
  );
}
