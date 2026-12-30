import { sql } from 'drizzle-orm';
import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  smallint,
  text,
  time,
  timestamp,
  uniqueIndex,
  uuid,
  real,
  varchar,
  vector,
} from 'drizzle-orm/pg-core';

// ---------- Enums ----------
export const statusConsulta = pgEnum('status_consulta', ['agendada', 'confirmada', 'cancelada', 'faltou']);
export const modoConversa = pgEnum('modo_conversa', ['bot', 'humano']);
export const autorMensagem = pgEnum('autor_mensagem', ['paciente', 'bot', 'humano']);
export const providerWhatsapp = pgEnum('provider_whatsapp', ['cloud', 'simulador']);
export const origemHandoff = pgEnum('origem_handoff', ['bot', 'painel']);
export const papelUsuario = pgEnum('papel_usuario', ['admin', 'recepcao']);

const criadoEm = () => timestamp('criado_em', { withTimezone: true }).notNull().defaultNow();

// ---------- clinicas ----------
export const clinicas = pgTable('clinicas', {
  id: uuid('id').primaryKey().defaultRandom(),
  nome: text('nome').notNull(),
  telefone_whatsapp: varchar('telefone_whatsapp', { length: 20 }).notNull(),
  endereco: text('endereco'),
  horario_funcionamento: jsonb('horario_funcionamento').notNull(),
  fuso: varchar('fuso', { length: 60 }).notNull().default('America/Sao_Paulo'),
  config_agente: jsonb('config_agente').notNull().default({}),
  criado_em: criadoEm(),
});

// ---------- profissionais ----------
export const profissionais = pgTable(
  'profissionais',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    nome: text('nome').notNull(),
    especialidades: text('especialidades').array().notNull().default(sql`'{}'::text[]`),
    calendario_id: text('calendario_id'),
    ativo: boolean('ativo').notNull().default(true),
    criado_em: criadoEm(),
  },
  (t) => [index('profissionais_clinica_idx').on(t.clinica_id)],
);

// ---------- expedientes_profissional ----------
// dia_semana: 0 = domingo ... 6 = sábado
export const expedientesProfissional = pgTable(
  'expedientes_profissional',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    profissional_id: uuid('profissional_id').notNull().references(() => profissionais.id),
    dia_semana: smallint('dia_semana').notNull(),
    hora_inicio: time('hora_inicio').notNull(),
    hora_fim: time('hora_fim').notNull(),
  },
  (t) => [
    index('expedientes_clinica_idx').on(t.clinica_id),
    uniqueIndex('expedientes_profissional_dia_inicio_uk').on(t.profissional_id, t.dia_semana, t.hora_inicio),
  ],
);

// ---------- procedimentos ----------
export const procedimentos = pgTable(
  'procedimentos',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    nome: text('nome').notNull(),
    duracao_min: integer('duracao_min').notNull(),
    preco_texto: text('preco_texto'),
    orientacoes: text('orientacoes'),
    // especialidade que o profissional precisa ter em `profissionais.especialidades`; nulo = qualquer um
    especialidade_exigida: text('especialidade_exigida'),
    criado_em: criadoEm(),
  },
  (t) => [uniqueIndex('procedimentos_clinica_nome_uk').on(t.clinica_id, t.nome)],
);

// ---------- pacientes ----------
export const pacientes = pgTable(
  'pacientes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    telefone: varchar('telefone', { length: 20 }).notNull(),
    nome: text('nome'),
    criado_em: criadoEm(),
  },
  (t) => [uniqueIndex('pacientes_clinica_telefone_uk').on(t.clinica_id, t.telefone)],
);

// ---------- consultas ----------
// A constraint de exclusão contra sobreposição por profissional é criada em SQL manual
// (migração 0002_constraint_consultas.sql), pois o Drizzle não modela EXCLUDE.
export const consultas = pgTable(
  'consultas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    paciente_id: uuid('paciente_id').notNull().references(() => pacientes.id),
    profissional_id: uuid('profissional_id').notNull().references(() => profissionais.id),
    procedimento_id: uuid('procedimento_id').notNull().references(() => procedimentos.id),
    inicio: timestamp('inicio', { withTimezone: true }).notNull(),
    fim: timestamp('fim', { withTimezone: true }).notNull(),
    status: statusConsulta('status').notNull().default('agendada'),
    evento_externo_id: text('evento_externo_id'),
    confirmacao_enviada_em: timestamp('confirmacao_enviada_em', { withTimezone: true }),
    confirmacao_respondida_em: timestamp('confirmacao_respondida_em', { withTimezone: true }),
    // horário anterior (início) quando a consulta foi remarcada
    remarcada_de: timestamp('remarcada_de', { withTimezone: true }),
    remarcacoes: integer('remarcacoes').notNull().default(0),
    motivo_cancelamento: text('motivo_cancelamento'),
    cancelada_em: timestamp('cancelada_em', { withTimezone: true }),
    // verdadeiro quando o espelho no calendário externo precisa ser (re)sincronizado
    agenda_pendente: boolean('agenda_pendente').notNull().default(false),
    criado_em: criadoEm(),
  },
  (t) => [
    index('consultas_clinica_inicio_idx').on(t.clinica_id, t.inicio),
    index('consultas_paciente_idx').on(t.paciente_id),
    index('consultas_profissional_inicio_idx').on(t.profissional_id, t.inicio),
  ],
);

// ---------- conversas ----------
export const conversas = pgTable(
  'conversas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    paciente_id: uuid('paciente_id').notNull().references(() => pacientes.id),
    modo: modoConversa('modo').notNull().default('bot'),
    provider: providerWhatsapp('provider').notNull().default('simulador'),
    ultima_mensagem_em: timestamp('ultima_mensagem_em', { withTimezone: true }),
    // fim da janela de 24h para resposta livre no WhatsApp
    janela_expira_em: timestamp('janela_expira_em', { withTimezone: true }),
    resumo: text('resumo'),
    // Handoff (preenchido enquanto modo = 'humano'): quem pausou o bot, por quê e quando
    handoff_origem: origemHandoff('handoff_origem'),
    handoff_motivo: text('handoff_motivo'),
    handoff_resumo: text('handoff_resumo'),
    handoff_em: timestamp('handoff_em', { withTimezone: true }),
    criado_em: criadoEm(),
  },
  (t) => [
    index('conversas_clinica_ultima_idx').on(t.clinica_id, t.ultima_mensagem_em),
    index('conversas_paciente_idx').on(t.paciente_id),
  ],
);

// ---------- mensagens ----------
export const mensagens = pgTable(
  'mensagens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    conversa_id: uuid('conversa_id').notNull().references(() => conversas.id),
    autor: autorMensagem('autor').notNull(),
    conteudo: text('conteudo').notNull(),
    tool_calls: jsonb('tool_calls'),
    // botões de resposta rápida enviados junto (ex.: confirmação D-1): [{ id, titulo }]
    botoes: jsonb('botoes'),
    // id da mensagem na Meta; único para idempotência do webhook (nulo para mensagens do bot/simulador)
    whatsapp_message_id: text('whatsapp_message_id').unique(),
    processada_em: timestamp('processada_em', { withTimezone: true }),
    criado_em: criadoEm(),
  },
  (t) => [
    index('mensagens_conversa_criado_idx').on(t.conversa_id, t.criado_em),
    index('mensagens_clinica_idx').on(t.clinica_id),
  ],
);

// ---------- documentos_conhecimento ----------
export const documentosConhecimento = pgTable(
  'documentos_conhecimento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    titulo: text('titulo').notNull(),
    conteudo: text('conteudo').notNull(),
    // multilingual-e5-small (384 dimensões); nulo até a indexação (etapa 2)
    embedding: vector('embedding', { dimensions: 384 }),
    // sha256(modelo + texto indexado): detecta documento alterado ou modelo trocado (reindexação)
    embedding_hash: text('embedding_hash'),
    criado_em: criadoEm(),
    atualizado_em: timestamp('atualizado_em', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('documentos_clinica_titulo_uk').on(t.clinica_id, t.titulo),
    index('documentos_embedding_hnsw_idx').using('hnsw', t.embedding.op('vector_cosine_ops')),
  ],
);

// ---------- usuarios (login do painel) ----------
export const usuarios = pgTable(
  'usuarios',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    email: varchar('email', { length: 255 }).notNull(),
    senha_hash: text('senha_hash').notNull(),
    nome: text('nome').notNull(),
    papel: papelUsuario('papel').notNull().default('recepcao'),
    criado_em: criadoEm(),
  },
  (t) => [uniqueIndex('usuarios_email_uk').on(t.email)],
);

// ---------- feriados ----------
export const feriados = pgTable(
  'feriados',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    data: date('data', { mode: 'string' }).notNull(),
    descricao: text('descricao').notNull(),
  },
  (t) => [uniqueIndex('feriados_clinica_data_uk').on(t.clinica_id, t.data)],
);

// ---------- handoffs (histórico) ----------
// Uma linha por transferência para a recepção (bot ou painel), aberta no handoff/assumir e encerrada ao devolver.
// As colunas handoff_* de "conversas" continuam refletindo só o estado atual.
export const handoffs = pgTable(
  'handoffs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    conversa_id: uuid('conversa_id').notNull().references(() => conversas.id),
    origem: origemHandoff('origem').notNull(),
    motivo: text('motivo'),
    resumo: text('resumo'),
    iniciado_em: timestamp('iniciado_em', { withTimezone: true }).notNull().defaultNow(),
    encerrado_em: timestamp('encerrado_em', { withTimezone: true }),
  },
  (t) => [index('handoffs_clinica_inicio_idx').on(t.clinica_id, t.iniciado_em), index('handoffs_conversa_idx').on(t.conversa_id)],
);

// ---------- buscas_conhecimento (indicador de perguntas frequentes) ----------
// Cada busca do agente em /internal/conhecimento/buscar. "documento_id" fica sem FK: o documento pode ser excluído depois.
export const buscasConhecimento = pgTable(
  'buscas_conhecimento',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    pergunta: text('pergunta').notNull(),
    documento_id: uuid('documento_id'),
    documento_titulo: text('documento_titulo'),
    similaridade: real('similaridade'),
    // o agente avisou (POST /internal/conhecimento/sem-resposta) que o FAQ não respondeu: linha sem documento
    sem_resposta: boolean('sem_resposta').notNull().default(false),
    // busca original substituída por um registro sem_resposta da mesma pergunta: não conta nos indicadores
    desconsiderada: boolean('desconsiderada').notNull().default(false),
    criado_em: criadoEm(),
  },
  (t) => [index('buscas_clinica_criado_idx').on(t.clinica_id, t.criado_em)],
);

// ---------- confirmacoes_enviadas (histórico da confirmação D-1) ----------
// Uma linha por confirmação enviada. As colunas confirmacao_* de "consultas" refletem só o estado atual (e são zeradas ao
// remarcar); este histórico alimenta os indicadores. "resposta" guarda a ÚLTIMA resposta: confirmada | remarcacao_pedida.
export const confirmacoesEnviadas = pgTable(
  'confirmacoes_enviadas',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    clinica_id: uuid('clinica_id').notNull().references(() => clinicas.id),
    consulta_id: uuid('consulta_id').notNull().references(() => consultas.id),
    // início da consulta na época do envio (a consulta pode ser remarcada depois)
    inicio_consulta: timestamp('inicio_consulta', { withTimezone: true }).notNull(),
    enviada_em: timestamp('enviada_em', { withTimezone: true }).notNull(),
    resposta: text('resposta'),
    respondida_em: timestamp('respondida_em', { withTimezone: true }),
  },
  (t) => [index('confirmacoes_clinica_enviada_idx').on(t.clinica_id, t.enviada_em), index('confirmacoes_consulta_idx').on(t.consulta_id)],
);
