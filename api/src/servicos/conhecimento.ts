import { createHash } from 'node:crypto';
import { and, eq, isNotNull, like, notInArray, sql } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { clinicas, documentosConhecimento, procedimentos } from '../db/schema.js';
import type { Embedder } from '../embeddings/embedder.js';

export const PREFIXO_PROCEDIMENTO = 'Procedimento: ';

/** Vetor no formato literal do pgvector. */
const paraVetor = (v: number[]) => `[${v.join(',')}]`;

/** Texto indexado de um documento: título + conteúdo (o título carrega boa parte do sinal semântico). */
const textoIndexado = (d: { titulo: string; conteudo: string }) => `${d.titulo}\n${d.conteudo}`;

export const hashDe = (embedder: Embedder, d: { titulo: string; conteudo: string }) =>
  createHash('sha256').update(`${embedder.id}\n${textoIndexado(d)}`).digest('hex');

/**
 * `procedimentos` é a fonte de verdade de preço, duração e orientações. Gera/atualiza um documento
 * por procedimento (título "Procedimento: <nome>") e remove os de procedimentos que não existem mais.
 */
export async function sincronizarProcedimentos(db: Db, clinicaId: string): Promise<number> {
  const procs = await db.select().from(procedimentos).where(eq(procedimentos.clinica_id, clinicaId));
  const titulos: string[] = [];
  for (const p of procs) {
    const titulo = `${PREFIXO_PROCEDIMENTO}${p.nome}`;
    titulos.push(titulo);
    const partes = [
      `${p.nome}.`,
      p.preco_texto ? `Preço: ${p.preco_texto}.` : null,
      `Duração: ${p.duracao_min} minutos.`,
      p.orientacoes ? `Orientações: ${p.orientacoes}` : null,
    ].filter(Boolean);
    const conteudo = partes.join(' ');
    // Só atualiza quando o conteúdo muda (o hash de indexação detecta e reindexa)
    await db
      .insert(documentosConhecimento)
      .values({ clinica_id: clinicaId, titulo, conteudo })
      .onConflictDoUpdate({
        target: [documentosConhecimento.clinica_id, documentosConhecimento.titulo],
        set: { conteudo, atualizado_em: sql`now()` },
        setWhere: sql`${documentosConhecimento.conteudo} is distinct from ${conteudo}`,
      });
  }
  // Remove documentos de procedimentos que deixaram de existir
  await db
    .delete(documentosConhecimento)
    .where(
      and(
        eq(documentosConhecimento.clinica_id, clinicaId),
        like(documentosConhecimento.titulo, `${PREFIXO_PROCEDIMENTO}%`),
        titulos.length > 0 ? notInArray(documentosConhecimento.titulo, titulos) : sql`true`,
      ),
    );
  return procs.length;
}

export interface ResultadoIndexacao {
  documentos: number;
  indexados: number;
}

/** Gera embeddings dos documentos sem embedding ou desatualizados (conteúdo/modelo mudou). */
export async function indexarPendentes(
  db: Db,
  embedder: Embedder,
  opcoes: { clinicaId?: string } = {},
): Promise<ResultadoIndexacao> {
  const filtro = opcoes.clinicaId;
  const clinicasIds = await db
    .select({ id: clinicas.id })
    .from(clinicas)
    .where(filtro ? eq(clinicas.id, filtro) : undefined);
  for (const c of clinicasIds) await sincronizarProcedimentos(db, c.id);

  const docs = await db
    .select()
    .from(documentosConhecimento)
    .where(filtro ? eq(documentosConhecimento.clinica_id, filtro) : undefined);
  const pendentes = docs
    .map((d) => ({ d, hash: hashDe(embedder, d) }))
    .filter(({ d, hash }) => d.embedding === null || d.embedding_hash !== hash);

  if (pendentes.length > 0) {
    const vetores = await embedder.embedPassagens(pendentes.map(({ d }) => textoIndexado(d)));
    for (const [i, { d, hash }] of pendentes.entries()) {
      const vetor = vetores[i];
      if (!vetor) throw new Error(`Embedding ausente para "${d.titulo}"`);
      await db
        .update(documentosConhecimento)
        .set({ embedding: vetor, embedding_hash: hash })
        .where(eq(documentosConhecimento.id, d.id));
    }
  }
  return { documentos: docs.length, indexados: pendentes.length };
}

export interface ResultadoBusca {
  id: string;
  titulo: string;
  conteudo: string;
  similaridade: number;
}

/** Busca semântica por similaridade de cosseno (0..1) dentro da clínica. */
export async function buscarConhecimento(
  db: Db,
  embedder: Embedder,
  clinicaId: string,
  pergunta: string,
  limite: number,
): Promise<ResultadoBusca[]> {
  const vetor = paraVetor(await embedder.embedConsulta(pergunta));
  const distancia = sql<number>`${documentosConhecimento.embedding} <=> ${vetor}::vector`;
  const linhas = await db
    .select({
      id: documentosConhecimento.id,
      titulo: documentosConhecimento.titulo,
      conteudo: documentosConhecimento.conteudo,
      distancia,
    })
    .from(documentosConhecimento)
    .where(and(eq(documentosConhecimento.clinica_id, clinicaId), isNotNull(documentosConhecimento.embedding)))
    .orderBy(distancia)
    .limit(limite);

  return linhas.map(({ distancia: d, ...resto }) => ({
    ...resto,
    similaridade: Math.min(1, Math.max(0, 1 - Number(d))),
  }));
}
