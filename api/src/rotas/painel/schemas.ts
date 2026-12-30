import { z } from 'zod';

/** Erro simples `{ erro }`. */
export const esquemaErro = z.object({ erro: z.string() });
/** Erro de regra `{ erro, mensagem }`. */
export const esquemaErroMensagem = z.looseObject({ erro: z.string(), mensagem: z.string().optional() });

const autor = z.enum(['paciente', 'bot', 'humano']);

export const esquemaMensagem = z.object({
  id: z.string(),
  autor,
  conteudo: z.string(),
  criadoEm: z.string().describe('ISO 8601 (UTC)'),
  toolCalls: z.unknown().describe('jsonb gravado pelo agente, ou null'),
  botoes: z.array(z.object({ id: z.string(), titulo: z.string() })).nullable().describe('Botões de resposta rápida (confirmação D-1), ou null'),
});

export const esquemaConversaResumo = z.object({
  id: z.string(),
  modo: z.enum(['bot', 'humano']),
  provider: z.enum(['cloud', 'simulador']),
  paciente: z.object({ id: z.string(), nome: z.string().nullable(), telefone: z.string() }),
  ultimaMensagem: z.object({ conteudo: z.string(), autor, criadoEm: z.string() }).nullable(),
  ultimaMensagemEm: z.string().nullable(),
  aguardandoHumano: z.boolean().describe('Modo humano e a última mensagem é do paciente'),
  janelaAberta: z.boolean().describe('Sempre true no simulador; na Cloud API, janela de 24h aberta'),
  handoff: z
    .object({
      origem: z.enum(['bot', 'painel']),
      motivo: z.string().nullable().describe('pedido_paciente | urgencia | reclamacao | duvida_clinica | nao_entendi | outro (nulo quando a origem é o painel)'),
      resumo: z.string().nullable(),
      em: z.string(),
    })
    .nullable()
    .describe('Preenchido enquanto a conversa está em modo humano'),
});

export const esquemaUsuario = z.object({
  id: z.string(),
  nome: z.string(),
  email: z.string(),
  papel: z.enum(['admin', 'recepcao']),
});

export const comumPainel = { tags: ['painel'], security: [{ cookieSessao: [] }] };
