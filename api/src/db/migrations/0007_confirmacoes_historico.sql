CREATE TABLE "confirmacoes_enviadas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"clinica_id" uuid NOT NULL,
	"consulta_id" uuid NOT NULL,
	"inicio_consulta" timestamp with time zone NOT NULL,
	"enviada_em" timestamp with time zone NOT NULL,
	"resposta" text,
	"respondida_em" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "buscas_conhecimento" ADD COLUMN "sem_resposta" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "buscas_conhecimento" ADD COLUMN "desconsiderada" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "confirmacoes_enviadas" ADD CONSTRAINT "confirmacoes_enviadas_clinica_id_clinicas_id_fk" FOREIGN KEY ("clinica_id") REFERENCES "public"."clinicas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "confirmacoes_enviadas" ADD CONSTRAINT "confirmacoes_enviadas_consulta_id_consultas_id_fk" FOREIGN KEY ("consulta_id") REFERENCES "public"."consultas"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "confirmacoes_clinica_enviada_idx" ON "confirmacoes_enviadas" USING btree ("clinica_id","enviada_em");--> statement-breakpoint
CREATE INDEX "confirmacoes_consulta_idx" ON "confirmacoes_enviadas" USING btree ("consulta_id");--> statement-breakpoint
-- Preenche o histórico com as confirmações já enviadas (estado atual das consultas)
INSERT INTO "confirmacoes_enviadas" ("clinica_id", "consulta_id", "inicio_consulta", "enviada_em", "resposta", "respondida_em")
SELECT "clinica_id", "id", "inicio", "confirmacao_enviada_em",
  CASE WHEN "status" = 'confirmada' THEN 'confirmada' WHEN "status" = 'agendada' AND "confirmacao_respondida_em" IS NOT NULL THEN 'remarcacao_pedida' END,
  CASE WHEN "status" = 'confirmada' OR ("status" = 'agendada' AND "confirmacao_respondida_em" IS NOT NULL) THEN "confirmacao_respondida_em" END
FROM "consultas" WHERE "confirmacao_enviada_em" IS NOT NULL;
