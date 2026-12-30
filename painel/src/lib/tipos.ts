/** Tipos do contrato da API do painel (JSON camelCase, datas em ISO 8601). */

export type Usuario = { id: string; nome: string; email: string; papel: string };
export type ClinicaBasica = { id: string; nome: string };
export type Eu = { usuario: Usuario; clinica: ClinicaBasica };

export type Autor = 'paciente' | 'bot' | 'humano';
export type Modo = 'bot' | 'humano';

export type Mensagem = {
  id: string;
  autor: Autor;
  conteudo: string;
  criadoEm: string;
  toolCalls: unknown | null;
  /** Botões da mensagem de confirmação D-1 (registro do que o paciente recebeu). */
  botoes?: BotaoMensagem[] | null;
};

export type BotaoMensagem = { id: string; titulo: string };

export type Handoff = {
  origem: 'bot' | 'painel';
  motivo: string | null;
  resumo: string | null;
  em: string;
};

export type ConversaResumo = {
  id: string;
  modo: Modo;
  provider: 'cloud' | 'simulador';
  paciente: { id: string; nome: string | null; telefone: string };
  ultimaMensagem: { conteudo: string; autor: Autor; criadoEm: string } | null;
  ultimaMensagemEm: string | null;
  aguardandoHumano: boolean;
  janelaAberta: boolean;
  handoff: Handoff | null;
};

export type StatusConsulta = 'agendada' | 'confirmada' | 'cancelada' | 'faltou';

export type SituacaoConfirmacao = 'nao_enviada' | 'aguardando' | 'sem_resposta' | 'confirmada' | 'remarcacao_pedida';

export type ConsultaAgenda = {
  id: string;
  inicio: string;
  fim: string;
  status: StatusConsulta;
  profissionalId: string;
  paciente: { id: string; nome: string | null; telefone: string };
  procedimento: { id: string; nome: string };
  remarcacoes: number;
  remarcadaDe: string | null;
  confirmacao?: { situacao: SituacaoConfirmacao; enviadaEm: string | null; respondidaEm: string | null };
};

export type RespostaAgenda = {
  fuso: string;
  profissionais: { id: string; nome: string }[];
  consultas: ConsultaAgenda[];
  feriados: { data: string; descricao: string }[];
};

export type Documento = {
  id: string;
  titulo: string;
  conteudo: string;
  origem: 'faq' | 'procedimento';
  indexado: boolean;
  atualizadoEm: string;
};

export type EventoMensagem = { conversaId: string; mensagem: Mensagem };
export type EventoConversa = { conversa: ConversaResumo };

export type Indicadores = {
  periodo: { inicio: string; fim: string; dias: number };
  agendamentos: { criados: number; cancelados: number; porDia: { data: string; criados: number }[] };
  confirmacoes: {
    enviadas: number;
    confirmadas: number;
    pedidosRemarcacao: number;
    semResposta: number;
    aguardando: number;
    taxaConfirmacao: number | null;
  };
  conversas: {
    ativas: number;
    transferidas: number;
    taxaTransferencia: number | null;
    porMotivo: { motivo: string; total: number }[];
  };
  perguntas: { documentoId: string | null; titulo: string; total: number; exemplos: string[] }[];
};

export type ResultadoEnvioConfirmacoes = { data: string; enviadas: number; ignoradas: number; falhas: number };
