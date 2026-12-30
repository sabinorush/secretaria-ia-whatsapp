import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { consultas, feriados, pacientes, procedimentos, profissionais } from '../src/db/schema.js';
import { criarAmbiente, criarFilaFalsa } from './ajuda.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV, criarClinicaTeste, entrar } from './painel-ajuda.js';

const { fila } = criarFilaFalsa();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let clinicaB: Awaited<ReturnType<typeof criarClinicaTeste>>;
let a: { headers: { cookie: string } };
let b: { headers: { cookie: string } };
const ids: Record<string, string> = {};

beforeAll(async () => {
  amb = await criarAmbiente({ fila });
  clinicaB = await criarClinicaTeste(amb.db);
  a = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.4.0.1');
  b = await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.4.0.2');

  const [prof] = await amb.db.insert(profissionais).values({ clinica_id: clinicaB.clinicaId, nome: 'Dra. Teste' }).returning();
  await amb.db.insert(profissionais).values({ clinica_id: clinicaB.clinicaId, nome: 'Dr. Inativo', ativo: false });
  const [proc] = await amb.db
    .insert(procedimentos)
    .values({ clinica_id: clinicaB.clinicaId, nome: 'Limpeza de teste', duracao_min: 30 })
    .returning();
  const [pac] = await amb.db.insert(pacientes).values({ clinica_id: clinicaB.clinicaId, telefone: '5598000000001', nome: 'Paciente Agenda' }).returning();
  const nova = (inicio: string, fim: string, status: 'agendada' | 'cancelada', extra: object = {}) =>
    amb.db
      .insert(consultas)
      .values({
        clinica_id: clinicaB.clinicaId,
        paciente_id: pac!.id,
        profissional_id: prof!.id,
        procedimento_id: proc!.id,
        inicio: new Date(inicio),
        fim: new Date(fim),
        status,
        ...extra,
      })
      .returning();
  // America/Sao_Paulo = UTC-3
  ids.manha = (await nova('2026-10-13T12:00:00Z', '2026-10-13T12:30:00Z', 'agendada', { remarcacoes: 1, remarcada_de: new Date('2026-10-12T12:00:00Z') }))[0]!.id;
  ids.cancelada = (await nova('2026-10-13T13:00:00Z', '2026-10-13T13:30:00Z', 'cancelada'))[0]!.id;
  ids.ultimaDoDia = (await nova('2026-10-14T02:00:00Z', '2026-10-14T02:30:00Z', 'agendada'))[0]!.id; // 23:00 de 13/10 local
  ids.diaSeguinte = (await nova('2026-10-14T03:00:00Z', '2026-10-14T03:30:00Z', 'agendada'))[0]!.id; // 00:00 de 14/10 local
  ids.profissional = prof!.id;
  await amb.db.insert(feriados).values([
    { clinica_id: clinicaB.clinicaId, data: '2026-10-12', descricao: 'Feriado de teste' },
    { clinica_id: clinicaB.clinicaId, data: '2026-11-20', descricao: 'Fora do período' },
  ]);
});
afterAll(async () => {
  await amb.limpar();
  await clinicaB.apagar();
  await amb.encerrar();
});

const agenda = (query: string, h = b.headers) => amb.app.inject({ method: 'GET', url: `/painel/agenda?${query}`, headers: h });

describe('GET /painel/agenda', () => {
  it('devolve fuso, profissionais, consultas (inclusive canceladas) e feriados do período, no formato do contrato', async () => {
    const res = await agenda('inicio=2026-10-12&fim=2026-10-13');
    expect(res.statusCode).toBe(200);
    const corpo = res.json();
    expect(corpo.fuso).toBe('America/Sao_Paulo');
    expect(corpo.profissionais).toEqual([{ id: ids.profissional, nome: 'Dra. Teste' }]); // inativo sem consulta fica de fora
    expect(corpo.feriados).toEqual([{ data: '2026-10-12', descricao: 'Feriado de teste' }]);

    // a consulta das 00:00 de 14/10 (local) fica de fora; a das 23:00 de 13/10 entra
    expect(corpo.consultas.map((c: { id: string }) => c.id)).toEqual([ids.manha, ids.cancelada, ids.ultimaDoDia]);
    expect(corpo.consultas[0]).toEqual({
      id: ids.manha,
      inicio: '2026-10-13T09:00:00-03:00',
      fim: '2026-10-13T09:30:00-03:00',
      status: 'agendada',
      profissionalId: ids.profissional,
      paciente: { id: expect.any(String), nome: 'Paciente Agenda', telefone: expect.any(String) },
      procedimento: { id: expect.any(String), nome: 'Limpeza de teste' },
      remarcacoes: 1,
      remarcadaDe: '2026-10-12T09:00:00-03:00',
      confirmacao: { situacao: 'nao_enviada', enviadaEm: null, respondidaEm: null },
    });
    expect(corpo.consultas[1]).toMatchObject({ status: 'cancelada', remarcadaDe: null, remarcacoes: 0 });
  });

  it('valida o período: 31 dias no máximo, fim >= início, datas reais', async () => {
    expect((await agenda('inicio=2026-10-01&fim=2026-11-01')).statusCode).toBe(200); // 31 dias de diferença
    const longo = await agenda('inicio=2026-10-01&fim=2026-11-02');
    expect(longo.statusCode).toBe(422);
    expect(longo.json().erro).toBe('periodo_invalido');
    expect((await agenda('inicio=2026-10-10&fim=2026-10-09')).statusCode).toBe(422);
    expect((await agenda('inicio=2026-02-31&fim=2026-03-02')).statusCode).toBe(422);
    expect((await agenda('inicio=ontem&fim=2026-03-02')).statusCode).toBe(400);
    expect((await agenda('inicio=2026-10-01')).statusCode).toBe(400);
  });

  it('isolamento: a outra clínica não vê consultas, profissionais nem feriados desta', async () => {
    const res = await agenda('inicio=2026-10-12&fim=2026-10-14', a.headers);
    expect(res.statusCode).toBe(200);
    const corpo = res.json();
    const idsConsultas = corpo.consultas.map((c: { id: string }) => c.id);
    for (const id of [ids.manha, ids.cancelada, ids.ultimaDoDia, ids.diaSeguinte]) expect(idsConsultas).not.toContain(id);
    expect(corpo.profissionais.some((p: { id: string }) => p.id === ids.profissional)).toBe(false);
    expect(corpo.feriados.some((f: { descricao: string }) => f.descricao === 'Feriado de teste')).toBe(false);
  });
});
