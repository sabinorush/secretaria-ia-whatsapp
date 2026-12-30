'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { BarChart3, BookOpen, CalendarDays, LogOut, MessageSquare, Smartphone } from 'lucide-react';
import { api } from '@/lib/api';
import { iniciais } from '@/lib/formatar';

const SECOES = [
  { href: '/conversas', rotulo: 'Conversas', Icone: MessageSquare },
  { href: '/agenda', rotulo: 'Agenda', Icone: CalendarDays },
  { href: '/indicadores', rotulo: 'Indicadores', Icone: BarChart3 },
  { href: '/conhecimento', rotulo: 'Conhecimento', Icone: BookOpen },
  { href: '/simulador', rotulo: 'Simulador', Icone: Smartphone },
];

export function BarraLateral({ clinica, usuario }: { clinica: string; usuario: string }) {
  const caminho = usePathname();

  async function sair() {
    try {
      await api('/painel/logout', { metodo: 'POST' });
    } catch {
      /* mesmo com falha, volta ao login; o cookie expira ou é recusado */
    }
    window.location.assign('/login');
  }

  return (
    <aside className="flex shrink-0 flex-col border-b border-slate-200 bg-white md:w-60 md:border-b-0 md:border-r">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:absolute focus:z-50 focus:m-2 focus:rounded focus:bg-white focus:px-3 focus:py-2">
        Pular para o conteúdo
      </a>
      <div className="flex items-center gap-3 px-4 py-3 md:py-5">
        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-marca-600 text-sm font-bold text-white" aria-hidden="true">
          S
        </div>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold">{clinica}</p>
          <p className="text-xs text-slate-500">Painel da recepção</p>
        </div>
        <button
          type="button"
          onClick={sair}
          aria-label="Sair"
          className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800 md:hidden"
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>

      <nav aria-label="Seções" className="grid grid-cols-5 gap-1 px-2 pb-2 md:flex md:flex-1 md:flex-col md:pb-0">
        {SECOES.map(({ href, rotulo, Icone }) => {
          const ativo = caminho === href || caminho.startsWith(`${href}/`);
          return (
            <Link
              key={href}
              href={href}
              aria-current={ativo ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 text-[11px] font-medium md:flex-row md:justify-start md:gap-2.5 md:px-3 md:py-2 md:text-sm ${
                ativo ? 'bg-marca-50 text-marca-900' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <Icone className={`h-4 w-4 ${ativo ? 'text-marca-600' : ''}`} aria-hidden="true" />
              {rotulo}
            </Link>
          );
        })}
      </nav>

      <div className="hidden items-center gap-3 border-t border-slate-200 px-4 py-3 md:flex">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-slate-200 text-xs font-semibold text-slate-700" aria-hidden="true">
          {iniciais(usuario)}
        </div>
        <p className="min-w-0 flex-1 truncate text-sm text-slate-700">{usuario}</p>
        <button
          type="button"
          onClick={sair}
          aria-label="Sair"
          title="Sair"
          className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
        >
          <LogOut className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </aside>
  );
}
