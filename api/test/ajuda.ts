import { createHash, createHmac, randomInt } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { construirApp } from '../src/app.js';
import { carregarConfig } from '../src/config.js';
import { criarConexao } from '../src/db/conexao.js';
import { confirmacoesEnviadas, consultas, conversas, handoffs, mensagens, pacientes } from '../src/db/schema.js';
import type { BarramentoEventos } from '../src/servicos/eventos.js';
import type { Embedder } from '../src/embeddings/embedder.js';
import type { Fila, PayloadJob } from '../src/fila/fila.js';
import type { FilaAgenda } from '../src/servicos/contexto.js';
import type { FabricaProviders } from '../src/providers/whatsapp/fabrica.js';
import type { WhatsAppProvider } from '../src/providers/whatsapp/WhatsAppProvider.js';

/** Configuração de teste: Postgres e Redis reais do compose, segredos fixos e fila própria. */
export const env = carregarConfig({
  ...process.env,
  INTERNAL_TOKEN: 'token-interno-de-teste',
  WHATSAPP_APP_SECRET: 'segredo-do-app-de-teste',
  WHATSAPP_VERIFY_TOKEN: 'verificacao-de-teste',
  FILA_NOME: `conversas-teste-${process.pid}`,
  DEBOUNCE_MS: '300',
} as NodeJS.ProcessEnv);

export const AUTH = { authorization: `Bearer ${env.INTERNAL_TOKEN}` };

/** Fila falsa que apenas registra as chamadas. */
export function criarFilaFalsa() {
  const chamadas: PayloadJob[] = [];
  const travas = new Map<string, string>();
  const fila: Fila = {
    travaAdquirir: async (id, dono) => {
      const atual = travas.get(id);
      if (atual === undefined) { travas.set(id, dono); return 'adquirida'; }
      return atual === dono ? 'renovada' : 'ocupada';
    },
    travaLiberar: async (id) => { travas.delete(id); },
    travaAtiva: async (id) => travas.has(id),
    enfileirar: async (p) => {
      chamadas.push(p);
    },
    fechar: async () => {},
  };
  return { fila, chamadas, travas };
}

/** Provider falso que registra os envios; `falhar` simula erro da Meta. */
export function criarProvidersFalsos() {
  const enviados: { para: string; texto: string }[] = [];
  const templates: { nome: string; para: string; template: string; idioma: string; parametros: string[]; botoes: { id: string; titulo: string }[] }[] = [];
  // `falharTemplate` simula erro da Meta no envio do template; `atrasoTemplateMs` alarga a janela de concorrência
  const estado = { falharTemplate: false, atrasoTemplateMs: 0 };
  const falso = (nome: 'cloud' | 'simulador'): WhatsAppProvider => ({
    nome,
    enviarTexto: async (para, texto) => {
      enviados.push({ para, texto });
      return {};
    },
    enviarTemplate: async (para, template, idioma, parametros = [], botoes = []) => {
      if (estado.atrasoTemplateMs) await new Promise((r) => setTimeout(r, estado.atrasoTemplateMs));
      if (estado.falharTemplate) throw new Error('Meta fora do ar (simulado)');
      templates.push({ nome, para, template, idioma, parametros, botoes });
      return {};
    },
    receberWebhook: () => [],
  });
  const fabrica: FabricaProviders = (nome) => falso(nome);
  return { fabrica, enviados, templates, estado };
}

/** Sobe o app contra o Postgres real e devolve utilitários de limpeza. */
export async function criarAmbiente(opcoes: {
  fila: Fila;
  providers?: FabricaProviders;
  embedder?: Embedder;
  agora?: () => Date;
  filaAgenda?: FilaAgenda;
  eventos?: BarramentoEventos;
  /** Sobrescreve a configuração (ex.: simular produção sem depender do NODE_ENV do processo de teste). */
  env?: Partial<typeof env>;
}) {
  const { pool, db } = criarConexao(env.DATABASE_URL);
  const app = await construirApp({ env: { ...env, ...opcoes.env }, db, fila: opcoes.fila, providers: opcoes.providers, embedder: opcoes.embedder ?? criarEmbedderFalso(),
    agora: opcoes.agora,
    filaAgenda: opcoes.filaAgenda,
    eventos: opcoes.eventos,
  });
  const telefones: string[] = [];

  /** Telefone único por teste (evita colisão entre arquivos em paralelo e com dados reais). */
  const novoTelefone = () => {
    const t = `5598${randomInt(100000000, 999999999)}`;
    telefones.push(t);
    return t;
  };

  const limpar = async () => {
    if (telefones.length > 0) {
      const ps = await db.select({ id: pacientes.id }).from(pacientes).where(inArray(pacientes.telefone, telefones));
      const ids = ps.map((p) => p.id);
      if (ids.length > 0) {
        const cons = await db.select({ id: consultas.id }).from(consultas).where(inArray(consultas.paciente_id, ids));
        if (cons.length > 0) await db.delete(confirmacoesEnviadas).where(inArray(confirmacoesEnviadas.consulta_id, cons.map((c) => c.id)));
        await db.delete(consultas).where(inArray(consultas.paciente_id, ids));
        const cs = await db.select({ id: conversas.id }).from(conversas).where(inArray(conversas.paciente_id, ids));
        const cids = cs.map((c) => c.id);
        if (cids.length > 0) await db.delete(handoffs).where(inArray(handoffs.conversa_id, cids));
        if (cids.length > 0) await db.delete(mensagens).where(inArray(mensagens.conversa_id, cids));
        await db.delete(conversas).where(inArray(conversas.paciente_id, ids));
        await db.delete(pacientes).where(inArray(pacientes.id, ids));
      }
    }
  };

  const encerrar = async () => {
    await limpar();
    await app.close();
    await pool.end();
  };

  return { app, db, novoTelefone, limpar, encerrar };
}

let contador = 0;
/** Payload de webhook da Cloud API com uma mensagem de texto. */
export function payloadTexto(telefone: string, texto: string, id = `wamid.TESTE${process.pid}.${Date.now()}.${contador++}`) {
  return {
    object: 'whatsapp_business_account',
    entry: [
      {
        id: 'WABA',
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '15551234567', phone_number_id: '123456' },
              contacts: [{ profile: { name: 'Fulano Perfil' }, wa_id: telefone }],
              messages: [{ from: telefone, id, timestamp: '1700000000', type: 'text', text: { body: texto } }],
            },
          },
        ],
      },
    ],
  };
}

export function assinar(corpo: string, segredo = env.WHATSAPP_APP_SECRET) {
  return `sha256=${createHmac('sha256', segredo).update(corpo).digest('hex')}`;
}

/**
 * Embedder falso determinístico (sem baixar o modelo): saco de palavras com hash em 384 dimensões,
 * normalizado. Textos com palavras em comum ficam próximos.
 */
export function criarEmbedderFalso(): Embedder {
  const vetor = (texto: string) => {
    const v = new Array<number>(384).fill(0);
    for (const palavra of texto.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9]+/).filter((p) => p.length > 2)) {
      v[createHash('md5').update(palavra).digest().readUInt16BE(0) % 384]! += 1;
    }
    const norma = Math.hypot(...v) || 1;
    return v.map((x) => x / norma);
  };
  return {
    id: 'falso@teste',
    embedPassagens: async (textos) => textos.map(vetor),
    embedConsulta: async (texto) => vetor(texto),
  };
}
