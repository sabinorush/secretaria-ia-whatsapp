/** Dados de um evento no calendário externo (espelho da consulta). */
export interface EventoAgenda {
  titulo: string;
  descricao: string;
  inicio: Date;
  fim: Date;
  /** Fuso da clínica (IANA) em que o evento é exibido. */
  fuso: string;
}

/**
 * Espelho da agenda em um calendário externo. O Postgres é a fonte de verdade: nada aqui decide
 * disponibilidade, e falhas não podem desfazer um agendamento (a sincronização é reprocessada).
 */
export interface AgendaProvider {
  /** Indica se o provider espelha de fato (o nulo devolve falso). */
  readonly ativo: boolean;
  /** Cria o evento e devolve o id externo. */
  criarEvento(calendarioId: string, evento: EventoAgenda): Promise<string>;
  /** Atualiza horário/descrição de um evento existente. */
  moverEvento(calendarioId: string, eventoId: string, evento: EventoAgenda): Promise<void>;
  /** Remove o evento (inexistente = sucesso). */
  removerEvento(calendarioId: string, eventoId: string): Promise<void>;
}

/** Provider usado sem credenciais: não espelha nada. */
export class AgendaNula implements AgendaProvider {
  readonly ativo = false;
  async criarEvento(): Promise<string> {
    throw new Error('Nenhum provider de agenda configurado');
  }
  async moverEvento(): Promise<void> {}
  async removerEvento(): Promise<void> {}
}
