-- Impede agendamento duplo: um profissional não pode ter duas consultas sobrepostas,
-- ignorando as canceladas. Requer a extensão btree_gist (migração 0000).
ALTER TABLE "consultas"
  ADD CONSTRAINT "consultas_fim_depois_inicio_ck" CHECK ("fim" > "inicio");
--> statement-breakpoint
ALTER TABLE "consultas"
  ADD CONSTRAINT "consultas_sem_sobreposicao_ex"
  EXCLUDE USING gist (
    "profissional_id" WITH =,
    tstzrange("inicio", "fim") WITH &&
  ) WHERE ("status" <> 'cancelada');
