import { and, eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buscasConhecimento, clinicas, conversas, documentosConhecimento, mensagens, pacientes, procedimentos } from '../src/db/schema.js';
import { indexarPendentes } from '../src/servicos/conhecimento.js';
import { resolverClinica } from '../src/servicos/clinicas.js';
import { AUTH, criarAmbiente, criarEmbedderFalso, criarFilaFalsa } from './ajuda.js';

const { fila } = criarFilaFalsa();
const embedder = criarEmbedderFalso();
let amb: Awaited<ReturnType<typeof criarAmbiente>>;
let clinicaTesteId: string;
let clinicaSeedId: string;

beforeAll(async () => {
  amb = await criarAmbiente({ fila, embedder });
  clinicaSeedId = (await resolverClinica(amb.db)).id;
  // Clínica própria para o conhecimento: não mexe nos documentos reais do seed
  const [c] = await amb.db
    .insert(clinicas)
    .values({ nome: 'Clínica de Teste RAG', telefone_whatsapp: '5500000000000', horario_funcionamento: {} })
    .returning();
  clinicaTesteId = c!.id;
  await amb.db.insert(procedimentos).values([
    { clinica_id: clinicaTesteId, nome: 'Limpeza teste', duracao_min: 45, preco_texto: 'R$ 180,00', orientacoes: 'Escove os dentes' },
    { clinica_id: clinicaTesteId, nome: 'Canal teste', duracao_min: 90, preco_texto: 'A partir de R$ 650,00', orientacoes: null },
  ]);
  await amb.db.insert(documentosConhecimento).values([
    { clinica_id: clinicaTesteId, titulo: 'Endereço', conteudo: 'Fica na Rua das Acácias, número 450, centro' },
    { clinica_id: clinicaTesteId, titulo: 'Convênios', conteudo: 'Aceitamos convênios Odonto Vida e DentalPlus' },
  ]);
});
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 200)); // o registro da busca (indicadores) é assíncrono
  await amb.db.delete(buscasConhecimento).where(eq(buscasConhecimento.clinica_id, clinicaTesteId));
  await amb.db
    .delete(buscasConhecimento)
    .where(and(eq(buscasConhecimento.clinica_id, clinicaSeedId), eq(buscasConhecimento.pergunta, 'Rua das Acácias Odonto Vida')));
  await amb.db.delete(documentosConhecimento).where(eq(documentosConhecimento.clinica_id, clinicaTesteId));
  await amb.db.delete(procedimentos).where(eq(procedimentos.clinica_id, clinicaTesteId));
  await amb.db.delete(clinicas).where(eq(clinicas.id, clinicaTesteId));
  await amb.encerrar();
});

const post = (url: string, payload: unknown, headers: Record<string, string> = AUTH) =>
  amb.app.inject({ method: 'POST', url, headers, payload: payload as object });

describe('POST /internal/pacientes', () => {
  it('exige token', async () => {
    const res = await post('/internal/pacientes', { clinicaId: clinicaSeedId, telefone: '5598111111111' }, {});
    expect(res.statusCode).toBe(401);
  });

  it('cria, busca e atualiza o nome', async () => {
    const tel = amb.novoTelefone();
    const criado = await post('/internal/pacientes', { clinicaId: clinicaSeedId, telefone: `+${tel}` });
    expect(criado.statusCode).toBe(200);
    expect(criado.json()).toMatchObject({ nome: null, telefone: tel, criado: true });

    const busca = await post('/internal/pacientes', { clinicaId: clinicaSeedId, telefone: tel });
    expect(busca.json()).toMatchObject({ id: criado.json().id, nome: null, criado: false });

    const comNome = await post('/internal/pacientes', { clinicaId: clinicaSeedId, telefone: tel, nome: 'Joana Silva' });
    expect(comNome.json()).toMatchObject({ id: criado.json().id, nome: 'Joana Silva', criado: false });

    // sem nome não apaga o existente; com outro nome atualiza
    expect((await post('/internal/pacientes', { clinicaId: clinicaSeedId, telefone: tel })).json().nome).toBe('Joana Silva');
    expect((await post('/internal/pacientes', { clinicaId: clinicaSeedId, telefone: tel, nome: 'Joana S. Lima' })).json().nome).toBe(
      'Joana S. Lima',
    );
  });

  it('valida clínica inexistente (404) e telefone inválido (422/400)', async () => {
    expect((await post('/internal/pacientes', { clinicaId: '33333333-3333-4333-8333-333333333333', telefone: '5598111111111' })).statusCode).toBe(404);
    expect((await post('/internal/pacientes', { clinicaId: clinicaSeedId, telefone: 'abcdefgh' })).statusCode).toBe(422);
    expect((await post('/internal/pacientes', { clinicaId: 'x', telefone: '5598111111111' })).statusCode).toBe(400);
  });
});

describe('indexação e POST /internal/conhecimento/buscar', () => {
  it('gera um documento por procedimento, indexa e não duplica ao reindexar', async () => {
    const r1 = await indexarPendentes(amb.db, embedder, { clinicaId: clinicaTesteId });
    expect(r1.indexados).toBe(4);
    const docs = async () =>
      amb.db
        .select()
        .from(documentosConhecimento)
        .where(and(eq(documentosConhecimento.clinica_id, clinicaTesteId), like(documentosConhecimento.titulo, 'Procedimento: %')));
    const antes = await docs();
    expect(antes.map((d) => d.titulo).sort()).toEqual(['Procedimento: Canal teste', 'Procedimento: Limpeza teste']);
    expect(antes.find((d) => d.titulo === 'Procedimento: Limpeza teste')!.conteudo).toContain('R$ 180,00');
    expect(antes.every((d) => d.embedding !== null)).toBe(true);

    // segunda execução: nada para indexar nos documentos de teste e sem duplicatas
    await indexarPendentes(amb.db, embedder, { clinicaId: clinicaTesteId });
    expect(await docs()).toHaveLength(2);

    // alterar a fonte de verdade reindexa só o que mudou
    await amb.db.update(procedimentos).set({ preco_texto: 'R$ 200,00' }).where(and(eq(procedimentos.clinica_id, clinicaTesteId), eq(procedimentos.nome, 'Limpeza teste')));
    await indexarPendentes(amb.db, embedder, { clinicaId: clinicaTesteId });
    const depois = await docs();
    expect(depois.find((d) => d.titulo === 'Procedimento: Limpeza teste')!.conteudo).toContain('R$ 200,00');
    expect(depois.find((d) => d.titulo === 'Procedimento: Limpeza teste')!.embedding_hash).not.toBe(
      antes.find((d) => d.titulo === 'Procedimento: Limpeza teste')!.embedding_hash,
    );
    expect(depois.find((d) => d.titulo === 'Procedimento: Canal teste')!.embedding_hash).toBe(
      antes.find((d) => d.titulo === 'Procedimento: Canal teste')!.embedding_hash,
    );
  });

  it('busca ordenada por similaridade decrescente (0..1), respeita limite e a clínica', async () => {
    await indexarPendentes(amb.db, embedder, { clinicaId: clinicaTesteId });
    const res = await post('/internal/conhecimento/buscar', { clinicaId: clinicaTesteId, pergunta: 'onde fica o endereço na Rua das Acácias?' });
    expect(res.statusCode).toBe(200);
    const { resultados } = res.json();
    expect(resultados[0].titulo).toBe('Endereço');
    expect(resultados).toHaveLength(4); // default
    const sims: number[] = resultados.map((r: { similaridade: number }) => r.similaridade);
    expect(sims).toEqual([...sims].sort((a, b) => b - a));
    expect(sims.every((s) => s >= 0 && s <= 1)).toBe(true);

    const limitado = await post('/internal/conhecimento/buscar', { clinicaId: clinicaTesteId, pergunta: 'convênios', limite: 2 });
    expect(limitado.json().resultados).toHaveLength(2);
    expect(limitado.json().resultados[0].titulo).toBe('Convênios');

    // outra clínica não enxerga estes documentos
    const outra = await post('/internal/conhecimento/buscar', { clinicaId: clinicaSeedId, pergunta: 'Rua das Acácias Odonto Vida' });
    const ids = new Set(resultados.map((r: { id: string }) => r.id));
    expect(outra.json().resultados.some((r: { id: string }) => ids.has(r.id))).toBe(false);
  });

  it('valida limite (máx 8), pergunta vazia e token', async () => {
    expect((await post('/internal/conhecimento/buscar', { clinicaId: clinicaTesteId, pergunta: 'x', limite: 9 })).statusCode).toBe(400);
    expect((await post('/internal/conhecimento/buscar', { clinicaId: clinicaTesteId, pergunta: '  ' })).statusCode).toBe(400);
    expect((await post('/internal/conhecimento/buscar', { clinicaId: clinicaTesteId, pergunta: 'x' }, {})).statusCode).toBe(401);
  });
});

describe('histórico no GET pendentes', () => {
  it('traz clínica e as últimas 30 mensagens anteriores às pendentes, em ordem', async () => {
    const tel = amb.novoTelefone();
    const [p] = await amb.db.insert(pacientes).values({ clinica_id: clinicaSeedId, telefone: tel }).returning();
    const [c] = await amb.db.insert(conversas).values({ clinica_id: clinicaSeedId, paciente_id: p!.id, provider: 'simulador' }).returning();
    const base = Date.now() - 3_600_000;
    const linhas = Array.from({ length: 40 }, (_, i) => ({
      clinica_id: clinicaSeedId,
      conversa_id: c!.id,
      autor: (i % 2 === 0 ? 'paciente' : 'bot') as 'paciente' | 'bot',
      conteudo: `h${i}`,
      criado_em: new Date(base + i * 1000),
      processada_em: new Date(base + i * 1000 + 500),
    }));
    await amb.db.insert(mensagens).values(linhas);
    await amb.db.insert(mensagens).values([
      { clinica_id: clinicaSeedId, conversa_id: c!.id, autor: 'paciente', conteudo: 'pendente 1', criado_em: new Date(base + 100_000) },
      { clinica_id: clinicaSeedId, conversa_id: c!.id, autor: 'paciente', conteudo: 'pendente 2', criado_em: new Date(base + 101_000) },
    ]);

    const res = await amb.app.inject({ method: 'GET', url: `/internal/conversas/${c!.id}/pendentes?jobId=h`, headers: AUTH });
    const corpo = res.json();
    expect(corpo.clinica).toMatchObject({ id: clinicaSeedId });
    expect(typeof corpo.clinica.nome).toBe('string');
    expect(corpo.mensagens.map((m: { conteudo: string }) => m.conteudo)).toEqual(['pendente 1', 'pendente 2']);
    expect(corpo.historico).toHaveLength(30);
    expect(corpo.historico.map((m: { conteudo: string }) => m.conteudo)).toEqual(Array.from({ length: 30 }, (_, i) => `h${i + 10}`));
    expect(corpo.historico[0]).toMatchObject({ autor: 'paciente' });
    expect(corpo.historico[1]).toMatchObject({ autor: 'bot' });
    expect(typeof corpo.historico[0].criado_em).toBe('string');
  });
});

describe('OpenAPI', () => {
  it('expõe as rotas novas', async () => {
    const paths = (await amb.app.inject({ method: 'GET', url: '/docs/json' })).json().paths;
    expect(paths['/internal/pacientes']).toBeDefined();
    expect(paths['/internal/conhecimento/buscar']).toBeDefined();
  });
});
