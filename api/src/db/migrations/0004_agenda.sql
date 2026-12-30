ALTER TABLE "consultas" ADD COLUMN "motivo_cancelamento" text;--> statement-breakpoint
ALTER TABLE "consultas" ADD COLUMN "cancelada_em" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "consultas" ADD COLUMN "agenda_pendente" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "procedimentos" ADD COLUMN "especialidade_exigida" text;