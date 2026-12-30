import { and, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { documentosConhecimento, procedimentos } from '../src/db/schema.js';
import { executarSeed } from '../src/db/seed.js';
import type { Embedder } from '../src/embeddings/embedder.js';
import { indexarPendentes } from '../src/servicos/conhecimento.js';
import { AUTH, criarAmbiente, criarEmbedderFalso, criarFilaFalsa } from './ajuda.js';
import { ADMIN_EMAIL, ADMIN_SENHA_DEV, criarClinicaTeste, entrar } from './painel-ajuda.js';

const { fila } = criarFilaFalsa();
const base = criarEmbedderFalso();
let passagens: string[][] = [];
// Embedder falso que registra o que foi indexado (prova que salvar reindexa na hora)
const embedder: Embedder = {
  id: base.id,
  embedPassagens: async (t) => {
    passagens.push(t);
    return base.embedPassagens(t);
  },
  embedConsulta: base.embedConsulta,
};
let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let clinicaB: Awaited<ReturnType<typeof criarClinicaTeste>>;
let a: { headers: { cookie: string } };
let b: { headers: { cookie: string } };

beforeAll(async () => {
  amb = await criarAmbiente({ fila, embedder });
  clinicaB = await criarClinicaTeste(amb.db);
  a = await entrar(amb.app, ADMIN_EMAIL, ADMIN_SENHA_DEV, '10.5.0.1');
  b = await entrar(amb.app, clinicaB.email, clinicaB.senha, '10.5.0.2');
  await amb.db.insert(procedimentos).values({ clinica_id: clinicaB.clinicaId, nome: 'Canal de teste', duracao_min: 90, preco_texto: 'R$ 650,00' });
  await indexarPendentes(amb.db, embedder, { clinicaId: clinicaB.clinicaId });
});
afterAll(async () => {
  await amb.limpar();
  await clinicaB.apagar();
  await amb.encerrar();
});

const req = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, h = b.headers, payload?: object) =>
  amb.app.inject({ method, url: `/painel/conhecimento${url}`, headers: h, payload });
const doBanco = async (id: string) => (await amb.db.select().from(documentosConhecimento).where(eq(documentosConhecimento.id, id)))[0];

describe('CRUD de /painel/conhecimento', () => {
  let id = '';

  it('lista os documentos da clínica, com origem e indexado', async () => {
    const res = await req('GET', '');
    expect(res.statusCode).toBe(200);
    const docs = res.json().documentos as { titulo: string; origem: string; indexado: boolean }[];
    expect(docs).toEqual([
      expect.objectContaining({ titulo: 'Procedimento: Canal de teste', origem: 'procedimento', indexado: true }),
    ]);
    expect(Object.keys(docs[0]!).sort()).toEqual(['atualizadoEm', 'conteudo', 'id', 'indexado', 'origem', 'titulo']);
  });

  it('POST cria e indexa na hora (201)', async () => {
    passagens = [];
    const res = await req('POST', '', b.headers, { titulo: 'Estacionamento', conteudo: 'Temos estacionamento conveniado ao lado da clínica.' });
    expect(res.statusCode).toBe(201);
    const { documento } = res.json();
    id = documento.id;
    expect(documento).toMatchObject({ titulo: 'Estacionamento', origem: 'faq', indexado: true });
    expect(passagens).toEqual([['Estacionamento\nTemos estacionamento conveniado ao lado da clínica.']]);
    const linha = await doBanco(id);
    expect(linha?.embedding).not.toBeNull();
    expect(linha?.clinica_id).toBe(clinicaB.clinicaId);

    // o agente já encontra o documento novo
    const busca = await amb.app.inject({
      method: 'POST',
      url: '/internal/conhecimento/buscar',
      headers: AUTH,
      payload: { clinicaId: clinicaB.clinicaId, pergunta: 'estacionamento conveniado' },
    });
    expect(busca.json().resultados[0].titulo).toBe('Estacionamento');
  });

  it('PUT edita e reindexa na hora (hash e embedding mudam)', async () => {
    const antes = await doBanco(id);
    passagens = [];
    const res = await req('PUT', `/${id}`, b.headers, { titulo: 'Estacionamento', conteudo: 'Agora o estacionamento é gratuito para pacientes.' });
    expect(res.statusCode).toBe(200);
    expect(res.json().documento).toMatchObject({ id, conteudo: 'Agora o estacionamento é gratuito para pacientes.', indexado: true });
    expect(passagens).toHaveLength(1);
    const depois = await doBanco(id);
    expect(depois?.embedding_hash).not.toBe(antes?.embedding_hash);
    expect(depois?.embedding).not.toEqual(antes?.embedding);
    expect(depois!.atualizado_em.getTime()).toBeGreaterThanOrEqual(antes!.atualizado_em.getTime());
    // db:indexar não encontra nada pendente: o hash é o mesmo da indexação em lote
    expect((await indexarPendentes(amb.db, embedder, { clinicaId: clinicaB.clinicaId })).indexados).toBe(0);
  });

  it('título duplicado: 409 titulo_duplicado (criar e renomear); sem reindexar', async () => {
    const dup = await req('POST', '', b.headers, { titulo: 'Estacionamento', conteudo: 'outro' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ erro: 'titulo_duplicado' });
    expect(typeof dup.json().mensagem).toBe('string');

    const outro = (await req('POST', '', b.headers, { titulo: 'Segundo documento', conteudo: 'texto' })).json().documento;
    const renomear = await req('PUT', `/${outro.id}`, b.headers, { titulo: 'Estacionamento', conteudo: 'texto' });
    expect(renomear.statusCode).toBe(409);
    expect(renomear.json().erro).toBe('titulo_duplicado');
    expect((await doBanco(outro.id))?.titulo).toBe('Segundo documento');
  });

  it('título "Procedimento: ..." não pode ser criado nem usado ao editar (422)', async () => {
    for (const titulo of ['Procedimento: Falso', 'procedimento:sem espaço', '  Procedimento : x']) {
      const res = await req('POST', '', b.headers, { titulo, conteudo: 'x' });
      expect(res.statusCode, titulo).toBe(422);
      expect(res.json().erro).toBe('titulo_reservado');
    }
    const res = await req('PUT', `/${id}`, b.headers, { titulo: 'Procedimento: Qualquer', conteudo: 'x' });
    expect(res.statusCode).toBe(422);
  });

  it('documento gerado de procedimento é somente leitura (409 documento_gerado)', async () => {
    const gerado = (await req('GET', '')).json().documentos.find((d: { origem: string }) => d.origem === 'procedimento');
    const antes = await doBanco(gerado.id);
    const put = await req('PUT', `/${gerado.id}`, b.headers, { titulo: 'Canal', conteudo: 'novo' });
    expect(put.statusCode).toBe(409);
    expect(put.json().erro).toBe('documento_gerado');
    const del = await req('DELETE', `/${gerado.id}`);
    expect(del.statusCode).toBe(409);
    expect(del.json().erro).toBe('documento_gerado');
    expect(await doBanco(gerado.id)).toEqual(antes);
  });

  it('valida o corpo (400) e o id (400)', async () => {
    expect((await req('POST', '', b.headers, { titulo: '', conteudo: 'x' })).statusCode).toBe(400);
    expect((await req('POST', '', b.headers, { titulo: 'x', conteudo: '   ' })).statusCode).toBe(400);
    expect((await req('PUT', '/nao-e-uuid', b.headers, { titulo: 'x', conteudo: 'y' })).statusCode).toBe(400);
  });

  it('DELETE exclui (204) e depois é 404', async () => {
    expect((await req('DELETE', `/${id}`)).statusCode).toBe(204);
    expect(await doBanco(id)).toBeUndefined();
    const de = await req('DELETE', `/${id}`);
    expect(de.statusCode).toBe(404);
    expect(de.json().erro).toBe('documento_nao_encontrado');
    expect((await req('PUT', `/${id}`, b.headers, { titulo: 'x', conteudo: 'y' })).statusCode).toBe(404);
  });
});

describe('isolamento entre clínicas', () => {
  it('uma clínica não lista, edita nem exclui documentos da outra', async () => {
    const deA = (await amb.db.select().from(documentosConhecimento).where(eq(documentosConhecimento.clinica_id, (await clinicaDeA())))).find(
      (d) => d.titulo === 'Endereço e como chegar',
    )!;
    expect(deA).toBeDefined();
    const antes = { ...deA };

    expect((await req('GET', '')).json().documentos.some((d: { id: string }) => d.id === deA.id)).toBe(false);
    expect((await req('PUT', `/${deA.id}`, b.headers, { titulo: 'Invadido', conteudo: 'x' })).statusCode).toBe(404);
    expect((await req('DELETE', `/${deA.id}`)).statusCode).toBe(404);
    expect(await doBanco(deA.id)).toEqual(antes);

    // e o contrário: A não vê os de B
    const criado = (await req('POST', '', b.headers, { titulo: 'Só da B', conteudo: 'conteúdo da clínica B' })).json().documento;
    expect((await req('GET', '', a.headers)).json().documentos.some((d: { id: string }) => d.id === criado.id)).toBe(false);
    expect((await req('DELETE', `/${criado.id}`, a.headers)).statusCode).toBe(404);
    expect(await doBanco(criado.id)).toBeDefined();
    // títulos iguais em clínicas diferentes não colidem
    expect((await req('POST', '', a.headers, { titulo: 'Só da B', conteudo: 'na A pode' })).statusCode).toBe(201);
    await amb.db.delete(documentosConhecimento).where(and(eq(documentosConhecimento.clinica_id, deA.clinica_id), eq(documentosConhecimento.titulo, 'Só da B')));
  });
});

async function clinicaDeA() {
  return (await amb.app.inject({ method: 'GET', url: '/painel/eu', headers: a.headers })).json().clinica.id as string;
}

describe('seed e edições do painel', () => {
  it('o seed só insere: não sobrescreve documento editado e é idempotente', async () => {
    const clinicaId = await clinicaDeA();
    const [doc] = await amb.db
      .select()
      .from(documentosConhecimento)
      .where(and(eq(documentosConhecimento.clinica_id, clinicaId), eq(documentosConhecimento.titulo, 'Formas de pagamento')));
    expect(doc).toBeDefined();
    try {
      await amb.db
        .update(documentosConhecimento)
        .set({ conteudo: 'CONTEÚDO EDITADO PELO PAINEL' })
        .where(eq(documentosConhecimento.id, doc!.id));
      await executarSeed(amb.db);
      await executarSeed(amb.db);
      const [depois] = await amb.db.select().from(documentosConhecimento).where(eq(documentosConhecimento.id, doc!.id));
      expect(depois?.conteudo).toBe('CONTEÚDO EDITADO PELO PAINEL');
      // continua um único documento por título
      const todos = await amb.db.select().from(documentosConhecimento).where(eq(documentosConhecimento.clinica_id, clinicaId));
      expect(todos.filter((d) => d.titulo === 'Formas de pagamento')).toHaveLength(1);
    } finally {
      await amb.db
        .update(documentosConhecimento)
        .set({ conteudo: doc!.conteudo, atualizado_em: doc!.atualizado_em })
        .where(eq(documentosConhecimento.id, doc!.id));
    }
  });

  it('o seed insere o documento do FAQ que não existe (e restaura o embedding do original)', async () => {
    const clinicaId = await clinicaDeA();
    const filtro = and(eq(documentosConhecimento.clinica_id, clinicaId), eq(documentosConhecimento.titulo, 'Atendimento infantil'));
    const [original] = await amb.db.select().from(documentosConhecimento).where(filtro);
    expect(original).toBeDefined();
    try {
      await amb.db.delete(documentosConhecimento).where(filtro);
      await executarSeed(amb.db);
      const rows = await amb.db.select().from(documentosConhecimento).where(filtro);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.conteudo).toBe(original!.conteudo);
    } finally {
      // devolve o embedding ao documento recriado, para não deixar o RAG de desenvolvimento sem ele
      await amb.db
        .update(documentosConhecimento)
        .set({ embedding: original!.embedding, embedding_hash: original!.embedding_hash, atualizado_em: original!.atualizado_em })
        .where(filtro);
    }
  });
});
