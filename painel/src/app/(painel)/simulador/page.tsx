import type { Metadata } from 'next';
import { TelaSimulador } from '@/componentes/simulador/tela-simulador';

export const metadata: Metadata = { title: 'Simulador' };

export default function PaginaSimulador() {
  return <TelaSimulador />;
}
