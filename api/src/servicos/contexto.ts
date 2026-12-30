import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../db/conexao.js';
import type { Embedder } from '../embeddings/embedder.js';
import type { Fila } from '../fila/fila.js';
import type { BarramentoEventos } from './eventos.js';
import type { FabricaProviders } from '../providers/whatsapp/fabrica.js';

/** Regras de horário livre (ver config.ts). */
export interface ConfigAgenda {
  antecedenciaMin: number;
  gradeMin: number;
  diasBusca: number;
}

/** Fila de sincronização com o calendário externo (espelho). */
export interface FilaAgenda {
  enfileirar(consultaId: string): Promise<void>;
  fechar(): Promise<void>;
}

/** Confirmação D-1: template da Cloud API e provider usado quando o paciente ainda não tem conversa. */
export interface ConfigConfirmacao {
  template: string;
  idioma: string;
  providerPadrao: 'cloud' | 'simulador';
}

/** Dependências compartilhadas pelos serviços. */
export interface Contexto {
  db: Db;
  fila: Fila;
  providers: FabricaProviders;
  embedder: Embedder;
  /** Relógio injetável (testes controlam o "agora"). */
  agora: () => Date;
  agenda: ConfigAgenda;
  filaAgenda: FilaAgenda;
  /** Eventos em tempo real do painel (SSE), em processo. */
  eventos: BarramentoEventos;
  confirmacao: ConfigConfirmacao;
  /** Similaridade mínima para a busca no FAQ contar como resposta (indicador de perguntas). */
  similaridadeMinima: number;
  log: Pick<FastifyBaseLogger, 'info' | 'warn' | 'error'>;
}
