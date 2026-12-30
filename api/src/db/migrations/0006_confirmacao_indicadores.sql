CREATE TABLE "buscas_conhecimento" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"pergunta" text NOT NULL,
	"documento_id" uuid,
	"documento_titulo" text,
	"similaridade" real,
	"criado_em" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "handoffs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"conversa_id" uuid NOT NULL,
	"origem" "origem_handoff" NOT NULL,
	"motivo" text,
	"resumo" text,
	"iniciado_em" timestamp with time zone DEFAULT now() NOT NULL,
	"encerrado_em" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "mensagens" ADD COLUMN "botoes" jsonb;--> statement-breakpoint
ALTER TABLE "buscas_conhecimento" ADD CONSTRAINT "buscas_conhecimento_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handoffs" ADD CONSTRAINT "handoffs_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "handoffs" ADD CONSTRAINT "handoffs_conversa_id_conversas_id_fk" FOREIGN KEY ("conversa_id") REFERENCES "public"."conversas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "buscas_clinica_criado_idx" ON "buscas_conhecimento" USING btree ("clinica_id","criado_em");--> statement-breakpoint
CREATE INDEX "handoffs_clinica_inicio_idx" ON "handoffs" USING btree ("clinica_id","iniciado_em");--> statement-breakpoint
CREATE INDEX "handoffs_conversa_idx" ON "handoffs" USING btree ("conversa_id");