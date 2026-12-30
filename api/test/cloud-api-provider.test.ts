import { describe, expect, it } from 'vitest';
import { CloudApiProvider } from '../src/providers/whatsapp/CloudApiProvider.js';
import { payloadTexto } from './ajuda.js';

const provider = new CloudApiProvider({ token: 't', phoneNumberId: '123', versaoGraph: 'v23.0' });

function comMensagem(msg: Record<string, unknown>) {
  const p = payloadTexto('5511999990001', 'x');
  (p.entry[0]!.changes[0]!.value as { messages: unknown[] }).messages = [
    { from: '5511999990001', id: 'wamid.X', timestamp: '1700000000', ...msg },
  ];
  return p;
}

describe('CloudApiProvider.receberWebhook', () => {
  it('normaliza mensagem de texto', () => {
    const [m, ...resto] = provider.receberWebhook(payloadTexto('5511999990001', 'Olá!', 'wamid.A'));
    expect(resto).toHaveLength(0);
    expect(m).toMatchObject({
      telefone: '5511999990001',
      nomePerfil: 'Fulano Perfil',
      texto: 'Olá!',
      whatsappMessageId: 'wamid.A',
      tipoOriginal: 'text',
      phoneNumberId: '123456',
      telefoneExibicao: '15551234567',
    });
    expect(m?.enviadaEm?.toISOString()).toBe('2023-11-14T22:13:20.000Z');
  });

  it('trata resposta de botão interativo como texto', () => {
    const [m] = provider.receberWebhook(
      comMensagem({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: 'confirmar', title: 'Confirmar' } } }),
    );
    expect(m?.texto).toBe('Confirmar');
  });

  it('trata botão de template (type=button) como texto', () => {
    const [m] = provider.receberWebhook(comMensagem({ type: 'button', button: { text: 'Remarcar', payload: 'remarcar' } }));
    expect(m?.texto).toBe('Remarcar');
  });

  it('trata resposta de lista como texto', () => {
    const [m] = provider.receberWebhook(
      comMensagem({ type: 'interactive', interactive: { type: 'list_reply', list_reply: { id: '1', title: 'Limpeza' } } }),
    );
    expect(m?.texto).toBe('Limpeza');
  });

  it('converte tipos não suportados em texto marcador', () => {
    const [audio] = provider.receberWebhook(comMensagem({ type: 'audio', audio: { id: 'm1' } }));
    expect(audio?.texto).toBe('[mensagem de áudio não suportada]');
    const [img] = provider.receberWebhook(comMensagem({ type: 'image', image: { id: 'm2' } }));
    expect(img?.texto).toBe('[imagem não suportada]');
    const [outro] = provider.receberWebhook(comMensagem({ type: 'order' }));
    expect(outro?.texto).toContain('não suportada');
  });

  it('ignora eventos de status', () => {
    const status = {
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            { field: 'messages', value: { metadata: { phone_number_id: '1' }, statuses: [{ id: 'wamid.S', status: 'delivered', recipient_id: '5511' }] } },
          ],
        },
      ],
    };
    expect(provider.receberWebhook(status)).toEqual([]);
  });

  it('tolera payloads malformados', () => {
    expect(provider.receberWebhook(null)).toEqual([]);
    expect(provider.receberWebhook({ entry: 'x' })).toEqual([]);
    expect(provider.receberWebhook({ entry: [{ changes: [{ value: { messages: [null, { from: 1 }] } }] }] })).toEqual([]);
  });
});

describe('CloudApiProvider.enviarTexto', () => {
  it('chama a Graph API com bearer e corpo corretos', async () => {
    let chamada: { url: string; init: RequestInit } | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      chamada = { url, init };
      return new Response(JSON.stringify({ messages: [{ id: 'wamid.SAIDA' }] }), { status: 200 });
    }) as unknown as typeof fetch;
    const p = new CloudApiProvider({ token: 'tok', phoneNumberId: '999', versaoGraph: 'v23.0', fetchImpl });
    const r = await p.enviarTexto('5511999990001', 'Oi');
    expect(r.whatsappMessageId).toBe('wamid.SAIDA');
    expect(chamada?.url).toBe('https://graph.facebook.com/v23.0/999/messages');
    expect((chamada?.init.headers as Record<string, string>).Authorization).toBe('Bearer tok');
    expect(JSON.parse(chamada?.init.body as string)).toMatchObject({
      messaging_product: 'whatsapp',
      to: '5511999990001',
      type: 'text',
      text: { body: 'Oi' },
    });
  });

  it('lança erro quando a Graph API recusa', async () => {
    const fetchImpl = (async () =>
      new Response(JSON.stringify({ error: { message: 'token inválido' } }), { status: 401 })) as unknown as typeof fetch;
    const p = new CloudApiProvider({ token: 'x', phoneNumberId: '1', versaoGraph: 'v23.0', fetchImpl });
    await expect(p.enviarTexto('1', 'a')).rejects.toThrow(/401/);
  });
});
