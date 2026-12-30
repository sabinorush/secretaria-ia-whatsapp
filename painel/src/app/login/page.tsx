import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { obterSessao } from '@/lib/servidor';
import { FormularioLogin } from './formulario';

export const metadata: Metadata = { title: 'Entrar' };
export const dynamic = 'force-dynamic';

export default async function PaginaLogin() {
  const sessao = await obterSessao();
  if (sessao.tipo === 'ok') redirect('/conversas');
  return (
    <main className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-6 text-center">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-2xl bg-marca-600 text-xl font-bold text-white" aria-hidden="true">
            S
          </div>
          <h1 className="text-xl font-semibold">Clínica Demo Sorriso</h1>
          <p className="mt-1 text-sm text-slate-600">Painel da recepção</p>
        </div>
        <FormularioLogin />
      </div>
    </main>
  );
}
