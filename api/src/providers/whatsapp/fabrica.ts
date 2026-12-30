import type { Env } from '../../config.js';
import { CloudApiProvider } from './CloudApiProvider.js';
import { SimuladorProvider } from './SimuladorProvider.js';
import type { WhatsAppProvider } from './WhatsAppProvider.js';

export type NomeProvider = WhatsAppProvider['nome'];

/** Resolve o provider pelo campo `conversas.provider`. */
export function criarFabricaProviders(env: Env): (nome: NomeProvider) => WhatsAppProvider {
  const simulador = new SimuladorProvider();
  const cloud = new CloudApiProvider({
    token: env.WHATSAPP_TOKEN,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID,
    versaoGraph: env.WHATSAPP_GRAPH_VERSION,
  });
  return (nome) => (nome === 'cloud' ? cloud : simulador);
}

export type FabricaProviders = ReturnType<typeof criarFabricaProviders>;
