import { randomInt } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { eq } from 'drizzle-orm';
import type { Db } from '../src/db/conexao.js';
import {
  buscasConhecimento,
  clinicas,
  confirmacoesEnviadas,
  consultas,
  conversas,
  documentosConhecimento,
  feriados,
  handoffs,
  mensagens,
  pacientes,
  procedimentos,
  profissionais,
  usuarios,
} from '../src/db/schema.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV } from '../src/db/seed.js';
import type { criarAmbiente } from './ajuda.js';

export { ADMIN_EMAIL, ADMIN_SENHA_DEV };
export const SENHA_TESTE = 'senha-de-teste-123';

/** Clínica extra (com um usuário) para testar o isolamento entre clínicas; `apagar` remove tudo que pertence a ela. */
export async function criarClinicaTeste(db: Db, nome = 'Clínica de Teste Painel', papel: 'admin' | 'recepcao' = 'recepcao') {
  const [c] = await db
    .insert(clinicas)
    .values({ nome, telefone_whatsapp: '5500000000001', horario_funcionamento: {} })
    .returning();
  const email = `painel-${randomInt(1_000_000_000)}@teste.local`;
  const [u] = await db
    .insert(usuarios)
    .values({ clinica_id: c!.id, email, senha_hash: await bcrypt.hash(SENHA_TESTE, 4), nome: 'Usuária de Teste', papel })
    .returning();
  const apagar = async () => {
    const id = c!.id;
    await db.delete(handoffs).where(eq(handoffs.clinica_id, id));
    await db.delete(buscasConhecimento).where(eq(buscasConhecimento.clinica_id, id));
    await db.delete(mensagens).where(eq(mensagens.clinica_id, id));
    await db.delete(conversas).where(eq(conversas.clinica_id, id));
    await db.delete(confirmacoesEnviadas).where(eq(confirmacoesEnviadas.clinica_id, id));
    await db.delete(consultas).where(eq(consultas.clinica_id, id));
    await db.delete(pacientes).where(eq(pacientes.clinica_id, id));
    await db.delete(feriados).where(eq(feriados.clinica_id, id));
    await db.delete(profissionais).where(eq(profissionais.clinica_id, id));
    await db.delete(procedimentos).where(eq(procedimentos.clinica_id, id));
    await db.delete(documentosConhecimento).where(eq(documentosConhecimento.clinica_id, id));
    await db.delete(usuarios).where(eq(usuarios.clinica_id, id));
    await db.delete(clinicas).where(eq(clinicas.id, id));
  };
  return { clinicaId: c!.id, usuarioId: u!.id, email, senha: SENHA_TESTE, apagar };
}

type App = Awaited<ReturnType<typeof criarAmbiente>>['app'];

/** Valor do cabeçalho `Cookie` extraído do Set-Cookie de uma resposta de login. */
export function cookieDe(res: { headers: Record<string, unknown> }): string {
  const bruto = res.headers['set-cookie'];
  const valor = Array.isArray(bruto) ? bruto[0] : bruto;
  return String(valor).split(';')[0]!;
}

/** Faz login no painel e devolve os cabeçalhos com o cookie da sessão. */
export async function entrar(app: App, email: string, senha: string, ip = '127.0.0.1') {
  const res = await app.inject({ method: 'POST', url: '/painel/login', payload: { email, senha }, remoteAddress: ip });
  if (res.statusCode !== 200) throw new Error(`Login falhou nos testes: ${res.statusCode} ${res.body}`);
  const cookie = cookieDe(res);
  return { cookie, headers: { cookie } };
}

/** Cria paciente + conversa (e mensagens do paciente) direto no banco. */
export async function criarConversaDireta(
  db: Db,
  clinicaId: string,
  telefone: string,
  opcoes: { provider?: 'cloud' | 'simulador'; modo?: 'bot' | 'humano'; janelaExpiraEm?: Date | null; textos?: string[] } = {},
) {
  const [p] = await db.insert(pacientes).values({ clinica_id: clinicaId, telefone, nome: 'Paciente Direto' }).returning();
  const [c] = await db
    .insert(conversas)
    .values({
      clinica_id: clinicaId,
      paciente_id: p!.id,
      provider: opcoes.provider ?? 'simulador',
      modo: opcoes.modo ?? 'bot',
      janela_expira_em: opcoes.janelaExpiraEm ?? null,
    })
    .returning();
  const ids: string[] = [];
  for (const texto of opcoes.textos ?? []) {
    const [m] = await db
      .insert(mensagens)
      .values({ clinica_id: clinicaId, conversa_id: c!.id, autor: 'paciente', conteudo: texto })
      .returning({ id: mensagens.id });
    ids.push(m!.id);
  }
  return { pacienteId: p!.id, conversaId: c!.id, mensagemIds: ids };
}
