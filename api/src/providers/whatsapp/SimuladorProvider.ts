import type { MensagemRecebida, ResultadoEnvio, WhatsAppProvider } from './WhatsAppProvider.js';

/**
 * Provider de demonstração: não chama a Meta. O "envio" é apenas o registro da mensagem
 * no banco, que o serviço de resposta já faz; o chat web lê o histórico por polling.
 */
export class SimuladorProvider implements WhatsAppProvider {
  readonly nome = 'simulador' as const;

  async enviarTexto(): Promise<ResultadoEnvio> {
    return {};
  }

  async enviarTemplate(): Promise<ResultadoEnvio> {
    return {};
  }

  /** O simulador não tem webhook: as mensagens entram por POST /simulador/mensagens. */
  receberWebhook(): MensagemRecebida[] {
    return [];
  }
}
