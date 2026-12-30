import type { Metadata } from 'next';
import { TelaConhecimento } from '@/componentes/conhecimento/tela-conhecimento';

export const metadata: Metadata = { title: 'Conhecimento' };

export default function PaginaConhecimento() {
  return <TelaConhecimento />;
}
