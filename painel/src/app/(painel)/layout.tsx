import { redirect } from 'next/navigation';
import { obterSessao } from '@/lib/servidor';
import { BarraLateral } from '@/componentes/barra-lateral';

export const dynamic = 'force-dynamic';

export default async function LayoutPainel({ children }: { children: React.ReactNode }) {
  const sessao = await obterSessao();
  if (sessao.tipo === 'sem_sessao') redirect('/login');
  if (sessao.tipo === 'api_fora') {
    return (
      <main className="flex min-h-dvh items-center justify-center px-4">
        <div role="alert" className="max-w-md rounded-2xl border border-amber-200 bg-amber-50 p-6 text-center">
          <h1 className="text-lg font-semibold text-amber-900">API indisponível</h1>
          <p className="mt-2 text-sm text-amber-900/80">
            Não foi possível falar com o servidor. Verifique se a API está no ar e recarregue a página.
          </p>
        </div>
      </main>
    );
  }
  const { usuario, clinica } = sessao.eu;
  return (
    <div className="flex h-dvh flex-col md:flex-row">
      <BarraLateral clinica={clinica.nome} usuario={usuario.nome} />
      <main id="conteudo" className="min-h-0 min-w-0 flex-1 overflow-auto">
        {children}
      </main>
    </div>
  );
}
