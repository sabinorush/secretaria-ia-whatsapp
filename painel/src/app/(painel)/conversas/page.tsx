import type { Metadata } from 'next';
import { TelaConversas } from '@/componentes/conversas/tela-conversas';

export const metadata: Metadata = { title: 'Conversas' };

export default function PaginaConversas() {
  return <TelaConversas />;
}
