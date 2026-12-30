import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { agendarConsulta, cancelarConsulta, confirmarConsulta, listarConsultas, remarcarConsulta } from '../../servicos/consultas.js';
import { buscarHorarios } from '../../servicos/horarios.js';
import type { OpcoesInternas } from './index.js';

// Erros de regra de negócio: { erro: <codigo>, mensagem, ...extras }
const esquemaErro = z.looseObject({ erro: z.string(), mensagem: z.string().optional() });

const dataHora = z.string().min(10).describe('ISO 8601 com offset do fuso da clínica, ex.: 2026-10-13T09:00:00-03:00');

const horario = z.object({
  inicio: z.string(),
  fim: z.string(),
  profissional: z.object({ id: z.string(), nome: z.string() }),
});

const consulta = z.object({
  id: z.string(),
  status: z.enum(['agendada', 'confirmada', 'cancelada', 'faltou']),
  inicio: z.string(),
  fim: z.string(),
  procedimento: z.object({ id: z.string(), nome: z.string(), orientacoes: z.string().nullable() }),
  profissional: z.object({ id: z.string(), nome: z.string() }),
  remarcacoes: z.number().int(),
});

const comum = { tags: ['internal'], security: [{ internalToken: [] }] };

export async function rotasInternasAgenda(app: FastifyInstance, { ctx }: OpcoesInternas) {
  const rota = app.withTypeProvider<ZodTypeProvider>();

  rota.post(
    '/horarios/buscar',
    {
      schema: {
        ...comum,
        summary: 'Horários livres para um procedimento (tool listar_horarios)',
        description:
          'Sem `horaPreferida`: devolve até 3 opções a partir de `dataPreferida`, ESPAÇADAS de propósito (variando horário e profissional; ' +
          'ex.: 08:00, 09:30, 11:00) — existem outros horários livres além dos listados. Para um horário específico do paciente ' +
          '(ex.: "terça às 9h") envie `horaPreferida` (HH:MM) junto com `dataPreferida`: se o horário estiver livre e válido ele vem em ' +
          'PRIMEIRO (`horaPreferidaDisponivel: true`) com até 2 opções próximas; senão `horarios` traz as 3 opções mais próximas e ' +
          '`observacao` explica o motivo real (ocupado, fora do expediente/horário da clínica, fora da grade, antecedência, feriado...). ' +
          '`periodo` é ignorado quando `horaPreferida` vem.',
        body: z.object({
          clinicaId: z.uuid(),
          procedimento: z.string().trim().min(1).describe('Nome aproximado ou id do procedimento'),
          dataPreferida: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().describe('YYYY-MM-DD; padrão: hoje'),
          periodo: z.enum(['manha', 'tarde', 'qualquer']).optional(),
          profissional: z.string().trim().min(1).optional().describe('Nome aproximado ou id'),
          horaPreferida: z
            .string()
            .regex(/^([01][0-9]|2[0-3]):[0-5][0-9]$/, 'use HH:MM')
            .optional()
            .describe('HH:MM (hora local da clínica), usada com dataPreferida; o horário exato vem primeiro se estiver livre'),
        }),
        response: {
          200: z.object({
            procedimento: z.object({ id: z.string(), nome: z.string(), duracao_min: z.number().int() }),
            horarios: z.array(horario),
            observacao: z.string().optional(),
            horaPreferidaDisponivel: z.boolean().optional(),
          }),
          401: esquemaErro,
          404: esquemaErro,
          422: esquemaErro,
        },
      },
    },
    async (req) => buscarHorarios(ctx, req.body),
  );

  rota.post(
    '/consultas',
    {
      schema: {
        ...comum,
        summary: 'Agenda uma consulta (tool agendar)',
        body: z.object({
          clinicaId: z.uuid(),
          pacienteId: z.uuid(),
          procedimentoId: z.uuid(),
          profissionalId: z.uuid(),
          inicio: dataHora,
        }),
        response: { 201: z.object({ consulta }), 401: esquemaErro, 404: esquemaErro, 409: esquemaErro, 422: esquemaErro },
      },
    },
    async (req, reply) => reply.code(201).send({ consulta: await agendarConsulta(ctx, req.body) }),
  );

  rota.get(
    '/consultas',
    {
      schema: {
        ...comum,
        summary: 'Consultas futuras não canceladas do paciente (tool listar_consultas_paciente)',
        querystring: z.object({ clinicaId: z.uuid(), pacienteId: z.uuid() }),
        response: { 200: z.object({ consultas: z.array(consulta) }), 401: esquemaErro, 404: esquemaErro },
      },
    },
    async (req) => ({ consultas: await listarConsultas(ctx, req.query.clinicaId, req.query.pacienteId) }),
  );

  rota.post(
    '/consultas/:id/remarcar',
    {
      schema: {
        ...comum,
        summary: 'Remarca a consulta (mesma linha, mesmo evento) (tool remarcar)',
        params: z.object({ id: z.uuid() }),
        body: z.object({
          clinicaId: z.uuid(),
          pacienteId: z.uuid(),
          inicio: dataHora,
          profissionalId: z.uuid().optional(),
        }),
        response: { 200: z.object({ consulta }), 401: esquemaErro, 404: esquemaErro, 409: esquemaErro, 422: esquemaErro },
      },
    },
    async (req) => ({ consulta: await remarcarConsulta(ctx, req.params.id, req.body) }),
  );

  rota.post(
    '/consultas/:id/confirmar',
    {
      schema: {
        ...comum,
        summary: 'Confirma a presença na consulta (tool confirmar_consulta); idempotente',
        params: z.object({ id: z.uuid() }),
        body: z.object({ clinicaId: z.uuid(), pacienteId: z.uuid() }),
        response: { 200: z.object({ consulta }), 401: esquemaErro, 404: esquemaErro, 409: esquemaErro },
      },
    },
    async (req) => ({ consulta: await confirmarConsulta(ctx, req.params.id, req.body) }),
  );

  rota.post(
    '/consultas/:id/cancelar',
    {
      schema: {
        ...comum,
        summary: 'Cancela a consulta e libera o horário (tool cancelar)',
        params: z.object({ id: z.uuid() }),
        body: z.object({
          clinicaId: z.uuid(),
          pacienteId: z.uuid(),
          motivo: z.string().trim().min(1).max(500),
        }),
        response: { 200: z.object({ consulta }), 401: esquemaErro, 404: esquemaErro, 409: esquemaErro },
      },
    },
    async (req) => ({ consulta: await cancelarConsulta(ctx, req.params.id, req.body) }),
  );
}
