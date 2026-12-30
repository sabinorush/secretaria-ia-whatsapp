/** Formatações de exibição (pt-BR). */

export const ROTULO_MOTIVO: Record<string, string> = {
  pedido_paciente: 'Pedido do paciente',
  urgencia: 'Urgência',
  reclamacao: 'Reclamação',
  duvida_clinica: 'Dúvida clínica',
  nao_entendi: 'Bot não entendeu',
  outro: 'Outro motivo',
  assumida_painel: 'Assumida pela recepção',
};

export function rotuloMotivo(motivo: string | null): string {
  if (!motivo) return 'Sem motivo informado';
  return ROTULO_MOTIVO[motivo] ?? motivo.replace(/_/g, ' ');
}

export function formatarTelefone(tel: string): string {
  const d = tel.replace(/\D/g, '');
  if (d.length === 13 && d.startsWith('55')) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 9)}-${d.slice(9)}`;
  if (d.length === 12 && d.startsWith('55')) return `+55 (${d.slice(2, 4)}) ${d.slice(4, 8)}-${d.slice(8)}`;
  return d ? `+${d}` : tel;
}

export function nomeOuTelefone(p: { nome: string | null; telefone: string }): string {
  return p.nome?.trim() || formatarTelefone(p.telefone);
}

export function iniciais(nome: string): string {
  const partes = nome.trim().split(/\s+/).filter(Boolean);
  if (partes.length === 0) return '?';
  const a = partes[0]![0] ?? '';
  const b = partes.length > 1 ? (partes[partes.length - 1]![0] ?? '') : '';
  return (a + b).toUpperCase();
}

const dia = new Intl.DateTimeFormat('pt-BR', { day: '2-digit', month: '2-digit' });
const hora = new Intl.DateTimeFormat('pt-BR', { hour: '2-digit', minute: '2-digit' });
const diaLongo = new Intl.DateTimeFormat('pt-BR', { weekday: 'long', day: '2-digit', month: 'long' });

/** Hora se for hoje, "ontem" ou dd/mm. */
export function horarioCurto(iso: string | null, agora = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (d.toDateString() === agora.toDateString()) return hora.format(d);
  const ontem = new Date(agora);
  ontem.setDate(ontem.getDate() - 1);
  if (d.toDateString() === ontem.toDateString()) return 'ontem';
  return dia.format(d);
}

export function horaMensagem(iso: string): string {
  return hora.format(new Date(iso));
}

export function dataCompleta(iso: string): string {
  return `${dia.format(new Date(iso))} ${hora.format(new Date(iso))}`;
}

export function rotuloDiaMensagem(iso: string, agora = new Date()): string {
  const d = new Date(iso);
  if (d.toDateString() === agora.toDateString()) return 'Hoje';
  const ontem = new Date(agora);
  ontem.setDate(ontem.getDate() - 1);
  if (d.toDateString() === ontem.toDateString()) return 'Ontem';
  return diaLongo.format(d);
}
