import { existsSync } from 'node:fs';
import { GoogleAuth } from 'google-auth-library';
import type { Env } from '../../config.js';
import { AgendaNula, type AgendaProvider, type EventoAgenda } from './AgendaProvider.js';
import { formatarComOffset } from '../../servicos/fuso.js';

const BASE = 'https://www.googleapis.com/calendar/v3/calendars';

/** Parte do cliente autenticado que usamos (facilita injetar um falso nos testes). */
export interface ClienteHttp {
  request(opcoes: { url: string; method: string; data?: unknown; validateStatus?: () => boolean }): Promise<{ status: number; data: unknown }>;
}

interface RespostaHttp {
  status: number;
  data: unknown;
}

/**
 * Espelho no Google Agenda via conta de serviço. A agenda precisa estar compartilhada com o
 * `client_email` da conta de serviço com permissão de "Fazer alterações em eventos".
 * A chave privada é lida só pelo google-auth-library (nunca logada).
 */
export class GoogleCalendarProvider implements AgendaProvider {
  readonly ativo = true;
  private readonly cliente: Promise<ClienteHttp>;

  constructor(arquivoCredenciais: string, cliente?: ClienteHttp) {
    // GoogleAuth({ keyFile }) lê client_email + private_key do arquivo. NÃO usar `new JWT({ keyFile })`:
    // na google-auth-library 11 ele não preenche o e-mail e o Google responde
    // "invalid_grant: account not found" mesmo com a credencial correta.
    this.cliente = cliente
      ? Promise.resolve(cliente)
      : new GoogleAuth({ keyFile: arquivoCredenciais, scopes: ['https://www.googleapis.com/auth/calendar'] })
          .getClient()
          .then((c) => c as unknown as ClienteHttp);
    this.cliente.catch(() => {}); // o erro é tratado (e logado) quando a primeira chamada aguardar a promessa
  }

  private async chamar(metodo: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, corpo?: unknown): Promise<RespostaHttp> {
    const r = await (await this.cliente).request({
      url,
      method: metodo,
      data: corpo,
      // trata o status manualmente (404/410 em DELETE são esperados)
      validateStatus: () => true,
    });
    return { status: r.status, data: r.data };
  }

  private corpoEvento(e: EventoAgenda) {
    return {
      summary: e.titulo,
      description: e.descricao,
      start: { dateTime: formatarComOffset(e.inicio, e.fuso), timeZone: e.fuso },
      end: { dateTime: formatarComOffset(e.fim, e.fuso), timeZone: e.fuso },
    };
  }

  private erro(operacao: string, r: RespostaHttp): Error {
    const detalhe = (r.data as { error?: { message?: string } } | undefined)?.error?.message ?? JSON.stringify(r.data);
    return new Error(`Google Agenda (${operacao}) respondeu ${r.status}: ${detalhe}`);
  }

  async criarEvento(calendarioId: string, evento: EventoAgenda): Promise<string> {
    const r = await this.chamar('POST', `${BASE}/${encodeURIComponent(calendarioId)}/events`, this.corpoEvento(evento));
    if (r.status >= 300) throw this.erro('criar', r);
    return (r.data as { id: string }).id;
  }

  async moverEvento(calendarioId: string, eventoId: string, evento: EventoAgenda): Promise<void> {
    const r = await this.chamar('PATCH', `${BASE}/${encodeURIComponent(calendarioId)}/events/${encodeURIComponent(eventoId)}`, this.corpoEvento(evento));
    if (r.status >= 300) throw this.erro('mover', r);
  }

  async removerEvento(calendarioId: string, eventoId: string): Promise<void> {
    const r = await this.chamar('DELETE', `${BASE}/${encodeURIComponent(calendarioId)}/events/${encodeURIComponent(eventoId)}`);
    if (r.status >= 300 && r.status !== 404 && r.status !== 410) throw this.erro('remover', r);
  }

  /** Leitura de um evento (verificação/diagnóstico). */
  async buscarEvento(calendarioId: string, eventoId: string): Promise<{ status: number; evento?: Record<string, unknown> }> {
    const r = await this.chamar('GET', `${BASE}/${encodeURIComponent(calendarioId)}/events/${encodeURIComponent(eventoId)}`);
    return { status: r.status, evento: r.status < 300 ? (r.data as Record<string, unknown>) : undefined };
  }
}

/** Google quando há arquivo de credenciais válido; senão o provider nulo. */
export function criarAgendaProvider(env: Pick<Env, 'GOOGLE_CREDENCIAIS_ARQUIVO'>): AgendaProvider {
  const arquivo = env.GOOGLE_CREDENCIAIS_ARQUIVO;
  if (!arquivo || !existsSync(arquivo)) return new AgendaNula();
  return new GoogleCalendarProvider(arquivo);
}
