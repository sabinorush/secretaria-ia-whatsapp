import type { BotaoTemplate, MensagemRecebida, ResultadoEnvio, WhatsAppProvider } from './WhatsAppProvider.js';

export interface OpcoesCloudApi {
  token: string;
  phoneNumberId: string;
  versaoGraph: string;
  /** Injetável para testes. */
  fetchImpl?: typeof fetch;
}

type Obj = Record<string, unknown>;
const ehObjeto = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const texto = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);

/** Marcadores para tipos que o case não processa (o agente enxerga o texto, não a mídia). */
const MARCADORES: Record<string, string> = {
  audio: '[mensagem de áudio não suportada]',
  image: '[imagem não suportada]',
  video: '[vídeo não suportado]',
  document: '[documento não suportado]',
  sticker: '[figurinha não suportada]',
  location: '[localização não suportada]',
  contacts: '[contato não suportado]',
  reaction: '[reação não suportada]',
};

/** Id do botão tocado: `button.payload` (resposta de template) ou `interactive.button_reply.id`. */
function extrairBotaoId(msg: Obj): string | undefined {
  if (msg.type === 'button' && ehObjeto(msg.button)) return texto(msg.button.payload);
  if (msg.type === 'interactive' && ehObjeto(msg.interactive) && ehObjeto(msg.interactive.button_reply)) {
    return texto(msg.interactive.button_reply.id);
  }
  return undefined;
}

function extrairTexto(msg: Obj): string {
  const tipo = texto(msg.type) ?? 'desconhecido';
  if (tipo === 'text' && ehObjeto(msg.text) && texto(msg.text.body)) return msg.text.body as string;

  if (tipo === 'button' && ehObjeto(msg.button)) {
    return texto(msg.button.text) ?? texto(msg.button.payload) ?? '[botão sem texto]';
  }

  if (tipo === 'interactive' && ehObjeto(msg.interactive)) {
    const i = msg.interactive;
    const resposta = ehObjeto(i.button_reply) ? i.button_reply : ehObjeto(i.list_reply) ? i.list_reply : undefined;
    if (resposta) return texto(resposta.title) ?? texto(resposta.id) ?? '[resposta sem texto]';
  }

  return MARCADORES[tipo] ?? `[mensagem do tipo "${tipo}" não suportada]`;
}

export class CloudApiProvider implements WhatsAppProvider {
  readonly nome = 'cloud' as const;
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly opcoes: OpcoesCloudApi) {
    this.fetchImpl = opcoes.fetchImpl ?? fetch;
  }

  private async enviar(corpo: Obj): Promise<ResultadoEnvio> {
    const { token, phoneNumberId, versaoGraph } = this.opcoes;
    if (!token || !phoneNumberId) {
      throw new Error('WHATSAPP_TOKEN e WHATSAPP_PHONE_NUMBER_ID são obrigatórios para o provider cloud');
    }
    const resposta = await this.fetchImpl(`https://graph.facebook.com/${versaoGraph}/${phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', ...corpo }),
    });
    const json = (await resposta.json().catch(() => ({}))) as Obj;
    if (!resposta.ok) {
      throw new Error(`Graph API respondeu ${resposta.status}: ${JSON.stringify(json.error ?? json)}`);
    }
    const mensagens = Array.isArray(json.messages) ? json.messages : [];
    const primeira = mensagens[0];
    return { whatsappMessageId: ehObjeto(primeira) ? texto(primeira.id) : undefined };
  }

  enviarTexto(para: string, textoMensagem: string): Promise<ResultadoEnvio> {
    return this.enviar({ to: para, type: 'text', text: { body: textoMensagem, preview_url: false } });
  }

  /**
   * Template aprovado. `parametros` preenchem as variáveis {{1}}.. do corpo; `botoes` são quick replies do
   * template (na ordem cadastrada na Meta): o `id` volta no webhook como `button.payload`.
   */
  enviarTemplate(
    para: string,
    template: string,
    idioma: string,
    parametros: string[] = [],
    botoes: BotaoTemplate[] = [],
  ): Promise<ResultadoEnvio> {
    const componentes: Obj[] = [];
    if (parametros.length > 0) {
      componentes.push({ type: 'body', parameters: parametros.map((t) => ({ type: 'text', text: t })) });
    }
    botoes.forEach((b, i) => {
      componentes.push({ type: 'button', sub_type: 'quick_reply', index: String(i), parameters: [{ type: 'payload', payload: b.id }] });
    });
    return this.enviar({
      to: para,
      type: 'template',
      template: { name: template, language: { code: idioma }, ...(componentes.length > 0 ? { components: componentes } : {}) },
    });
  }

  receberWebhook(payload: unknown): MensagemRecebida[] {
    const resultado: MensagemRecebida[] = [];
    if (!ehObjeto(payload) || !Array.isArray(payload.entry)) return resultado;

    for (const entrada of payload.entry) {
      if (!ehObjeto(entrada) || !Array.isArray(entrada.changes)) continue;
      for (const mudanca of entrada.changes) {
        if (!ehObjeto(mudanca) || !ehObjeto(mudanca.value)) continue;
        const valor = mudanca.value;
        // Eventos de status (sent/delivered/read) chegam sem "messages" e são ignorados.
        if (!Array.isArray(valor.messages)) continue;

        const metadata = ehObjeto(valor.metadata) ? valor.metadata : {};
        const contatos = Array.isArray(valor.contacts) ? valor.contacts.filter(ehObjeto) : [];
        const nomes = new Map<string, string>();
        for (const c of contatos) {
          const nome = ehObjeto(c.profile) ? texto(c.profile.name) : undefined;
          if (texto(c.wa_id) && nome) nomes.set(c.wa_id as string, nome);
        }

        for (const msg of valor.messages) {
          if (!ehObjeto(msg)) continue;
          const de = texto(msg.from);
          const id = texto(msg.id);
          if (!de || !id) continue;
          const segundos = Number(msg.timestamp);
          resultado.push({
            telefone: de.replace(/\D/g, ''),
            nomePerfil: nomes.get(de),
            texto: extrairTexto(msg),
            whatsappMessageId: id,
            tipoOriginal: texto(msg.type) ?? 'desconhecido',
            botaoId: extrairBotaoId(msg),
            phoneNumberId: texto(metadata.phone_number_id),
            telefoneExibicao: texto(metadata.display_phone_number),
            enviadaEm: Number.isFinite(segundos) && segundos > 0 ? new Date(segundos * 1000) : undefined,
          });
        }
      }
    }
    return resultado;
  }
}
