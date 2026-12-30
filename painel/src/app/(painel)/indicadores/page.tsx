import type { Metadata } from 'next';
import { TelaIndicadores } from '@/componentes/indicadores/tela-indicadores';

export const metadata: Metadata = { title: 'Indicadores' };

export default function PaginaIndicadores() {
  return <TelaIndicadores />;
}
