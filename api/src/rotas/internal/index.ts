import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Env } from '../../config.js';
import { rotasInternasPacientes } from './pacientes.js';
import type { Contexto } from '../../servicos/contexto.js';
import { rotasInternasConversas } from './conversas.js';
import { rotasInternasAgenda } from './agenda.js';
import { rotasInternasConhecimento } from './conhecimento.js';
import { rotasInternasHandoff } from './handoff.js';
import { rotasInternasMensagens } from './mensagens.js';

export interface OpcoesInternas {
  env: Env;
  ctx: Contexto;
}

const hash = (v: string) => createHash('sha256').update(v).digest();

/** Todas as rotas /internal/* exigem `Authorization: Bearer ${INTERNAL_TOKEN}`. */
export async function rotasInternas(app: FastifyInstance, { env, ctx }: OpcoesInternas) {
  const opcoes: OpcoesInternas = { env, ctx }; // sem o `prefix` recebido, para não duplicá-lo nos filhos
  app.addHook('onRequest', async (req, reply) => {
    const cabecalho = req.headers.authorization ?? '';
    const token = cabecalho.startsWith('Bearer ') ? cabecalho.slice('Bearer '.length) : '';
    if (!token || !timingSafeEqual(hash(token), hash(opcoes.env.INTERNAL_TOKEN))) {
      return reply.code(401).send({ erro: 'Não autorizado' });
    }
  });

  await app.register(rotasInternasConversas, opcoes);
  await app.register(rotasInternasMensagens, opcoes);
  await app.register(rotasInternasPacientes, opcoes);
  await app.register(rotasInternasConhecimento, opcoes);
  await app.register(rotasInternasAgenda, opcoes);
  await app.register(rotasInternasHandoff, opcoes);
}
