import { and, asc, eq, sql } from 'drizzle-orm';
import type { Db } from '../db/conexao.js';
import { documentosConhecimento } from '../db/schema.js';
import type { Embedder } from '../embeddings/embedder.js';
import { hashDe, PREFIXO_PROCEDIMENTO } from './conhecimento.js';
import { ErroAgenda } from './erros.js';

export interface DocumentoDto {
  id: string;
  titulo: string;
  conteudo: string;
  origem: 'faq' | 'procedimento';
  /** Tem embedding atualizado (mesmo texto e mesmo modelo do embedder atual). */
  indexado: boolean;
  atualizadoEm: string;
}

const colunas = {
  id: documentosConhecimento.id,
  titulo: documentosConhecimento.titulo,
  conteudo: documentosConhecimento.conteudo,
  temEmbedding: sql<boolean>`${documentosConhecimento.embedding} is not null`,
  embeddingHash: documentosConhecimento.embedding_hash,
  atualizadoEm: documentosConhecimento.atualizado_em,
};

const ehGerado = (titulo: string) => titulo.startsWith(PREFIXO_PROCEDIMENTO);

function paraDto(embedder: Embedder, d: { id: string; titulo: string; conteudo: string; temEmbedding: boolean; embeddingHash: string | null; atualizadoEm: Date }): DocumentoDto {
  return {
    id: d.id,
    titulo: d.titulo,
    conteudo: d.conteudo,
    origem: ehGerado(d.titulo) ? 'procedimento' : 'faq',
    indexado: d.temEmbedding && d.embeddingHash === hashDe(embedder, d),
    atualizadoEm: d.atualizadoEm.toISOString(),
  };
}

export async function listarDocumentos(db: Db, embedder: Embedder, clinicaId: string): Promise<DocumentoDto[]> {
  const linhas = await db
    .select(colunas)
    .from(documentosConhecimento)
    .where(eq(documentosConhecimento.clinica_id, clinicaId))
    .orderBy(asc(documentosConhecimento.titulo));
  return linhas.map((l) => paraDto(embedder, l));
}

/** O prefixo "Procedimento:" é reservado aos documentos gerados a partir da tabela `procedimentos`. */
function validarTitulo(titulo: string) {
  if (/^\s*procedimento\s*:/i.test(titulo)) {
    throw new ErroAgenda(
      422,
      'titulo_reservado',
      'Títulos que começam com "Procedimento:" são reservados aos documentos gerados dos procedimentos.',
    );
  }
}

const tituloDuplicado = () => new ErroAgenda(409, 'titulo_duplicado', 'Já existe um documento com este título.');
const naoEncontrado = () => new ErroAgenda(404, 'documento_nao_encontrado', 'Documento não encontrado.');
const somenteLeitura = () =>
  new ErroAgenda(
    409,
    'documento_gerado',
    'Este documento é gerado automaticamente a partir dos procedimentos e não pode ser alterado aqui. Edite o procedimento.',
  );

const violacaoUnica = (erro: unknown) => (erro as { code?: string; cause?: { code?: string } })?.code === '23505' || (erro as { cause?: { code?: string } })?.cause?.code === '23505';

/**
 * O embedding é gerado ANTES de gravar (mesma regra de texto e hash da indexação em lote): se o embedder
 * falhar nada é salvo, e a resposta já traz o documento indexado.
 */
async function embeddingDe(embedder: Embedder, titulo: string, conteudo: string) {
  const [vetor] = await embedder.embedPassagens([`${titulo}\n${conteudo}`]);
  if (!vetor) throw new Error('Embedding ausente');
  return { embedding: vetor, embedding_hash: hashDe(embedder, { titulo, conteudo }) };
}

export async function criarDocumento(
  db: Db,
  embedder: Embedder,
  clinicaId: string,
  entrada: { titulo: string; conteudo: string },
): Promise<DocumentoDto> {
  validarTitulo(entrada.titulo);
  const indice = await embeddingDe(embedder, entrada.titulo, entrada.conteudo);
  try {
    const [novo] = await db
      .insert(documentosConhecimento)
      .values({ clinica_id: clinicaId, ...entrada, ...indice })
      .returning({ id: documentosConhecimento.id });
    const [linha] = await db.select(colunas).from(documentosConhecimento).where(eq(documentosConhecimento.id, novo!.id));
    return paraDto(embedder, linha!);
  } catch (erro) {
    if (violacaoUnica(erro)) throw tituloDuplicado();
    throw erro;
  }
}

async function carregar(db: Db, clinicaId: string, id: string) {
  const [d] = await db
    .select(colunas)
    .from(documentosConhecimento)
    .where(and(eq(documentosConhecimento.id, id), eq(documentosConhecimento.clinica_id, clinicaId)));
  if (!d) throw naoEncontrado();
  if (ehGerado(d.titulo)) throw somenteLeitura();
  return d;
}

export async function atualizarDocumento(
  db: Db,
  embedder: Embedder,
  clinicaId: string,
  id: string,
  entrada: { titulo: string; conteudo: string },
): Promise<DocumentoDto> {
  await carregar(db, clinicaId, id);
  validarTitulo(entrada.titulo);
  const indice = await embeddingDe(embedder, entrada.titulo, entrada.conteudo);
  try {
    await db
      .update(documentosConhecimento)
      .set({ ...entrada, ...indice, atualizado_em: sql`now()` })
      .where(and(eq(documentosConhecimento.id, id), eq(documentosConhecimento.clinica_id, clinicaId)));
  } catch (erro) {
    if (violacaoUnica(erro)) throw tituloDuplicado();
    throw erro;
  }
  const [linha] = await db.select(colunas).from(documentosConhecimento).where(eq(documentosConhecimento.id, id));
  return paraDto(embedder, linha!);
}

export async function excluirDocumento(db: Db, clinicaId: string, id: string): Promise<void> {
  await carregar(db, clinicaId, id);
  await db.delete(documentosConhecimento).where(and(eq(documentosConhecimento.id, id), eq(documentosConhecimento.clinica_id, clinicaId)));
}
