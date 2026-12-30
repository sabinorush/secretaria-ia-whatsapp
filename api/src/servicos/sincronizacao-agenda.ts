import { eq } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { clinicas, consultas, pacientes, procedimentos, profissionais } from '../db/schema.js';
import type { AgendaProvider, EventoAgenda } from '../providers/agenda/AgendaProvider.js';
import type { FilaAgenda } from './contexto.js';

interface Dependencias {
  db: Db;
  agenda: AgendaProvider;
}

export type ResultadoSync = 'criado' | 'movido' | 'removido' | 'sem_calendario' | 'sem_provider' | 'nada';

/**
 * Leva o calendário externo ao estado desejado da consulta (idempotente). Lança em caso de falha
 * do Google para o job tentar de novo com backoff; `agenda_pendente` só desce depois do sucesso.
 */
export async function sincronizarConsulta(dep: Dependencias, consultaId: string): Promise<ResultadoSync> {
  const [c] = await dep.db
    .select({
      id: consultas.id,
      status: consultas.status,
      inicio: consultas.inicio,
      fim: consultas.fim,
      eventoId: consultas.evento_externo_id,
      calendarioId: profissionais.calendario_id,
      profNome: profissionais.nome,
      procNome: procedimentos.nome,
      pacNome: pacientes.nome,
      pacTelefone: pacientes.telefone,
      fuso: clinicas.fuso,
    })
    .from(consultas)
    .innerJoin(profissionais, eq(profissionais.id, consultas.profissional_id))
    .innerJoin(procedimentos, eq(procedimentos.id, consultas.procedimento_id))
    .innerJoin(pacientes, eq(pacientes.id, consultas.paciente_id))
    .innerJoin(clinicas, eq(clinicas.id, consultas.clinica_id))
    .where(eq(consultas.id, consultaId));
  if (!c) return 'nada';

  const concluir = async (eventoId: string | null) => {
    await dep.db.update(consultas).set({ evento_externo_id: eventoId, agenda_pendente: false }).where(eq(consultas.id, c.id));
  };

  if (!c.calendarioId) {
    await concluir(c.eventoId); // profissional sem espelho: nada a fazer
    return 'sem_calendario';
  }
  if (!dep.agenda.ativo) return 'sem_provider'; // continua pendente até haver credenciais

  const evento: EventoAgenda = {
    titulo: `${c.procNome} - ${c.pacNome ?? c.pacTelefone}`,
    descricao: [
      `Paciente: ${c.pacNome ?? '(sem nome)'}`,
      `Telefone: ${c.pacTelefone}`,
      `Procedimento: ${c.procNome}`,
      `Profissional: ${c.profNome}`,
      'Agendado pela secretária virtual (o Postgres é a fonte de verdade).',
    ].join('\n'),
    inicio: c.inicio,
    fim: c.fim,
    fuso: c.fuso,
  };

  if (c.status === 'cancelada') {
    if (!c.eventoId) {
      await concluir(null);
      return 'nada';
    }
    await dep.agenda.removerEvento(c.calendarioId, c.eventoId);
    await concluir(null);
    return 'removido';
  }
  if (!c.eventoId) {
    const id = await dep.agenda.criarEvento(c.calendarioId, evento);
    await concluir(id);
    return 'criado';
  }
  await dep.agenda.moverEvento(c.calendarioId, c.eventoId, evento);
  await concluir(c.eventoId);
  return 'movido';
}

/** Reenfileira tudo o que ficou com o espelho pendente (falha do Google, credenciais ausentes, Redis fora). */
export async function reprocessarPendentes(db: Db, fila: Pick<FilaAgenda, 'enfileirar'>): Promise<number> {
  const pendentes = await db.select({ id: consultas.id }).from(consultas).where(eq(consultas.agenda_pendente, true));
  for (const p of pendentes) await fila.enfileirar(p.id);
  return pendentes.length;
}
