import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { pacientes } from '../src/db/schema.js';
import { AUTH, criarAmbiente, criarFilaFalsa, criarProvidersFalsos } from './ajuda.js';

const { fila } = criarFilaFalsa();
const { fabrica } = criarProvidersFalsos();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;

beforeAll(async () => {
  amb = await criarAmbiente({ fila, providers: fabrica });
});
afterAll(async () => {
  await amb.encerrar();
});

const enviar = async (telefone: string, texto: string) => {
  const res = await amb.app.inject({ method: 'POST', url: '/simulador/mensagens', payload: { telefone, texto } });
  expect(res.statusCode).toBe(200);
  return res.json() as { conversaId: string; mensagemId: string };
};

describe('recebimento concorrente x marcar processadas', () => {
  it('o recebimento do mesmo paciente é serializado: uma mensagem só é gravada depois do commit da anterior', async () => {
    const tel = amb.novoTelefone();
    const primeira = await enviar(tel, 'base');
    const [p] = await amb.db.select({ id: pacientes.id }).from(pacientes).where(eq(pacientes.telefone, tel));

    // Transação "A" segura o lock do paciente (simula um recebimento em andamento, ainda sem commit)
    let liberarA!: () => void;
    const aberta = new Promise<void>((r) => (liberarA = r));
    let travada!: () => void;
    const lockObtido = new Promise<void>((r) => (travada = r));
    const trxA = amb.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${p!.id}))`);
      travada();
      await aberta;
    });
    await lockObtido;

    // Mensagem "B" chega e fica esperando o lock: não pode ficar visível antes de A concluir
    let bConcluida = false;
    const emB = enviar(tel, 'B').then((r) => {
      bConcluida = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(bConcluida).toBe(false);
    const durante = await amb.app.inject({
      method: 'GET',
      url: `/internal/conversas/${primeira.conversaId}/pendentes?jobId=j`,
      headers: AUTH,
    });
    expect(durante.json().mensagens.map((m: { conteudo: string }) => m.conteudo)).toEqual(['base']);

    liberarA();
    await trxA;
    const b = await emB;
    expect(b.conversaId).toBe(primeira.conversaId);
  });

  it('rajada concorrente: responder até a última lida nunca marca como processada uma mensagem não lida', async () => {
    const tel = amb.novoTelefone();
    const inicial = await enviar(tel, 'm0');
    for (let rodada = 0; rodada < 5; rodada++) {
      // mensagens chegando em paralelo enquanto o "worker" lê e responde
      const rajada = Promise.all(Array.from({ length: 8 }, (_, i) => enviar(tel, `r${rodada}-${i}`)));
      const leitura = await amb.app.inject({
        method: 'GET',
        url: `/internal/conversas/${inicial.conversaId}/pendentes?jobId=rodada${rodada}`,
        headers: AUTH,
      });
      let lidas: { id: string }[] = leitura.json().mensagens;
      await rajada;
      if (lidas.length === 0) {
        // a rajada ainda não tinha commitado nada: lê de novo (mesmo dono) já com a rajada gravada
        lidas = (
          await amb.app.inject({
            method: 'GET',
            url: `/internal/conversas/${inicial.conversaId}/pendentes?jobId=rodada${rodada}`,
            headers: AUTH,
          })
        ).json().mensagens;
      }
      const ultima = lidas.at(-1)!;
      const resp = await amb.app.inject({
        method: 'POST',
        url: '/internal/mensagens',
        headers: AUTH,
        payload: { conversaId: inicial.conversaId, conteudo: 'ok', ateMensagemId: ultima.id },
      });
      expect(resp.statusCode).toBe(200);

      // tudo o que foi lido está processado; tudo o que sobrou NÃO foi lido
      const restantes: { id: string }[] = (
        await amb.app.inject({
          method: 'GET',
          url: `/internal/conversas/${inicial.conversaId}/pendentes?jobId=conf${rodada}`,
          headers: AUTH,
        })
      ).json().mensagens;
      const lidasIds = new Set(lidas.map((m) => m.id));
      expect(restantes.some((m) => lidasIds.has(m.id))).toBe(false);
      await amb.app.inject({
        method: 'POST',
        url: '/internal/mensagens',
        headers: AUTH,
        payload: { conversaId: inicial.conversaId, conteudo: 'libera', ateMensagemId: (restantes.at(-1) ?? ultima).id },
      });
    }
    // no fim, nenhuma mensagem do paciente ficou sem ser lida e depois marcada
    const hist = (await amb.app.inject({ method: 'GET', url: `/simulador/conversas/${tel}/mensagens` })).json();
    expect(hist.mensagens.filter((m: { autor: string }) => m.autor === 'paciente')).toHaveLength(1 + 5 * 8);
  });
});
