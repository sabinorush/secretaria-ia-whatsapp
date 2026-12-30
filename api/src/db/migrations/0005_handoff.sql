CREATE TYPE "public"."origem_handoff" AS ENUM('bot', 'painel');--> statement-breakpoint
ALTER TABLE "conversas" ADD COLUMN "handoff_origem" "origem_handoff";--> statement-breakpoint
ALTER TABLE "conversas" ADD COLUMN "handoff_motivo" text;--> statement-breakpoint
ALTER TABLE "conversas" ADD COLUMN "handoff_resumo" text;--> statement-breakpoint
ALTER TABLE "conversas" ADD COLUMN "handoff_em" timestamp with time zone;