/** Mensagem recebida já normalizada, independente do fornecedor. */
export interface MensagemRecebida {
  /** Telefone do paciente, só dígitos com DDI (ex.: 5511999990001). */
  telefone: string;
  /** Nome do perfil no WhatsApp, quando informado. */
  nomePerfil?: string;
  texto: string;
  /** Id da mensagem na Meta (idempotência); nulo no simulador. */
  whatsappMessageId: string | null;
  /** Tipo original da Meta (text, interactive, button, audio...). */
  tipoOriginal: string;
  /** Identificadores do número da clínica que recebeu a mensagem (para resolver a clínica). */
  phoneNumberId?: string;
  telefoneExibicao?: string;
  /** Momento em que a mensagem foi enviada, segundo o fornecedor. */
  enviadaEm?: Date;
  /** Id/payload do botão tocado (resposta de template `button` ou `interactive.button_reply`). */
  botaoId?: string;
}

/** Botão de resposta rápida (quick reply) de um template. */
export interface BotaoTemplate {
  id: string;
  titulo: string;
}

export interface ResultadoEnvio {
  /** Id da mensagem gerado pelo fornecedor, quando houver. */
  whatsappMessageId?: string;
}

export interface WhatsAppProvider {
  readonly nome: 'cloud' | 'simulador';
  enviarTexto(para: string, texto: string): Promise<ResultadoEnvio>;
  enviarTemplate(
    para: string,
    template: string,
    idioma: string,
    parametros?: string[],
    botoes?: BotaoTemplate[],
  ): Promise<ResultadoEnvio>;
  /** Normaliza o payload bruto do webhook em uma lista de mensagens recebidas (eventos de status são ignorados). */
  receberWebhook(payload: unknown): MensagemRecebida[];
}
