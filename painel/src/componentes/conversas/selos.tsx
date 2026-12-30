import { Bot, UserRound } from 'lucide-react';
import type { Modo } from '@/lib/tipos';
import type { EstadoLigacao } from '@/lib/use-eventos';

export function SeloModo({ modo }: { modo: Modo }) {
  return modo === 'bot' ? (
    <span className="inline-flex items-center gap-1 rounded-full bg-sky-100 px-2 py-0.5 text-[11px] font-semibold text-sky-900">
      <Bot className="h-3 w-3" aria-hidden="true" />
      Bot
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-900">
      <UserRound className="h-3 w-3" aria-hidden="true" />
      Humano
    </span>
  );
}

export function SeloAguardando() {
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-white">
      Aguardando você
    </span>
  );
}

export function IndicadorLigacao({ estado }: { estado: EstadoLigacao }) {
  const ok = estado === 'ao_vivo';
  return (
    <div
      role="status"
      className="flex items-center gap-1.5 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-600"
    >
      <span
        className={`h-2 w-2 rounded-full ${ok ? 'bg-emerald-500' : 'bg-amber-500'}`}
        style={ok ? undefined : { animation: 'piscar 1s infinite' }}
        aria-hidden="true"
      />
      {ok ? 'Ao vivo' : estado === 'conectando' ? 'Conectando…' : 'Reconectando…'}
    </div>
  );
}
