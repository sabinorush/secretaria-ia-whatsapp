/** Erro de regra de negócio com o status HTTP correspondente. */
export class ErroNegocio extends Error {
  constructor(
    public readonly status: number,
    mensagem: string,
  ) {
    super(mensagem);
    this.name = 'ErroNegocio';
  }
}

/**
 * Erro de regra de negócio da agenda. Vira `{ erro: <codigo>, mensagem, ...extras }`, com a
 * mensagem em português pronta para o agente ler.
 */
export class ErroAgenda extends Error {
  constructor(
    public readonly status: number,
    public readonly codigo: string,
    mensagem: string,
    public readonly extras: Record<string, unknown> = {},
  ) {
    super(mensagem);
    this.name = 'ErroAgenda';
  }
}
