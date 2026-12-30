import { asc } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { clinicas } from '../db/schema.js';
import { ErroNegocio } from './erros.js';

export interface IdentificacaoNumero {
  phoneNumberId?: string;
  telefoneExibicao?: string;
}

const soDigitos = (v: string) => v.replace(/\D/g, '');

/**
 * PONTO DE RESOLUÇÃO DA CLÍNICA.
 *
 * Casa o número que recebeu a mensagem (display_phone_number do payload) com
 * `clinicas.telefone_whatsapp`. O case tem uma clínica só e o número de teste da Meta não é o
 * telefone cadastrado, então, quando não casa, cai na clínica padrão (a primeira, a do seed).
 * Para multi-clínica real, troque o fallback por um mapeamento phone_number_id -> clinica_id
 * (ex.: coluna nova em `clinicas`) e rejeite números desconhecidos.
 */
export async function resolverClinica(db: Db, numero: IdentificacaoNumero = {}): Promise<{ id: string; nome: string }> {
  const todas = await db.select({ id: clinicas.id, nome: clinicas.nome, telefone: clinicas.telefone_whatsapp })
    .from(clinicas)
    .orderBy(asc(clinicas.criado_em));

  if (numero.telefoneExibicao) {
    const alvo = soDigitos(numero.telefoneExibicao);
    const achada = todas.find((c) => soDigitos(c.telefone) === alvo);
    if (achada) return { id: achada.id, nome: achada.nome };
  }

  // Fallback explícito: clínica padrão.
  const padrao = todas[0];
  if (!padrao) throw new ErroNegocio(500, 'Nenhuma clínica cadastrada (rode pnpm --filter api db:seed)');
  return { id: padrao.id, nome: padrao.nome };
}
