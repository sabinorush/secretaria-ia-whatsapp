import { EventEmitter } from 'node:events';
import type { ConversaResumo, MensagemDto } from './resumo-conversa.js';

export type EventoPainel =
  | { tipo: 'mensagem'; conversaId: string; mensagem: MensagemDto }
  | { tipo: 'conversa'; conversa: ConversaResumo };

/**
 * Barramento de eventos do painel, EM PROCESSO (EventEmitter), um canal por clínica.
 *
 * LIMITAÇÃO: só funciona com uma única instância da API. Com várias réplicas, um evento emitido numa
 * réplica não chega aos painéis conectados em outra; seria preciso trocar por Redis pub/sub
 * mantendo esta mesma interface. Os eventos são emitidos DEPOIS do commit da transação que os originou.
 */
export class BarramentoEventos {
  private readonly emissor = new EventEmitter();

  constructor() {
    this.emissor.setMaxListeners(0);
  }

  emitir(clinicaId: string, evento: EventoPainel): void {
    this.emissor.emit(clinicaId, evento);
  }

  /** Assina os eventos da clínica; devolve a função que cancela a assinatura. */
  assinar(clinicaId: string, ouvinte: (evento: EventoPainel) => void): () => void {
    this.emissor.on(clinicaId, ouvinte);
    return () => this.emissor.off(clinicaId, ouvinte);
  }

  /** Evita consultas ao banco para montar eventos que ninguém vai receber. */
  temAssinantes(clinicaId: string): boolean {
    return this.emissor.listenerCount(clinicaId) > 0;
  }
}
