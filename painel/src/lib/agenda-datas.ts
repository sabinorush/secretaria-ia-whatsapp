/** Datas da agenda sempre no fuso da clínica (nunca no do navegador). */

/** Partes de um instante em um fuso IANA. */
export function partesNoFuso(iso: string | Date, fuso: string) {
  const d = typeof iso === 'string' ? new Date(iso) : iso;
  const f = new Intl.DateTimeFormat('en-CA', {
    timeZone: fuso,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  const hora = Number(p.hour);
  const minuto = Number(p.minute);
  return { data: `${p.year}-${p.month}-${p.day}`, hora, minuto, minutosDoDia: hora * 60 + minuto };
}

/** "YYYY-MM-DD" do instante no fuso. */
export function diaNoFuso(iso: string | Date, fuso: string): string {
  return partesNoFuso(iso, fuso).data;
}

export function formatarHora(iso: string, fuso: string): string {
  const p = partesNoFuso(iso, fuso);
  return `${String(p.hora).padStart(2, '0')}:${String(p.minuto).padStart(2, '0')}`;
}

function partes(data: string): [number, number, number] {
  const [a, m, d] = data.split('-').map(Number) as [number, number, number];
  return [a, m, d];
}

/** Soma dias a uma data "YYYY-MM-DD" (aritmética de calendário, sem fuso). */
export function somarDias(data: string, dias: number): string {
  const [a, m, d] = partes(data);
  return new Date(Date.UTC(a, m - 1, d + dias)).toISOString().slice(0, 10);
}

/** Dia da semana de "YYYY-MM-DD": 0 = domingo. */
export function diaDaSemana(data: string): number {
  const [a, m, d] = partes(data);
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

/** Segunda-feira da semana que contém a data. */
export function inicioDaSemana(data: string): string {
  return somarDias(data, -((diaDaSemana(data) + 6) % 7));
}

/** Os 7 dias (segunda a domingo) a partir da segunda dada. */
export function diasDaSemana(segunda: string): string[] {
  return Array.from({ length: 7 }, (_, i) => somarDias(segunda, i));
}

const NOMES_DIA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sáb'];
export function nomeCurtoDia(data: string): string {
  return NOMES_DIA[diaDaSemana(data)]!;
}

export function formatarDiaMes(data: string): string {
  const [, m, d] = data.split('-');
  return `${d}/${m}`;
}

export function formatarDataLonga(data: string): string {
  const [a, m, d] = partes(data);
  return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(Date.UTC(a, m - 1, d)));
}

/** Data de hoje no fuso da clínica. */
export function hojeNoFuso(fuso: string, agora: Date = new Date()): string {
  return diaNoFuso(agora, fuso);
}
