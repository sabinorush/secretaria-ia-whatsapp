import { eq, sql } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { clinicas, pacientes } from '../db/schema.js';
import { ErroNegocio } from './erros.js';

export interface ResultadoPaciente {
  id: string;
  nome: string | null;
  telefone: string;
  criado: boolean;
}

/**
 * Busca o paciente por clínica + telefone (só dígitos) e cria se não existir.
 * Se `nome` vier preenchido, grava/atualiza o nome.
 */
export async function buscarOuCriarPaciente(
  db: Db,
  entrada: { clinicaId: string; telefone: string; nome?: string | null },
): Promise<ResultadoPaciente> {
  const telefone = entrada.telefone.replace(/\D/g, '');
  if (telefone.length < 8 || telefone.length > 20) throw new ErroNegocio(422, 'Telefone inválido');

  const [clinica] = await db.select({ id: clinicas.id }).from(clinicas).where(eq(clinicas.id, entrada.clinicaId));
  if (!clinica) throw new ErroNegocio(404, 'Clínica não encontrada');

  const nome = entrada.nome?.trim() || null;
  // xmax = 0 só em linha recém-inserida (não atualizada pelo ON CONFLICT)
  const [linha] = await db
    .insert(pacientes)
    .values({ clinica_id: entrada.clinicaId, telefone, nome })
    .onConflictDoUpdate({
      target: [pacientes.clinica_id, pacientes.telefone],
      set: { nome: sql`coalesce(excluded.nome, ${pacientes.nome})` },
    })
    .returning({ id: pacientes.id, nome: pacientes.nome, telefone: pacientes.telefone, criado: sql<boolean>`(xmax = 0)` });
  if (!linha) throw new Error('Falha ao obter o paciente');
  return linha;
}
