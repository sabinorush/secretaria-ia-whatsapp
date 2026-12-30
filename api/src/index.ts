import { construirApp } from './app.js';
import { carregarConfig } from './config.js';
import { criarEncerramento } from './encerramento.js';
import { criarConexao } from './db/conexao.js';
import { criarFila } from './fila/fila.js';
import { criarFilaAgenda } from './fila/fila-agenda.js';
import { criarFilaConfirmacao } from './fila/fila-confirmacao.js';
import { executarRodadaConfirmacao } from './servicos/confirmacao.js';
import { criarAgendaProvider } from './providers/agenda/GoogleCalendarProvider.js';
import { reprocessarPendentes, sincronizarConsulta } from './servicos/sincronizacao-agenda.js';

const env = carregarConfig();
const { pool, db } = criarConexao(env.DATABASE_URL);
const fila = criarFila({ redisUrl: env.REDIS_URL, nome: env.FILA_NOME, debounceMs: env.DEBOUNCE_MS, travaTtlMs: env.TRAVA_TTL_MS });
const filaAgenda = criarFilaAgenda(env.REDIS_URL, env.AGENDA_FILA_NOME);
const filaConfirmacao = criarFilaConfirmacao(env.REDIS_URL, env.CONFIRMACAO_FILA_NOME);
const app = await construirApp({ env, db, fila, filaAgenda });

// Worker do espelho no Google Agenda (retry com backoff); sem credenciais o provider é nulo e nada é espelhado
const agendaProvider = criarAgendaProvider(env);
app.log.info({ espelho: agendaProvider.ativo ? 'google' : 'desativado' }, 'Provider de agenda');
filaAgenda.iniciarWorker(async (consultaId) => {
  const r = await sincronizarConsulta({ db, agenda: agendaProvider }, consultaId);
  app.log.info({ consultaId, resultado: r }, 'Agenda sincronizada');
}, app.log);
// Reprocessa o que ficou pendente (falha anterior, credenciais ausentes, Redis fora) ao subir e a cada 5 min
const varrer = () =>
  reprocessarPendentes(db, filaAgenda).catch((erro) => app.log.error({ err: erro }, 'Falha ao reprocessar a agenda pendente'));
await varrer();
const temporizador = setInterval(varrer, 5 * 60_000);

// Confirmação D-1: job agendado (BullMQ) que dispara de hora em hora; cada clínica envia na CONFIRMACAO_HORA do seu fuso.
// A reserva atômica no Postgres impede envio duplicado mesmo com mais de uma instância da API no mesmo banco.
if (env.CONFIRMACAO_ATIVA) {
  await filaConfirmacao.agendar();
  filaConfirmacao.iniciarWorker(
    (tentativa) => executarRodadaConfirmacao(app.contexto, env.CONFIRMACAO_HORA, { tentativa, lancarNaFalha: true }),
    app.log,
  );
  app.log.info({ hora: env.CONFIRMACAO_HORA, fila: env.CONFIRMACAO_FILA_NOME }, 'Agendador da confirmação D-1 ativo');
} else {
  await filaConfirmacao.desagendar();
  app.log.info('Agendador da confirmação D-1 desativado (CONFIRMACAO_ATIVA=false)');
}

// Encerramento limpo no SIGTERM/SIGINT (o Compose manda SIGTERM e espera 10 s): HTTP + SSE, as três filas e o pool, com prazo de 8 s
const encerrarLimpo = criarEncerramento({
  app,
  temporizadores: [temporizador],
  fechadores: [
    { nome: 'fila-conversas', fechar: () => fila.fechar() },
    { nome: 'fila-agenda', fechar: () => filaAgenda.fechar() },
    { nome: 'fila-confirmacao', fechar: () => filaConfirmacao.fechar() },
  ],
  pool,
});
const encerrar = (sinal: string) => {
  app.log.info({ sinal }, 'Encerrando a API');
  void encerrarLimpo().then(({ limpo, duracaoMs }) => {
    app.log.info({ limpo, duracaoMs }, 'API encerrada');
    process.exit(limpo ? 0 : 1);
  });
};
process.on('SIGINT', () => encerrar('SIGINT'));
process.on('SIGTERM', () => encerrar('SIGTERM'));

await app.listen({ port: env.PORT, host: '0.0.0.0' });
