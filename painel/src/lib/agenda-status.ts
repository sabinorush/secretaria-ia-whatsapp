import type { StatusConsulta } from './tipos';

/** Cores e rótulos por status (classes Tailwind completas, para o compilador enxergá-las). */
export const STATUS: Record<StatusConsulta, { rotulo: string; cartao: string; ponto: string }> = {
  agendada: {
    rotulo: 'Agendada',
    cartao: 'border-sky-300 bg-sky-50 text-sky-950 hover:bg-sky-100',
    ponto: 'bg-sky-500',
  },
  confirmada: {
    rotulo: 'Confirmada',
    cartao: 'border-emerald-300 bg-emerald-50 text-emerald-950 hover:bg-emerald-100',
    ponto: 'bg-emerald-500',
  },
  cancelada: {
    rotulo: 'Cancelada',
    cartao: 'border-slate-300 bg-slate-100 text-slate-500 line-through opacity-60 hover:opacity-90',
    ponto: 'bg-slate-400',
  },
  faltou: {
    rotulo: 'Faltou',
    cartao: 'border-rose-300 bg-rose-50 text-rose-950 hover:bg-rose-100',
    ponto: 'bg-rose-500',
  },
};
