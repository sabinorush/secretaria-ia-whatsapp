import { and, eq, inArray } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  clinicas,
  confirmacoesEnviadas,
  consultas,
  expedientesProfissional,
  feriados,
  pacientes,
  procedimentos,
  profissionais,
} from '../src/db/schema.js';
import { AgendaNula, type AgendaProvider, type EventoAgenda } from '../src/providers/agenda/AgendaProvider.js';
import { dataLocal, formatarComOffset, instanteLocal } from '../src/servicos/fuso.js';
import { sincronizarConsulta } from '../src/servicos/sincronizacao-agenda.js';
import { AUTH, criarAmbiente, criarFilaFalsa } from './ajuda.js';

// Relógio controlado: segunda-feira 05/10/2026, 10:00 em São Paulo (UTC-3)
let agoraAtual = new Date('2026-10-05T10:00:00-03:00');
const agora = () => agoraAtual;

const { fila } = criarFilaFalsa();
const sincronizadas: string[] = [];
const filaAgenda = {
  enfileirar: async (id: string) => {
    sincronizadas.push(id);
  },
  fechar: async () => {},
};

let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let clinicaId: string;
let profAna: string; // Clínica geral, seg-sex
let profBeto: string; // Ortodontia, ter/qui/sáb
let procLimpeza: string; // Clínica geral, 45 min
let procOrto: string; // Ortodontia, 40 min
let procCanal: string; // Endodontia, 90 min (ninguém atende)
const pacientesCriados: string[] = [];

const hf = {
  seg: { abre: '08:00', fecha: '18:00' },
  ter: { abre: '08:00', fecha: '18:00' },
  qua: { abre: '08:00', fecha: '18:00' },
  qui: { abre: '08:00', fecha: '18:00' },
  sex: { abre: '08:00', fecha: '17:00' },
  sab: { abre: '08:00', fecha: '12:00' },
  dom: null,
  intervalo_almoco: { inicio: '12:00', fim: '13:00' },
};

beforeAll(async () => {
  amb = await criarAmbiente({ fila, agora, filaAgenda });
  const [c] = await amb.db
    .insert(clinicas)
    .values({ nome: 'Clínica Teste Agenda', telefone_whatsapp: '5500000000001', horario_funcionamento: hf, fuso: 'America/Sao_Paulo' })
    .returning();
  clinicaId = c!.id;
  const profs = await amb.db
    .insert(profissionais)
    .values([
      { clinica_id: clinicaId, nome: 'Dra. Ana Geral', especialidades: ['Clínica geral'] },
      { clinica_id: clinicaId, nome: 'Dr. Beto Orto', especialidades: ['Ortodontia'] },
    ])
    .returning();
  profAna = profs[0]!.id;
  profBeto = profs[1]!.id;
  const exp = (profissional_id: string, dia: number, ini: string, fim: string) => ({
    clinica_id: clinicaId,
    profissional_id,
    dia_semana: dia,
    hora_inicio: ini,
    hora_fim: fim,
  });
  await amb.db.insert(expedientesProfissional).values([
    ...[1, 2, 3, 4].flatMap((d) => [exp(profAna, d, '08:00', '12:00'), exp(profAna, d, '13:00', '18:00')]),
    exp(profAna, 5, '08:00', '12:00'),
    exp(profAna, 5, '13:00', '17:00'),
    ...[2, 4].flatMap((d) => [exp(profBeto, d, '08:00', '12:00'), exp(profBeto, d, '13:00', '18:00')]),
    exp(profBeto, 6, '08:00', '12:00'),
  ]);
  const procs = await amb.db
    .insert(procedimentos)
    .values([
      { clinica_id: clinicaId, nome: 'Limpeza teste', duracao_min: 45, preco_texto: 'R$ 180,00', orientacoes: 'Escove os dentes', especialidade_exigida: 'Clínica geral' },
      { clinica_id: clinicaId, nome: 'Ortodontia teste', duracao_min: 40, especialidade_exigida: 'Ortodontia' },
      { clinica_id: clinicaId, nome: 'Canal teste', duracao_min: 90, especialidade_exigida: 'Endodontia' },
    ])
    .returning();
  procLimpeza = procs[0]!.id;
  procOrto = procs[1]!.id;
  procCanal = procs[2]!.id;
  await amb.db.insert(feriados).values({ clinica_id: clinicaId, data: '2026-10-12', descricao: 'Nossa Senhora Aparecida' });
});

afterAll(async () => {
  await amb.db.delete(confirmacoesEnviadas).where(eq(confirmacoesEnviadas.clinica_id, clinicaId));
  await amb.db.delete(consultas).where(eq(consultas.clinica_id, clinicaId));
  if (pacientesCriados.length) await amb.db.delete(pacientes).where(inArray(pacientes.id, pacientesCriados));
  await amb.db.delete(expedientesProfissional).where(eq(expedientesProfissional.clinica_id, clinicaId));
  await amb.db.delete(profissionais).where(eq(profissionais.clinica_id, clinicaId));
  await amb.db.delete(feriados).where(eq(feriados.clinica_id, clinicaId));
  await amb.db.delete(procedimentos).where(eq(procedimentos.clinica_id, clinicaId));
  await amb.db.delete(clinicas).where(eq(clinicas.id, clinicaId));
  await amb.encerrar();
});

let seq = 0;
async function novoPaciente(nome = 'Paciente Teste') {
  const [p] = await amb.db
    .insert(pacientes)
    .values({ clinica_id: clinicaId, telefone: `5597${String(Date.now()).slice(-6)}${seq++}`.slice(0, 15), nome })
    .returning();
  pacientesCriados.push(p!.id);
  return p!.id;
}

const post = (url: string, payload: unknown, headers: Record<string, string> = AUTH) =>
  amb.app.inject({ method: 'POST', url, headers, payload: payload as object });

const buscar = async (extra: Record<string, unknown>) => {
  const res = await post('/internal/horarios/buscar', { clinicaId, procedimento: 'limpeza', ...extra });
  return { status: res.statusCode, corpo: res.json() };
};

const agendar = (pacienteId: string, inicio: string, extra: Record<string, unknown> = {}) =>
  post('/internal/consultas', { clinicaId, pacienteId, procedimentoId: procLimpeza, profissionalId: profAna, inicio, ...extra });

describe('fuso', () => {
  it('converte data local <-> instante e formata com offset', () => {
    const d = instanteLocal('2026-10-13', 9 * 60, 'America/Sao_Paulo');
    expect(d.toISOString()).toBe('2026-10-13T12:00:00.000Z');
    expect(formatarComOffset(d, 'America/Sao_Paulo')).toBe('2026-10-13T09:00:00-03:00');
    expect(dataLocal(new Date('2026-10-13T01:30:00Z'), 'America/Sao_Paulo')).toBe('2026-10-12');
  });
});

describe('POST /internal/horarios/buscar', () => {
  it('exige token', async () => {
    const res = await post('/internal/horarios/buscar', { clinicaId, procedimento: 'limpeza' }, {});
    expect(res.statusCode).toBe(401);
  });

  it('dia útil: até 3 opções no dia pedido, na grade, dentro do expediente e fora do almoço', async () => {
    const { status, corpo } = await buscar({ dataPreferida: '2026-10-06' });
    expect(status).toBe(200);
    expect(corpo.procedimento).toMatchObject({ nome: 'Limpeza teste', duracao_min: 45 });
    expect(corpo.horarios).toHaveLength(3);
    for (const h of corpo.horarios) {
      expect(h.inicio).toMatch(/^2026-10-06T\d{2}:(00|30):00-03:00$/);
      expect(h.profissional).toEqual({ id: profAna, nome: 'Dra. Ana Geral' });
      const hora = Number(h.inicio.slice(11, 13)) * 60 + Number(h.inicio.slice(14, 16));
      const fim = Number(h.fim.slice(11, 13)) * 60 + Number(h.fim.slice(14, 16));
      expect(fim - hora).toBe(45);
      expect(hora >= 480 && fim <= 720).toBe(hora < 720 ? true : hora >= 780 && fim <= 1080);
    }
    // opções variadas (não coladas): espaçadas por pelo menos 90 min
    const inicios = corpo.horarios.map((h: { inicio: string }) => new Date(h.inicio).getTime());
    expect(inicios[1] - inicios[0]).toBeGreaterThanOrEqual(90 * 60000);
    expect(corpo.observacao).toBeUndefined();
  });

  it('padrão = hoje e respeita antecedência mínima e o almoço (agora 10:00 + 2h cai no almoço -> 13:00)', async () => {
    const { corpo } = await buscar({});
    expect(corpo.horarios[0].inicio).toBe('2026-10-05T13:00:00-03:00');
  });

  it('data passada é ajustada para hoje, com observação', async () => {
    const { corpo } = await buscar({ dataPreferida: '2026-10-01' });
    expect(corpo.horarios[0].inicio.startsWith('2026-10-05')).toBe(true);
    expect(corpo.observacao).toContain('já passou');
  });

  it('sábado sem o profissional: avança para o próximo dia útil e explica', async () => {
    const { corpo } = await buscar({ dataPreferida: '2026-10-10' });
    expect(corpo.horarios.length).toBeGreaterThan(0);
    expect(corpo.horarios[0].inicio.startsWith('2026-10-13')).toBe(true); // dom fechado, seg 12/10 feriado
    expect(corpo.observacao).toContain('Em sábado, 10/10');
  });

  it('sábado com profissional que atende no sábado: só até o fechamento (12h)', async () => {
    const res = await post('/internal/horarios/buscar', { clinicaId, procedimento: 'ortodontia', dataPreferida: '2026-10-10' });
    const { horarios } = res.json();
    expect(horarios.length).toBeGreaterThan(0);
    for (const h of horarios) {
      expect(h.inicio.startsWith('2026-10-10')).toBe(true);
      expect(h.fim.slice(11, 16) <= '12:00').toBe(true);
    }
  });

  it('feriado: pula para o próximo dia e cita o feriado', async () => {
    const { corpo } = await buscar({ dataPreferida: '2026-10-12' });
    expect(corpo.horarios[0].inicio.startsWith('2026-10-13')).toBe(true);
    expect(corpo.observacao).toMatch(/feriado \(Nossa Senhora Aparecida\)/);
  });

  it('período manhã / tarde', async () => {
    const manha = await buscar({ dataPreferida: '2026-10-06', periodo: 'manha' });
    expect(manha.corpo.horarios.every((h: { inicio: string }) => h.inicio.slice(11, 13) < '12')).toBe(true);
    const tarde = await buscar({ dataPreferida: '2026-10-06', periodo: 'tarde' });
    expect(tarde.corpo.horarios.length).toBeGreaterThan(0);
    expect(tarde.corpo.horarios.every((h: { inicio: string }) => h.inicio.slice(11, 13) >= '13')).toBe(true);
  });

  it('procedimento inexistente: 422 com as opções válidas', async () => {
    const { status, corpo } = await buscar({ procedimento: 'transplante de cabelo' });
    expect(status).toBe(422);
    expect(corpo.erro).toBe('procedimento_nao_encontrado');
    expect(corpo.opcoes).toEqual(['Canal teste', 'Limpeza teste', 'Ortodontia teste']);
    expect(corpo.mensagem).toContain('Limpeza teste');
  });

  it('procedimento sem profissional que o realize: lista vazia com observação', async () => {
    const { status, corpo } = await buscar({ procedimento: 'canal' });
    expect(status).toBe(200);
    expect(corpo.horarios).toEqual([]);
    expect(corpo.observacao).toContain('Não há horários');
  });

  it('filtro de profissional por nome aproximado; inexistente e que não atende dão 422', async () => {
    const ok = await buscar({ procedimento: 'ortodontia', profissional: 'beto', dataPreferida: '2026-10-06' });
    expect(ok.corpo.horarios[0].profissional.id).toBe(profBeto);
    const naoAtende = await buscar({ procedimento: 'ortodontia', profissional: 'Ana' });
    expect(naoAtende.status).toBe(422);
    expect(naoAtende.corpo.erro).toBe('profissional_nao_atende');
    const inexistente = await buscar({ profissional: 'Fulano' });
    expect(inexistente.corpo.erro).toBe('profissional_nao_encontrado');
  });

  it('reconhece o procedimento por id e por termo coloquial', async () => {
    expect((await buscar({ procedimento: procOrto, dataPreferida: '2026-10-06' })).corpo.procedimento.nome).toBe('Ortodontia teste');
    expect((await buscar({ procedimento: 'aparelho', dataPreferida: '2026-10-06' })).corpo.procedimento.nome).toBe('Ortodontia teste');
  });
});

describe('POST /internal/horarios/buscar com horaPreferida', () => {
  const hora = async (extra: Record<string, unknown>) => {
    const r = await buscar({ dataPreferida: '2026-10-06', horaPreferida: '09:00', ...extra });
    if (r.status !== 200) throw new Error(JSON.stringify(r.corpo));
    return r.corpo;
  };
  const horas = (c: { horarios: { inicio: string }[] }) => c.horarios.map((h) => h.inicio.slice(11, 16));

  it('horário exato livre vem em primeiro, seguido de uma opção antes e uma depois', async () => {
    const c = await hora({});
    expect(c.horaPreferidaDisponivel).toBe(true);
    expect(c.horarios[0].inicio).toBe('2026-10-06T09:00:00-03:00');
    expect(horas(c)).toEqual(['09:00', '08:30', '09:30']);
    expect(c.observacao).toBeUndefined();
  });

  it('periodo é ignorado quando horaPreferida vem; sem horaPreferida o campo não aparece', async () => {
    const c = await hora({ periodo: 'tarde' });
    expect(c.horarios[0].inicio).toBe('2026-10-06T09:00:00-03:00');
    const sem = await buscar({ dataPreferida: '2026-10-06' });
    expect(sem.corpo.horaPreferidaDisponivel).toBeUndefined();
  });

  it('formato inválido é recusado (400)', async () => {
    expect((await buscar({ horaPreferida: '9h' })).status).toBe(400);
    expect((await buscar({ horaPreferida: '25:00' })).status).toBe(400);
  });

  it('horário ocupado: disponivel=false, motivo "ocupado" só porque há consulta, e opções vizinhas', async () => {
    const pac = await novoPaciente();
    expect((await agendar(pac, '2026-10-09T09:00:00-03:00')).statusCode).toBe(201);
    const c = await hora({ dataPreferida: '2026-10-09' });
    expect(c.horaPreferidaDisponivel).toBe(false);
    expect(c.observacao).toMatch(/ocupado/);
    expect(c.observacao).toContain('09:00 de sexta-feira, 09/10');
    expect(horas(c)).not.toContain('09:00');
    expect(c.horarios.length).toBeGreaterThan(0);
    const cf = await hora({ dataPreferida: '2026-10-09', profissional: 'ana' });
    expect(cf.observacao).toContain('Dra. Ana Geral já tem consulta');
  });

  it('fora da grade: cita a grade', async () => {
    const c = await hora({ horaPreferida: '09:15' });
    expect(c.horaPreferidaDisponivel).toBe(false);
    expect(c.observacao).toContain('fora da grade de início');
    expect(c.observacao).toContain('30 em 30 minutos');
    expect(c.observacao).not.toMatch(/ocupado/);
  });

  it('fora do horário da clínica, almoço, domingo e feriado têm motivos próprios', async () => {
    expect((await hora({ horaPreferida: '07:00' })).observacao).toContain('fora do horário de funcionamento da clínica');
    expect((await hora({ horaPreferida: '17:30' })).observacao).toContain('fora do horário de funcionamento da clínica');
    expect((await hora({ horaPreferida: '12:30' })).observacao).toContain('intervalo de almoço');
    const dom = await hora({ dataPreferida: '2026-10-11' });
    expect(dom.observacao).toContain('a clínica não atende domingo');
    expect(dom.horarios[0].inicio.startsWith('2026-10-13')).toBe(true); // segunda 12/10 é feriado
    const fer = await hora({ dataPreferida: '2026-10-12' });
    expect(fer.observacao).toContain('feriado (Nossa Senhora Aparecida)');
    expect(fer.horaPreferidaDisponivel).toBe(false);
  });

  it('antecedência mínima e horário que já passou', async () => {
    const hoje = { dataPreferida: '2026-10-05' };
    expect((await hora({ ...hoje, horaPreferida: '11:00' })).observacao).toContain('antecedência');
    expect((await hora({ ...hoje, horaPreferida: '09:00' })).observacao).toContain('já passou');
    const ok = await hora({ ...hoje, horaPreferida: '14:00' });
    expect(ok.horaPreferidaDisponivel).toBe(true);
    expect(ok.horarios[0].inicio).toBe('2026-10-05T14:00:00-03:00');
  });

  it('dia da semana sem o profissional: com e sem filtro de profissional', async () => {
    const sem = await buscar({ procedimento: 'ortodontia', dataPreferida: '2026-10-07', horaPreferida: '09:00' });
    expect(sem.corpo.observacao).toContain('nenhum profissional que realiza este procedimento atende nesse dia da semana');
    const com = await buscar({ procedimento: 'ortodontia', profissional: 'beto', dataPreferida: '2026-10-07', horaPreferida: '09:00' });
    expect(com.corpo.observacao).toContain('Dr. Beto Orto não atende nesse dia da semana');
    expect(com.corpo.horarios[0].inicio.startsWith('2026-10-08')).toBe(true); // próxima data com vaga (quinta)
  });

  it('com e sem profissional; fora do expediente do profissional; qualquer profissional elegível serve', async () => {
    const [caio] = await amb.db
      .insert(profissionais)
      .values({ clinica_id: clinicaId, nome: 'Dr. Caio Geral', especialidades: ['Clínica geral'] })
      .returning();
    await amb.db.insert(expedientesProfissional).values({
      clinica_id: clinicaId, profissional_id: caio!.id, dia_semana: 5, hora_inicio: '08:00', hora_fim: '10:00',
    });
    try {
      // Ana está ocupada às 09:00 (teste anterior); sem filtro, Caio assume o horário exato
      const sex = { dataPreferida: '2026-10-09' };
      const semFiltro = await hora({ ...sex });
      expect(semFiltro.horaPreferidaDisponivel).toBe(true);
      expect(semFiltro.horarios[0]).toMatchObject({ inicio: '2026-10-09T09:00:00-03:00', profissional: { nome: 'Dr. Caio Geral' } });
      // filtrando Ana, continua ocupado
      expect((await hora({ ...sex, profissional: 'ana' })).horaPreferidaDisponivel).toBe(false);
      // Caio só atende até 10h: 10:30 é válido para a Ana, mas fora do expediente dele
      const caioFora = await hora({ ...sex, profissional: 'caio', horaPreferida: '10:30' });
      expect(caioFora.horaPreferidaDisponivel).toBe(false);
      expect(caioFora.observacao).toContain('fora do expediente do profissional');
      expect(caioFora.observacao).toContain('Dr. Caio Geral (08:00 às 10:00)');
      const semFiltroManha = await hora({ ...sex, horaPreferida: '10:30' });
      expect(semFiltroManha.horaPreferidaDisponivel).toBe(true);
      expect(semFiltroManha.horarios[0].profissional.nome).toBe('Dra. Ana Geral');
    } finally {
      await amb.db.delete(expedientesProfissional).where(eq(expedientesProfissional.profissional_id, caio!.id));
      await amb.db.delete(profissionais).where(eq(profissionais.id, caio!.id));
    }
  });
});

describe('agendar, conflito e concorrência', () => {
  it('agenda e devolve a consulta no formato do contrato', async () => {
    const pac = await novoPaciente();
    const antes = sincronizadas.length;
    const res = await agendar(pac, '2026-10-06T09:00:00-03:00');
    expect(res.statusCode).toBe(201);
    expect(res.json().consulta).toMatchObject({
      status: 'agendada',
      inicio: '2026-10-06T09:00:00-03:00',
      fim: '2026-10-06T09:45:00-03:00',
      procedimento: { id: procLimpeza, nome: 'Limpeza teste', orientacoes: 'Escove os dentes' },
      profissional: { id: profAna, nome: 'Dra. Ana Geral' },
      remarcacoes: 0,
    });
    expect(sincronizadas.length).toBe(antes + 1);
    const [linha] = await amb.db.select().from(consultas).where(eq(consultas.id, res.json().consulta.id));
    expect(linha).toMatchObject({ agenda_pendente: true, evento_externo_id: null });
  });

  it('aceita o mesmo instante em outro offset', async () => {
    const pac = await novoPaciente();
    const res = await agendar(pac, '2026-10-07T13:00:00Z'); // = 10:00 -03:00
    expect(res.statusCode).toBe(201);
    expect(res.json().consulta.inicio).toBe('2026-10-07T10:00:00-03:00');
  });

  it('conflito: 409 horario_indisponivel com alternativas (sem o horário ocupado)', async () => {
    const a = await novoPaciente();
    const b = await novoPaciente();
    expect((await agendar(a, '2026-10-06T14:00:00-03:00')).statusCode).toBe(201);
    const res = await agendar(b, '2026-10-06T14:30:00-03:00'); // sobrepõe (14:00-14:45)
    expect(res.statusCode).toBe(409);
    const corpo = res.json();
    expect(corpo.erro).toBe('horario_indisponivel');
    expect(typeof corpo.mensagem).toBe('string');
    expect(corpo.alternativas.length).toBeGreaterThan(0);
    expect(corpo.alternativas[0]).toHaveProperty('profissional.nome');
    const ocupados = ['2026-10-06T14:00:00-03:00', '2026-10-06T14:30:00-03:00'];
    expect(corpo.alternativas.some((h: { inicio: string }) => ocupados.includes(h.inicio))).toBe(false);
  });

  it('duas criações simultâneas do mesmo horário: uma vence (201) e a outra recebe 409, nunca 500', async () => {
    const [a, b] = [await novoPaciente(), await novoPaciente()];
    const [r1, r2] = await Promise.all([agendar(a, '2026-10-08T09:00:00-03:00'), agendar(b, '2026-10-08T09:00:00-03:00')]);
    expect([r1.statusCode, r2.statusCode].sort()).toEqual([201, 409]);
    const perdedor = r1.statusCode === 409 ? r1 : r2;
    expect(perdedor.json().erro).toBe('horario_indisponivel');
    const ocupadas = await amb.db
      .select()
      .from(consultas)
      .where(and(eq(consultas.profissional_id, profAna), eq(consultas.inicio, new Date('2026-10-08T09:00:00-03:00'))));
    expect(ocupadas).toHaveLength(1);
  });

  it('paciente não pode ter duas consultas sobrepostas (mesmo com profissionais diferentes)', async () => {
    const pac = await novoPaciente();
    expect((await agendar(pac, '2026-10-06T16:00:00-03:00')).statusCode).toBe(201); // Ana, 16:00-16:45
    const res = await post('/internal/consultas', {
      clinicaId,
      pacienteId: pac,
      procedimentoId: procOrto,
      profissionalId: profBeto,
      inicio: '2026-10-06T16:30:00-03:00', // Beto livre, mas o paciente não
    });
    expect(res.statusCode).toBe(409);
    expect(res.json().erro).toBe('paciente_com_consulta_no_horario');
  });

  it('rejeita horários inválidos', async () => {
    const pac = await novoPaciente();
    const erro = async (inicio: string) => {
      const r = await agendar(pac, inicio);
      return [r.statusCode, r.json().erro];
    };
    expect(await erro('2026-10-05T08:00:00-03:00')).toEqual([422, 'horario_no_passado']);
    expect(await erro('2026-10-05T11:00:00-03:00')).toEqual([422, 'antecedencia_minima']);
    expect(await erro('2026-10-06T09:00:00')).toEqual([422, 'data_invalida']);
    expect(await erro('2026-10-11T09:00:00-03:00')).toEqual([409, 'horario_indisponivel']); // domingo
    expect(await erro('2026-10-12T09:00:00-03:00')).toEqual([409, 'horario_indisponivel']); // feriado
    expect(await erro('2026-10-06T12:00:00-03:00')).toEqual([409, 'horario_indisponivel']); // almoço
    expect(await erro('2026-10-06T11:30:00-03:00')).toEqual([409, 'horario_indisponivel']); // invade o almoço
    expect(await erro('2026-10-06T09:15:00-03:00')).toEqual([409, 'horario_indisponivel']); // fora da grade
    expect(await erro('2026-10-06T17:30:00-03:00')).toEqual([409, 'horario_indisponivel']); // passa das 18h
  });

  it('valida profissional/procedimento/paciente', async () => {
    const pac = await novoPaciente();
    const naoAtende = await post('/internal/consultas', {
      clinicaId, pacienteId: pac, procedimentoId: procOrto, profissionalId: profAna, inicio: '2026-10-06T10:00:00-03:00',
    });
    expect(naoAtende.statusCode).toBe(422);
    expect(naoAtende.json().erro).toBe('profissional_nao_atende');
    const semPaciente = await agendar('44444444-4444-4444-8444-444444444444', '2026-10-06T10:00:00-03:00');
    expect(semPaciente.statusCode).toBe(404);
    expect(semPaciente.json().erro).toBe('paciente_nao_encontrado');
    expect((await agendar(pac, '2026-10-06T10:00:00-03:00', { procedimentoId: procCanal })).statusCode).toBe(422);
  });
});

describe('listar, remarcar e cancelar', () => {
  it('lista só as futuras não canceladas, em ordem', async () => {
    const pac = await novoPaciente();
    const c2 = (await agendar(pac, '2026-10-14T10:00:00-03:00')).json().consulta;
    const c1 = (await agendar(pac, '2026-10-13T10:00:00-03:00')).json().consulta;
    const c3 = (await agendar(pac, '2026-10-15T10:00:00-03:00')).json().consulta;
    await post(`/internal/consultas/${c3.id}/cancelar`, { clinicaId, pacienteId: pac, motivo: 'viagem' });
    await amb.db.insert(consultas).values({
      clinica_id: clinicaId, paciente_id: pac, profissional_id: profAna, procedimento_id: procLimpeza,
      inicio: new Date('2026-10-01T10:00:00-03:00'), fim: new Date('2026-10-01T10:45:00-03:00'),
    });
    const res = await amb.app.inject({ method: 'GET', url: `/internal/consultas?clinicaId=${clinicaId}&pacienteId=${pac}`, headers: AUTH });
    expect(res.statusCode).toBe(200);
    expect(res.json().consultas.map((c: { id: string }) => c.id)).toEqual([c1.id, c2.id]);
  });

  it('remarca na mesma linha: remarcada_de, remarcacoes e status voltam como especificado', async () => {
    const pac = await novoPaciente();
    const c = (await agendar(pac, '2026-10-20T09:00:00-03:00')).json().consulta;
    await amb.db.update(consultas).set({ status: 'confirmada' }).where(eq(consultas.id, c.id));
    const antes = sincronizadas.length;
    const res = await post(`/internal/consultas/${c.id}/remarcar`, { clinicaId, pacienteId: pac, inicio: '2026-10-21T15:00:00-03:00' });
    expect(res.statusCode).toBe(200);
    expect(res.json().consulta).toMatchObject({ id: c.id, status: 'agendada', inicio: '2026-10-21T15:00:00-03:00', remarcacoes: 1 });
    const [linha] = await amb.db.select().from(consultas).where(eq(consultas.id, c.id));
    expect(linha!.remarcada_de?.toISOString()).toBe(new Date('2026-10-20T09:00:00-03:00').toISOString());
    expect(linha!.agenda_pendente).toBe(true);
    expect(sincronizadas.length).toBe(antes + 1);
    // horário antigo liberado
    expect((await agendar(await novoPaciente(), '2026-10-20T09:00:00-03:00')).statusCode).toBe(201);
  });

  it('remarcar: mesmo horário (422), conflito (409 + alternativas), consulta de outro paciente (404)', async () => {
    const pac = await novoPaciente();
    const outro = await novoPaciente();
    const c = (await agendar(pac, '2026-10-22T09:00:00-03:00')).json().consulta;
    await agendar(outro, '2026-10-22T10:00:00-03:00');
    const igual = await post(`/internal/consultas/${c.id}/remarcar`, { clinicaId, pacienteId: pac, inicio: '2026-10-22T09:00:00-03:00' });
    expect(igual.json().erro).toBe('mesmo_horario');
    const conflito = await post(`/internal/consultas/${c.id}/remarcar`, { clinicaId, pacienteId: pac, inicio: '2026-10-22T10:00:00-03:00' });
    expect(conflito.statusCode).toBe(409);
    expect(conflito.json().alternativas.length).toBeGreaterThan(0);
    const alheia = await post(`/internal/consultas/${c.id}/remarcar`, { clinicaId, pacienteId: outro, inicio: '2026-10-23T09:00:00-03:00' });
    expect(alheia.statusCode).toBe(404);
    expect(alheia.json().erro).toBe('consulta_nao_encontrada');
    // pode remarcar para um horário que se sobrepõe ao próprio horário atual (não conflita consigo mesma)
    const deslocada = await post(`/internal/consultas/${c.id}/remarcar`, { clinicaId, pacienteId: pac, inicio: '2026-10-22T08:30:00-03:00' });
    expect(deslocada.statusCode).toBe(200);
  });

  it('cancelar guarda o motivo, libera o horário e bloqueia repetição e acesso de outro paciente', async () => {
    const pac = await novoPaciente();
    const outro = await novoPaciente();
    const c = (await agendar(pac, '2026-10-26T09:00:00-03:00')).json().consulta;
    const alheia = await post(`/internal/consultas/${c.id}/cancelar`, { clinicaId, pacienteId: outro, motivo: 'x' });
    expect(alheia.statusCode).toBe(404);

    const res = await post(`/internal/consultas/${c.id}/cancelar`, { clinicaId, pacienteId: pac, motivo: 'Imprevisto no trabalho' });
    expect(res.statusCode).toBe(200);
    expect(res.json().consulta.status).toBe('cancelada');
    const [linha] = await amb.db.select().from(consultas).where(eq(consultas.id, c.id));
    expect(linha).toMatchObject({ motivo_cancelamento: 'Imprevisto no trabalho', agenda_pendente: true });
    expect(linha!.cancelada_em).not.toBeNull();

    expect((await agendar(await novoPaciente(), '2026-10-26T09:00:00-03:00')).statusCode).toBe(201); // horário liberado
    const denovo = await post(`/internal/consultas/${c.id}/cancelar`, { clinicaId, pacienteId: pac, motivo: 'x' });
    expect(denovo.statusCode).toBe(409);
    expect(denovo.json().erro).toBe('consulta_cancelada');
    const remarcar = await post(`/internal/consultas/${c.id}/remarcar`, { clinicaId, pacienteId: pac, inicio: '2026-10-27T09:00:00-03:00' });
    expect(remarcar.json().erro).toBe('consulta_cancelada');
  });

  it('consulta passada não pode ser remarcada nem cancelada', async () => {
    const pac = await novoPaciente();
    const [passada] = await amb.db
      .insert(consultas)
      .values({
        clinica_id: clinicaId, paciente_id: pac, profissional_id: profAna, procedimento_id: procLimpeza,
        inicio: new Date('2026-09-30T10:00:00-03:00'), fim: new Date('2026-09-30T10:45:00-03:00'),
      })
      .returning();
    const r = await post(`/internal/consultas/${passada!.id}/remarcar`, { clinicaId, pacienteId: pac, inicio: '2026-10-27T09:00:00-03:00' });
    expect([r.statusCode, r.json().erro]).toEqual([409, 'consulta_passada']);
    const c = await post(`/internal/consultas/${passada!.id}/cancelar`, { clinicaId, pacienteId: pac, motivo: 'x' });
    expect([c.statusCode, c.json().erro]).toEqual([409, 'consulta_passada']);
  });
});

describe('sincronização com o calendário (provider falso)', () => {
  class AgendaFalsa implements AgendaProvider {
    readonly ativo = true;
    eventos = new Map<string, EventoAgenda>();
    falhar = false;
    private n = 0;
    async criarEvento(cal: string, e: EventoAgenda) {
      if (this.falhar) throw new Error('Google fora do ar');
      const id = `ev${++this.n}`;
      this.eventos.set(`${cal}/${id}`, e);
      return id;
    }
    async moverEvento(cal: string, id: string, e: EventoAgenda) {
      if (this.falhar) throw new Error('Google fora do ar');
      this.eventos.set(`${cal}/${id}`, e);
    }
    async removerEvento(cal: string, id: string) {
      if (this.falhar) throw new Error('Google fora do ar');
      this.eventos.delete(`${cal}/${id}`);
    }
  }

  it('cria, move e remove o evento; falha do Google não derruba o agendamento e mantém pendente', async () => {
    await amb.db.update(profissionais).set({ calendario_id: 'cal-teste' }).where(eq(profissionais.id, profAna));
    try {
      const pac = await novoPaciente('Maria Souza');
      const c = (await agendar(pac, '2026-11-03T09:00:00-03:00')).json().consulta; // agendamento ok mesmo sem Google
      const agenda = new AgendaFalsa();
      const dep = { db: amb.db, agenda };

      agenda.falhar = true;
      await expect(sincronizarConsulta(dep, c.id)).rejects.toThrow('Google fora do ar');
      let [linha] = await amb.db.select().from(consultas).where(eq(consultas.id, c.id));
      expect(linha).toMatchObject({ evento_externo_id: null, agenda_pendente: true, status: 'agendada' });

      agenda.falhar = false;
      expect(await sincronizarConsulta(dep, c.id)).toBe('criado');
      [linha] = await amb.db.select().from(consultas).where(eq(consultas.id, c.id));
      expect(linha).toMatchObject({ evento_externo_id: 'ev1', agenda_pendente: false });
      const evento = agenda.eventos.get('cal-teste/ev1')!;
      expect(evento.titulo).toContain('Limpeza teste');
      expect(evento.titulo).toContain('Maria Souza');
      expect(evento.descricao).toContain('Telefone:');
      expect(evento.fuso).toBe('America/Sao_Paulo');

      await post(`/internal/consultas/${c.id}/remarcar`, { clinicaId, pacienteId: pac, inicio: '2026-11-03T15:00:00-03:00' });
      expect(await sincronizarConsulta(dep, c.id)).toBe('movido');
      expect(agenda.eventos.get('cal-teste/ev1')!.inicio.toISOString()).toBe(new Date('2026-11-03T15:00:00-03:00').toISOString());

      await post(`/internal/consultas/${c.id}/cancelar`, { clinicaId, pacienteId: pac, motivo: 'teste' });
      expect(await sincronizarConsulta(dep, c.id)).toBe('removido');
      expect(agenda.eventos.size).toBe(0);
      [linha] = await amb.db.select().from(consultas).where(eq(consultas.id, c.id));
      expect(linha).toMatchObject({ evento_externo_id: null, agenda_pendente: false });
    } finally {
      await amb.db.update(profissionais).set({ calendario_id: null }).where(eq(profissionais.id, profAna));
    }
  });

  it('sem calendário ou sem provider: não espelha e não falha', async () => {
    const pac = await novoPaciente();
    const c = (await agendar(pac, '2026-11-04T09:00:00-03:00')).json().consulta;
    expect(await sincronizarConsulta({ db: amb.db, agenda: new AgendaFalsa() }, c.id)).toBe('sem_calendario');
    await amb.db.update(profissionais).set({ calendario_id: 'cal-x' }).where(eq(profissionais.id, profAna));
    try {
      await amb.db.update(consultas).set({ agenda_pendente: true }).where(eq(consultas.id, c.id));
      expect(await sincronizarConsulta({ db: amb.db, agenda: new AgendaNula() }, c.id)).toBe('sem_provider');
      const [linha] = await amb.db.select().from(consultas).where(eq(consultas.id, c.id));
      expect(linha!.agenda_pendente).toBe(true); // continua pendente até haver credenciais
    } finally {
      await amb.db.update(profissionais).set({ calendario_id: null }).where(eq(profissionais.id, profAna));
    }
  });
});

describe('OpenAPI', () => {
  it('expõe as rotas de agenda', async () => {
    const paths = (await amb.app.inject({ method: 'GET', url: '/docs/json' })).json().paths;
    for (const p of ['/internal/horarios/buscar', '/internal/consultas', '/internal/consultas/{id}/remarcar', '/internal/consultas/{id}/cancelar']) {
      expect(paths[p]).toBeDefined();
    }
  });
});

void agoraAtual;
