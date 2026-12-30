// Utilitários de fuso horário sem dependências externas (Intl). Todo cálculo de agenda usa o fuso da clínica.

const formatadores = new Map<string, Intl.DateTimeFormat>();
function formatador(fuso: string): Intl.DateTimeFormat {
  let f = formatadores.get(fuso);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: fuso,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatadores.set(fuso, f);
  }
  return f;
}

export interface PartesLocais {
  ano: number;
  mes: number;
  dia: number;
  hora: number;
  minuto: number;
  segundo: number;
}

export function partesLocais(d: Date, fuso: string): PartesLocais {
  const p: Record<string, number> = {};
  for (const parte of formatador(fuso).formatToParts(d)) {
    if (parte.type !== 'literal') p[parte.type] = Number(parte.value);
  }
  return { ano: p.year!, mes: p.month!, dia: p.day!, hora: p.hour!, minuto: p.minute!, segundo: p.second! };
}

/** Diferença local - UTC, em minutos, no instante dado (ex.: -180 para America/Sao_Paulo). */
export function offsetMinutos(d: Date, fuso: string): number {
  const l = partesLocais(d, fuso);
  const comoUtc = Date.UTC(l.ano, l.mes - 1, l.dia, l.hora, l.minuto, l.segundo);
  return Math.round((comoUtc - Math.floor(d.getTime() / 1000) * 1000) / 60000);
}

const dois = (n: number) => String(n).padStart(2, '0');

/** Data local (YYYY-MM-DD) do instante no fuso. */
export function dataLocal(d: Date, fuso: string): string {
  const l = partesLocais(d, fuso);
  return `${l.ano}-${dois(l.mes)}-${dois(l.dia)}`;
}

/** Minutos desde 00:00 local do instante no fuso. */
export function minutosDoDia(d: Date, fuso: string): number {
  const l = partesLocais(d, fuso);
  return l.hora * 60 + l.minuto;
}

/** Instante correspondente a `data` (YYYY-MM-DD) + `minutos` desde 00:00 no fuso da clínica. */
export function instanteLocal(data: string, minutos: number, fuso: string): Date {
  const [a, m, d] = data.split('-').map(Number) as [number, number, number];
  const base = Date.UTC(a, m - 1, d, 0, 0, 0) + minutos * 60000;
  let resultado = base - offsetMinutos(new Date(base), fuso) * 60000;
  // segunda passada: corrige quando o offset muda entre o palpite e o instante real (horário de verão)
  resultado = base - offsetMinutos(new Date(resultado), fuso) * 60000;
  return new Date(resultado);
}

/** ISO 8601 com offset do fuso (ex.: 2026-10-13T09:00:00-03:00). */
export function formatarComOffset(d: Date, fuso: string): string {
  const l = partesLocais(d, fuso);
  const off = offsetMinutos(d, fuso);
  const sinal = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${l.ano}-${dois(l.mes)}-${dois(l.dia)}T${dois(l.hora)}:${dois(l.minuto)}:${dois(l.segundo)}${sinal}${dois(Math.floor(abs / 60))}:${dois(abs % 60)}`;
}

export function somarDias(data: string, dias: number): string {
  const [a, m, d] = data.split('-').map(Number) as [number, number, number];
  const r = new Date(Date.UTC(a, m - 1, d + dias));
  return `${r.getUTCFullYear()}-${dois(r.getUTCMonth() + 1)}-${dois(r.getUTCDate())}`;
}

/** 0 = domingo ... 6 = sábado. */
export function diaDaSemana(data: string): number {
  const [a, m, d] = data.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(a, m - 1, d)).getUTCDay();
}

const CHAVES_DIA = ['dom', 'seg', 'ter', 'qua', 'qui', 'sex', 'sab'] as const;
export const chaveDoDia = (data: string) => CHAVES_DIA[diaDaSemana(data)]!;

/** "HH:MM" ou "HH:MM:SS" -> minutos desde 00:00. */
export function paraMinutos(hora: string): number {
  const [h, m] = hora.split(':').map(Number) as [number, number];
  return h * 60 + m;
}

const NOMES_DIA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado'];
/** "terça-feira, 13/10" */
export function descreverData(data: string): string {
  const [, m, d] = data.split('-');
  return `${NOMES_DIA[diaDaSemana(data)]}, ${d}/${m}`;
}
