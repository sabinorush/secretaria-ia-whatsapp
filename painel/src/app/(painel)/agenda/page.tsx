import type { Metadata } from 'next';
import { TelaAgenda } from '@/componentes/agenda/tela-agenda';

export const metadata: Metadata = { title: 'Agenda' };

export default function PaginaAgenda() {
  return <TelaAgenda />;
}
