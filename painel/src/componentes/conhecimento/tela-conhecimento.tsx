'use client';

import { useCallback, useEffect, useState } from 'react';
import { ArrowLeft, BookOpen, FileText, Loader2, Lock, Plus, Save, Trash2 } from 'lucide-react';
import { api, ErroApi, mensagemDeErro } from '@/lib/api';
import { dataCompleta } from '@/lib/formatar';
import type { Documento } from '@/lib/tipos';
import { Carregando, Erro } from '../estados';

type Selecao = { tipo: 'nenhuma' } | { tipo: 'novo' } | { tipo: 'doc'; id: string };

export function TelaConhecimento() {
  const [docs, setDocs] = useState<Documento[] | null>(null);
  const [erro, setErro] = useState<string | null>(null);
  const [selecao, setSelecao] = useState<Selecao>({ tipo: 'nenhuma' });
  const [aviso, setAviso] = useState<string | null>(null);
  // Rascunho vindo de /conhecimento?novo=1&conteudo=... (atalho dos Indicadores)
  const [rascunho, setRascunho] = useState<string>('');

  const carregar = useCallback(async () => {
    try {
      const r = await api<{ documentos: Documento[] }>('/painel/conhecimento');
      setDocs(r.documentos);
      setErro(null);
    } catch (e) {
      setErro(mensagemDeErro(e, 'Não foi possível carregar a base de conhecimento.'));
    }
  }, []);

  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('novo') === '1') {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setRascunho(q.get('conteudo') ?? '');
      setSelecao({ tipo: 'novo' });
    }
    void carregar();
  }, [carregar]);

  const atual = selecao.tipo === 'doc' ? (docs?.find((d) => d.id === selecao.id) ?? null) : null;
  const faq = (docs ?? []).filter((d) => d.origem === 'faq');
  const procs = (docs ?? []).filter((d) => d.origem === 'procedimento');

  function aoSalvar(d: Documento, criado: boolean) {
    setDocs((atuais) => {
      const l = atuais ?? [];
      return criado ? [...l, d] : l.map((x) => (x.id === d.id ? d : x));
    });
    setSelecao({ tipo: 'doc', id: d.id });
    setAviso(criado ? 'Documento criado e indexado. A secretária já pode usá-lo.' : 'Salvo. A secretária já usa a versão nova.');
  }

  function aoExcluir(id: string) {
    setDocs((atuais) => (atuais ?? []).filter((x) => x.id !== id));
    setSelecao({ tipo: 'nenhuma' });
    setAviso('Documento excluído. A secretária não o consulta mais.');
  }

  const editorAberto = selecao.tipo !== 'nenhuma';

  return (
    <div className="grid h-full min-h-0 grid-cols-[minmax(0,1fr)] md:grid-cols-[20rem_minmax(0,1fr)]">
      <section aria-label="Documentos" className={`${editorAberto ? 'hidden md:flex' : 'flex'} min-h-0 flex-col border-slate-200 bg-white md:border-r`}>
        <div className="flex items-center justify-between gap-2 border-b border-slate-200 p-3">
          <h1 className="text-base font-semibold">Conhecimento</h1>
          <button
            type="button"
            onClick={() => {
              setAviso(null);
              setSelecao({ tipo: 'novo' });
            }}
            className="flex items-center gap-1.5 rounded-lg bg-marca-600 px-3 py-1.5 text-sm font-semibold text-white hover:bg-marca-700"
          >
            <Plus className="h-4 w-4" aria-hidden="true" />
            Novo
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {erro ? (
            <Erro texto={erro} aoTentarDeNovo={() => void carregar()} />
          ) : docs === null ? (
            <Carregando texto="Carregando documentos…" />
          ) : docs.length === 0 ? (
            <div className="p-8 text-center text-sm text-slate-500">
              <BookOpen className="mx-auto mb-2 h-6 w-6 text-slate-400" aria-hidden="true" />
              Nenhum documento ainda. Crie o primeiro para ensinar algo à secretária.
            </div>
          ) : (
            <>
              <GrupoDocs titulo="Perguntas frequentes" docs={faq} selecao={selecao} aoEscolher={(id) => { setAviso(null); setSelecao({ tipo: 'doc', id }); }} />
              <GrupoDocs titulo="Procedimentos (somente leitura)" docs={procs} selecao={selecao} aoEscolher={(id) => { setAviso(null); setSelecao({ tipo: 'doc', id }); }} />
            </>
          )}
        </div>
      </section>

      <section aria-label="Editor" className={`${editorAberto ? '' : 'hidden md:block'} min-h-0 overflow-y-auto`}>
        {selecao.tipo === 'nenhuma' ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
            <FileText className="h-8 w-8 text-slate-400" aria-hidden="true" />
            <p className="text-sm font-medium text-slate-700">Selecione um documento ou crie um novo</p>
            <p className="max-w-sm text-sm text-slate-500">
              O que está aqui é o que a secretária IA consulta para responder preços, convênios, endereço e orientações.
            </p>
            {aviso && <p role="status" className="mt-2 rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{aviso}</p>}
          </div>
        ) : selecao.tipo === 'doc' && !atual ? (
          <Erro texto="Documento não encontrado." />
        ) : (
          <Editor
            key={atual?.id ?? 'novo'}
            documento={atual}
            conteudoInicial={atual ? undefined : rascunho}
            aviso={aviso}
            aoVoltar={() => setSelecao({ tipo: 'nenhuma' })}
            aoSalvar={aoSalvar}
            aoExcluir={aoExcluir}
          />
        )}
      </section>
    </div>
  );
}

function GrupoDocs({
  titulo,
  docs,
  selecao,
  aoEscolher,
}: {
  titulo: string;
  docs: Documento[];
  selecao: Selecao;
  aoEscolher: (id: string) => void;
}) {
  if (docs.length === 0) return null;
  return (
    <div>
      <h2 className="bg-slate-50 px-3 py-1.5 text-xs font-semibold uppercase tracking-wide text-slate-500">{titulo}</h2>
      <ul>
        {docs.map((d) => {
          const ativo = selecao.tipo === 'doc' && selecao.id === d.id;
          return (
            <li key={d.id}>
              <button
                type="button"
                onClick={() => aoEscolher(d.id)}
                aria-current={ativo ? 'true' : undefined}
                className={`flex w-full items-start gap-2 border-b border-slate-100 px-3 py-2.5 text-left hover:bg-slate-50 ${ativo ? 'bg-marca-50 hover:bg-marca-50' : ''}`}
              >
                {d.origem === 'procedimento' ? (
                  <Lock className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-label="Somente leitura" />
                ) : (
                  <FileText className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{d.titulo}</span>
                  <span className="block truncate text-xs text-slate-500">{d.conteudo}</span>
                  {!d.indexado && <span className="mt-0.5 inline-block rounded bg-amber-100 px-1.5 text-[11px] text-amber-900">Aguardando indexação</span>}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Editor({
  documento,
  conteudoInicial = '',
  aviso,
  aoVoltar,
  aoSalvar,
  aoExcluir,
}: {
  documento: Documento | null;
  conteudoInicial?: string;
  aviso: string | null;
  aoVoltar: () => void;
  aoSalvar: (d: Documento, criado: boolean) => void;
  aoExcluir: (id: string) => void;
}) {
  const somenteLeitura = documento?.origem === 'procedimento';
  const [titulo, setTitulo] = useState(documento?.titulo ?? '');
  const [conteudo, setConteudo] = useState(documento?.conteudo ?? conteudoInicial);
  const [salvando, setSalvando] = useState(false);
  const [excluindo, setExcluindo] = useState(false);
  const [confirmando, setConfirmando] = useState(false);
  const [erro, setErro] = useState<string | null>(null);
  const [erroCampos, setErroCampos] = useState<{ titulo?: string; conteudo?: string }>({});

  const alterado = !documento || titulo !== documento.titulo || conteudo !== documento.conteudo;

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    if (salvando || somenteLeitura) return;
    const campos: { titulo?: string; conteudo?: string } = {};
    if (!titulo.trim()) campos.titulo = 'Informe um título.';
    if (!conteudo.trim()) campos.conteudo = 'Escreva o conteúdo.';
    setErroCampos(campos);
    if (campos.titulo || campos.conteudo) return;
    setSalvando(true);
    setErro(null);
    try {
      const corpo = { titulo: titulo.trim(), conteudo: conteudo.trim() };
      const r = documento
        ? await api<{ documento: Documento }>(`/painel/conhecimento/${documento.id}`, { metodo: 'PUT', corpo })
        : await api<{ documento: Documento }>('/painel/conhecimento', { corpo });
      aoSalvar(r.documento, !documento);
    } catch (err) {
      if (err instanceof ErroApi && err.codigo === 'titulo_duplicado') setErroCampos({ titulo: err.message });
      else if (err instanceof ErroApi && err.status === 422) setErro(err.message || 'Confira os campos: título e conteúdo são obrigatórios.');
      else setErro(mensagemDeErro(err, 'Não foi possível salvar.'));
    } finally {
      setSalvando(false);
    }
  }

  async function excluir() {
    if (!documento) return;
    setExcluindo(true);
    setErro(null);
    try {
      await api(`/painel/conhecimento/${documento.id}`, { metodo: 'DELETE' });
      aoExcluir(documento.id);
    } catch (err) {
      setErro(mensagemDeErro(err, 'Não foi possível excluir.'));
      setConfirmando(false);
    } finally {
      setExcluindo(false);
    }
  }

  return (
    <form onSubmit={salvar} className="mx-auto max-w-3xl space-y-4 p-4 md:p-6" noValidate>
      <div className="flex items-center gap-2">
        <button type="button" onClick={aoVoltar} aria-label="Voltar para a lista" className="rounded-lg p-2 text-slate-600 hover:bg-slate-100 md:hidden">
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <h2 className="text-lg font-semibold">{documento ? (somenteLeitura ? 'Documento de procedimento' : 'Editar documento') : 'Novo documento'}</h2>
      </div>

      {aviso && <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-900">{aviso}</p>}

      {somenteLeitura ? (
        <p className="flex gap-2 rounded-lg bg-slate-100 px-3 py-2 text-sm text-slate-700">
          <Lock className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Este documento é gerado automaticamente a partir do cadastro de procedimentos (preço, duração e orientações). Para mudar, altere o procedimento, não o texto aqui.
        </p>
      ) : (
        <p className="rounded-lg bg-sky-50 px-3 py-2 text-sm text-sky-900">
          Ao salvar, a busca da secretária é atualizada na hora: ela passa a responder com este texto. Pode levar alguns segundos.
        </p>
      )}

      <div>
        <label htmlFor="titulo" className="mb-1 block text-sm font-medium">Título</label>
        <input
          id="titulo"
          value={titulo}
          readOnly={somenteLeitura}
          maxLength={200}
          onChange={(e) => setTitulo(e.target.value)}
          aria-invalid={!!erroCampos.titulo}
          aria-describedby={erroCampos.titulo ? 'erro-titulo' : undefined}
          className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm read-only:bg-slate-50"
        />
        {erroCampos.titulo && <p id="erro-titulo" role="alert" className="mt-1 text-sm text-red-700">{erroCampos.titulo}</p>}
      </div>

      <div>
        <label htmlFor="conteudo" className="mb-1 block text-sm font-medium">Conteúdo</label>
        <textarea
          id="conteudo"
          rows={14}
          value={conteudo}
          readOnly={somenteLeitura}
          onChange={(e) => setConteudo(e.target.value)}
          aria-invalid={!!erroCampos.conteudo}
          aria-describedby={erroCampos.conteudo ? 'erro-conteudo' : undefined}
          className="w-full resize-y rounded-lg border border-slate-300 px-3 py-2 font-[inherit] text-sm leading-relaxed read-only:bg-slate-50"
        />
        {erroCampos.conteudo && <p id="erro-conteudo" role="alert" className="mt-1 text-sm text-red-700">{erroCampos.conteudo}</p>}
      </div>

      {erro && <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-800">{erro}</p>}

      {documento && (
        <p className="text-xs text-slate-500">
          Atualizado em {dataCompleta(documento.atualizadoEm)} · {documento.indexado ? 'indexado na busca' : 'ainda não indexado na busca'}
        </p>
      )}

      {!somenteLeitura && (
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="submit"
            disabled={salvando || !alterado}
            className="flex items-center gap-2 rounded-lg bg-marca-600 px-4 py-2 text-sm font-semibold text-white hover:bg-marca-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {salvando ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Save className="h-4 w-4" aria-hidden="true" />}
            {salvando ? 'Salvando e reindexando…' : documento ? 'Salvar alterações' : 'Criar documento'}
          </button>
          {documento && !confirmando && (
            <button
              type="button"
              onClick={() => setConfirmando(true)}
              disabled={salvando}
              className="flex items-center gap-2 rounded-lg border border-red-200 px-4 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
              Excluir
            </button>
          )}
          {documento && confirmando && (
            <span role="alertdialog" aria-label="Confirmar exclusão" className="flex flex-wrap items-center gap-2 rounded-lg bg-red-50 px-3 py-1.5 text-sm text-red-900">
              Excluir “{documento.titulo}”? A secretária deixa de usá-lo.
              <button type="button" onClick={() => void excluir()} disabled={excluindo} className="flex items-center gap-1.5 rounded-md bg-red-600 px-3 py-1 font-semibold text-white hover:bg-red-700 disabled:opacity-60">
                {excluindo && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                Sim, excluir
              </button>
              <button type="button" onClick={() => setConfirmando(false)} disabled={excluindo} className="rounded-md px-3 py-1 font-medium hover:bg-red-100">
                Cancelar
              </button>
            </span>
          )}
        </div>
      )}
    </form>
  );
}
