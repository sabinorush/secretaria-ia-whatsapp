import { AlertTriangle, Loader2 } from 'lucide-react';

export function Carregando({ texto = 'Carregando…' }: { texto?: string }) {
  return (
    <div role="status" className="flex items-center justify-center gap-2 p-8 text-sm text-slate-500">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
      {texto}
    </div>
  );
}

export function Vazio({ titulo, texto, icone }: { titulo: string; texto?: string; icone?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 p-8 text-center">
      {icone && <div className="text-slate-400">{icone}</div>}
      <p className="text-sm font-medium text-slate-700">{titulo}</p>
      {texto && <p className="max-w-xs text-sm text-slate-500">{texto}</p>}
    </div>
  );
}

export function Erro({ texto, aoTentarDeNovo }: { texto: string; aoTentarDeNovo?: () => void }) {
  return (
    <div role="alert" className="flex flex-col items-center justify-center gap-3 p-8 text-center">
      <AlertTriangle className="h-6 w-6 text-red-500" aria-hidden="true" />
      <p className="max-w-sm text-sm text-slate-700">{texto}</p>
      {aoTentarDeNovo && (
        <button
          type="button"
          onClick={aoTentarDeNovo}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-sm font-medium hover:bg-slate-50"
        >
          Tentar de novo
        </button>
      )}
    </div>
  );
}

export function CabecalhoPagina({ titulo, descricao, children }: { titulo: string; descricao?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h1 className="text-xl font-semibold">{titulo}</h1>
        {descricao && <p className="mt-0.5 text-sm text-slate-600">{descricao}</p>}
      </div>
      {children}
    </div>
  );
}
