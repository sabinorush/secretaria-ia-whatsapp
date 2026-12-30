import { eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { conversas, mensagens, pacientes } from '../src/db/schema.js';
import { assinar, criarAmbiente, criarFilaFalsa, env, payloadTexto } from './ajuda.js';

const { fila, chamadas } = criarFilaFalsa();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;

beforeAll(async () => {
  amb = await criarAmbiente({ fila });
});
afterAll(async () => {
  await amb.encerrar();
});

async function postarWebhook(payload: unknown, assinatura?: string | null) {
  const corpo = JSON.stringify(payload);
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (assinatura !== null) headers['x-hub-signature-256'] = assinatura ?? assinar(corpo);
  const res = await amb.app.inject({ method: 'POST', url: '/webhook', headers, payload: corpo });
  await amb.app.aguardarProcessamentos();
  return res;
}

async function mensagensDoTelefone(telefone: string) {
  const [p] = await amb.db.select().from(pacientes).where(eq(pacientes.telefone, telefone));
  if (!p) return [];
  const cs = await amb.db.select().from(conversas).where(eq(conversas.paciente_id, p.id));
  if (cs.length === 0) return [];
  return amb.db.select().from(mensagens).where(inArray(mensagens.conversa_id, cs.map((c) => c.id)));
}

describe('GET /webhook (verificação)', () => {
  const url = '/webhook?hub.mode=subscribe&hub.challenge=12345';

  it('devolve o challenge com o verify token correto', async () => {
    const res = await amb.app.inject({ method: 'GET', url: `${url}&hub.verify_token=${env.WHATSAPP_VERIFY_TOKEN}` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('12345');
  });

  it('recusa token errado, ausente ou modo diferente de subscribe', async () => {
    expect((await amb.app.inject({ method: 'GET', url: `${url}&hub.verify_token=errado` })).statusCode).toBe(403);
    expect((await amb.app.inject({ method: 'GET', url })).statusCode).toBe(403);
    const modo = await amb.app.inject({
      method: 'GET',
      url: `/webhook?hub.mode=unsubscribe&hub.challenge=1&hub.verify_token=${env.WHATSAPP_VERIFY_TOKEN}`,
    });
    expect(modo.statusCode).toBe(403);
  });
});

describe('POST /webhook', () => {
  it('rejeita assinatura inválida, ausente ou calculada com outro segredo (401) sem gravar nada', async () => {
    const tel = amb.novoTelefone();
    const payload = payloadTexto(tel, 'não deve gravar');
    expect((await postarWebhook(payload, 'sha256=' + '0'.repeat(64))).statusCode).toBe(401);
    expect((await postarWebhook(payload, null)).statusCode).toBe(401);
    expect((await postarWebhook(payload, assinar(JSON.stringify(payload), 'outro-segredo'))).statusCode).toBe(401);
    expect((await postarWebhook(payload, 'lixo')).statusCode).toBe(401);
    expect(await mensagensDoTelefone(tel)).toHaveLength(0);
  });

  it('assinatura calculada sobre corpo diferente do enviado é rejeitada', async () => {
    const tel = amb.novoTelefone();
    const payload = payloadTexto(tel, 'original');
    const res = await postarWebhook(payload, assinar(JSON.stringify(payloadTexto(tel, 'adulterada'))));
    expect(res.statusCode).toBe(401);
  });

  it('grava paciente, conversa e mensagem com assinatura válida e enfileira', async () => {
    const tel = amb.novoTelefone();
    const antes = chamadas.length;
    const res = await postarWebhook(payloadTexto(tel, 'Quero marcar uma limpeza', 'wamid.GRAVA.' + tel));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ status: 'ok' });

    const msgs = await mensagensDoTelefone(tel);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatchObject({
      autor: 'paciente',
      conteudo: 'Quero marcar uma limpeza',
      whatsapp_message_id: 'wamid.GRAVA.' + tel,
      processada_em: null,
    });

    const [conv] = await amb.db.select().from(conversas).where(eq(conversas.id, msgs[0]!.conversa_id));
    expect(conv).toMatchObject({ provider: 'cloud', modo: 'bot' });
    // janela de 24h
    const horas = (conv!.janela_expira_em!.getTime() - conv!.ultima_mensagem_em!.getTime()) / 3_600_000;
    expect(horas).toBeCloseTo(24, 2);
    expect(chamadas.length).toBe(antes + 1);
    expect(chamadas.at(-1)).toMatchObject({ conversaId: conv!.id });
  });

  it('ignora a mesma entrega repetida (deduplicação por whatsapp_message_id)', async () => {
    const tel = amb.novoTelefone();
    const payload = payloadTexto(tel, 'uma vez só', 'wamid.DUP.' + tel);
    const antes = chamadas.length;
    expect((await postarWebhook(payload)).statusCode).toBe(200);
    expect((await postarWebhook(payload)).statusCode).toBe(200);
    expect(await mensagensDoTelefone(tel)).toHaveLength(1);
    expect(chamadas.length).toBe(antes + 1); // a duplicata não enfileira
  });

  it('entregas concorrentes do mesmo id gravam uma única mensagem', async () => {
    const tel = amb.novoTelefone();
    const payload = payloadTexto(tel, 'corrida', 'wamid.CORRIDA.' + tel);
    await Promise.all(Array.from({ length: 5 }, () => postarWebhook(payload)));
    expect(await mensagensDoTelefone(tel)).toHaveLength(1);
  });

  it('ignora eventos de status (200, nada enfileirado)', async () => {
    const antes = chamadas.length;
    const status = {
      object: 'whatsapp_business_account',
      entry: [
        { changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1' }, statuses: [{ id: 'wamid.S', status: 'read' }] } }] },
      ],
    };
    expect((await postarWebhook(status)).statusCode).toBe(200);
    expect(chamadas.length).toBe(antes);
  });
});
