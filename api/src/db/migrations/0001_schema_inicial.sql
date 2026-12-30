CREATE TYPE "public"."autor_mensagem" AS ENUM('paciente', 'bot', 'humano');--> statement-breakpoint
CREATE TYPE "public"."modo_conversa" AS ENUM('bot', 'humano');--> statement-breakpoint
CREATE TYPE "public"."papel_usuario" AS ENUM('admin', 'recepcao');--> statement-breakpoint
CREATE TYPE "public"."provider_whatsapp" AS ENUM('cloud', 'simulador');--> statement-breakpoint
CREATE TYPE "public"."status_consulta" AS ENUM('agendada', 'confirmada', 'cancelada', 'faltou');--> statement-breakpoint
CREATE TABLE "clinicas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"nome" text NOT NULL,
	"telefone_whatsapp" varchar(20) NOT NULL,
	"endereco" text,
	"horario_funcionamento" jsonb NOT NULL,
	"fuso" varchar(60) DEFAULT 'America/Sao_Paulo' NOT NULL,
	"config_agente" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "consultas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"paciente_id" uuid NOT NULL,
	"profissional_id" uuid NOT NULL,
	"procedimento_id" uuid NOT NULL,
	"inicio" timestamp with time zone NOT NULL,
	"fim" timestamp with time zone NOT NULL,
	"status" "status_consulta" DEFAULT 'agendada' NOT NULL,
	"evento_externo_id" text,
	"confirmacao_enviada_em" timestamp with time zone,
	"confirmacao_respondida_em" timestamp with time zone,
	"remarcada_de" timestamp with time zone,
	"remarcacoes" integer DEFAULT 0 NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "conversas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"paciente_id" uuid NOT NULL,
	"modo" "modo_conversa" DEFAULT 'bot' NOT NULL,
	"provider" "provider_whatsapp" DEFAULT 'simulador' NOT NULL,
	"ultima_mensagem_em" timestamp with time zone,
	"janela_expira_em" timestamp with time zone,
	"resumo" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "documentos_conhecimento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"titulo" text NOT NULL,
	"conteudo" text NOT NULL,
	"embedding" vector(384),
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"atualizado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "expedientes_profissional" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"profissional_id" uuid NOT NULL,
	"dia_semana" smallint NOT NULL,
	"hora_inicio" time NOT NULL,
	"hora_fim" time NOT NULL
);
--> statement-breakpoint
CREATE TABLE "feriados" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"data" date NOT NULL,
	"descricao" text NOT NULL
);
--> statement-breakpoint
CREATE TABLE "mensagens" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"conversa_id" uuid NOT NULL,
	"autor" "autor_mensagem" NOT NULL,
	"conteudo" text NOT NULL,
	"tool_calls" jsonb,
	"whatsapp_message_id" text,
	"processada_em" timestamp with time zone,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "mensagens_whatsapp_message_id_unique" UNIQUE("whatsapp_message_id")
);
--> statement-breakpoint
CREATE TABLE "pacientes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"telefone" varchar(20) NOT NULL,
	"nome" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "procedimentos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"duracao_min" integer NOT NULL,
	"preco_texto" text,
	"orientacoes" text,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "profissionais" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"nome" text NOT NULL,
	"especialidades" text[] DEFAULT '{}'::text[] NOT NULL,
	"calendario_id" text,
	"ativo" boolean DEFAULT true NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usuarios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"email" varchar(255) NOT NULL,
	"senha_hash" text NOT NULL,
	"nome" text NOT NULL,
	"papel" "papel_usuario" DEFAULT 'recepcao' NOT NULL,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "consultas" ADD CONSTRAINT "consultas_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultas" ADD CONSTRAINT "consultas_paciente_id_pacientes_id_fk" FOREIGN KEY ("paciente_id") REFERENCES "public"."pacientes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultas" ADD CONSTRAINT "consultas_profissional_id_profissionais_id_fk" FOREIGN KEY ("profissional_id") REFERENCES "public"."profissionais"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "consultas" ADD CONSTRAINT "consultas_procedimento_id_procedimentos_id_fk" FOREIGN KEY ("procedimento_id") REFERENCES "public"."procedimentos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversas" ADD CONSTRAINT "conversas_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "conversas" ADD CONSTRAINT "conversas_paciente_id_pacientes_id_fk" FOREIGN KEY ("paciente_id") REFERENCES "public"."pacientes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "documentos_conhecimento" ADD CONSTRAINT "documentos_conhecimento_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expedientes_profissional" ADD CONSTRAINT "expedientes_profissional_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expedientes_profissional" ADD CONSTRAINT "expedientes_profissional_profissional_id_profissionais_id_fk" FOREIGN KEY ("profissional_id") REFERENCES "public"."profissionais"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "feriados" ADD CONSTRAINT "feriados_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "mensagens" ADD CONSTRAINT "mensagens_conversa_id_conversas_id_fk" FOREIGN KEY ("conversa_id") REFERENCES "public"."conversas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pacientes" ADD CONSTRAINT "pacientes_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "procedimentos" ADD CONSTRAINT "procedimentos_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "profissionais" ADD CONSTRAINT "profissionais_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usuarios" ADD CONSTRAINT "usuarios_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "consultas_clinica_inicio_idx" ON "consultas" USING btree ("clinica_id","inicio");--> statement-breakpoint
CREATE INDEX "consultas_paciente_idx" ON "consultas" USING btree ("paciente_id");--> statement-breakpoint
CREATE INDEX "consultas_profissional_inicio_idx" ON "consultas" USING btree ("profissional_id","inicio");--> statement-breakpoint
CREATE INDEX "conversas_clinica_ultima_idx" ON "conversas" USING btree ("clinica_id","ultima_mensagem_em");--> statement-breakpoint
CREATE INDEX "conversas_paciente_idx" ON "conversas" USING btree ("paciente_id");--> statement-breakpoint
CREATE UNIQUE INDEX "documentos_clinica_titulo_uk" ON "documentos_conhecimento" USING btree ("clinica_id","titulo");--> statement-breakpoint
CREATE INDEX "expedientes_clinica_idx" ON "expedientes_profissional" USING btree ("clinica_id");--> statement-breakpoint
CREATE UNIQUE INDEX "expedientes_profissional_dia_inicio_uk" ON "expedientes_profissional" USING btree ("profissional_id","dia_semana","hora_inicio");--> statement-breakpoint
CREATE UNIQUE INDEX "feriados_clinica_data_uk" ON "feriados" USING btree ("clinica_id","data");--> statement-breakpoint
CREATE INDEX "mensagens_conversa_criado_idx" ON "mensagens" USING btree ("conversa_id","criado_em");--> statement-breakpoint
CREATE INDEX "mensagens_clinica_idx" ON "mensagens" USING btree ("clinica_id");--> statement-breakpoint
CREATE UNIQUE INDEX "pacientes_clinica_telefone_uk" ON "pacientes" USING btree ("clinica_id","telefone");--> statement-breakpoint
CREATE UNIQUE INDEX "procedimentos_clinica_nome_uk" ON "procedimentos" USING btree ("clinica_id","nome");--> statement-breakpoint
CREATE INDEX "profissionais_clinica_idx" ON "profissionais" USING btree ("clinica_id");--> statement-breakpoint
CREATE UNIQUE INDEX "usuarios_email_uk" ON "usuarios" USING btree ("email");