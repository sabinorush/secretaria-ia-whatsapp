/** Lógica pura da tela de Indicadores e da confirmação D-1 (sem React). */
import type { Indicadores, SituacaoConfirmacao } from './tipos';

export const PERIODOS = [7, 30, 90] as const;

/** Taxa 0..1 -> "73%"; nula/inválida -> "sem dados" (nunca "0%" nem "NaN"). */
export function formatarTaxa(taxa: number | null | undefined): string {
  if (taxa === null || taxa === undefined || !Number.isFinite(taxa)) return 'sem dados';
  return `${Math.round(Math.min(Math.max(taxa, 0), 1) * 100)}%`;
}

function dataBR(iso: string): string {
  const [, m, d] = iso.split('-');
  return `${d}/${m}`;
}

export function formatarPeriodo(p: Indicadores['periodo']): string {
  return `${dataBR(p.inicio)} a ${dataBR(p.fim)} (${p.dias} dias)`;
}

export type BarraGrafico = { data: string; rotulo: string; valor: number; altura: number };
export type SerieGrafico = { barras: BarraGrafico[]; maximo: number; total: number; vazio: boolean };

/** Prepara as barras: altura em 0..1 relativa ao maior valor; período todo zerado vira `vazio`. */
export function prepararSerie(porDia: { data: string; criados: number }[]): SerieGrafico {
  const total = porDia.reduce((s, d) => s + d.criados, 0);
  const maximo = porDia.reduce((m, d) => Math.max(m, d.criados), 0);
  return {
    barras: porDia.map((d) => ({
      data: d.data,
      rotulo: dataBR(d.data),
      valor: d.criados,
      altura: maximo > 0 ? d.criados / maximo : 0,
    })),
    maximo,
    total,
    vazio: total === 0,
  };
}

export const ROTULO_SITUACAO: Record<SituacaoConfirmacao, string> = {
  nao_enviada: 'Confirmação não enviada',
  aguardando: 'Aguardando resposta',
  sem_resposta: 'Sem resposta',
  confirmada: 'Confirmada pelo paciente',
  remarcacao_pedida: 'Pediu para remarcar',
};

/** Rótulo curto para o cartão da agenda; `nao_enviada` não ganha selo. */
export const ROTULO_SITUACAO_CURTO: Record<SituacaoConfirmacao, string | null> = {
  nao_enviada: null,
  aguardando: 'Aguardando',
  sem_resposta: 'Sem resposta',
  confirmada: 'Confirmou',
  remarcacao_pedida: 'Quer remarcar',
};

export function contarSemResposta(consultas: { status: string; confirmacao?: { situacao: SituacaoConfirmacao } }[]): number {
  return consultas.filter((c) => c.status !== 'cancelada' && c.confirmacao?.situacao === 'sem_resposta').length;
}

export function textoSemResposta(n: number): string {
  if (n === 0) return 'Nenhuma consulta sem resposta';
  return n === 1 ? '1 consulta sem resposta' : `${n} consultas sem resposta`;
}

/**
 * Botões de uma mensagem do simulador só valem enquanto o paciente não respondeu depois dela.
 * `indice` é a posição da mensagem na lista cronológica.
 */
export function botoesHabilitados(mensagens: { autor: string }[], indice: number): boolean {
  return !mensagens.slice(indice + 1).some((m) => m.autor === 'paciente');
}

export function resumoEnvio(r: { enviadas: number; ignoradas: number; falhas: number }): string {
  const p = (n: number, s: string, pl: string) => `${n} ${n === 1 ? s : pl}`;
  return `${p(r.enviadas, 'enviada', 'enviadas')}, ${p(r.ignoradas, 'ignorada', 'ignoradas')}, ${p(r.falhas, 'falha', 'falhas')}.`;
}
