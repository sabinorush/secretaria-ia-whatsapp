import { carregarConfig } from '../config.js';
import { criarEmbedderLocal } from '../embeddings/embedder.js';
import { indexarPendentes } from '../servicos/conhecimento.js';
import { criarConexao } from './conexao.js';

// Execução direta: `pnpm db:indexar` (ou `node dist/db/indexar.js` no container). Idempotente.
const env = carregarConfig();
const { pool, db } = criarConexao(env.DATABASE_URL);
try {
  const inicio = Date.now();
  const r = await indexarPendentes(db, criarEmbedderLocal(env));
  console.log(`Indexação concluída: ${r.indexados} de ${r.documentos} documentos em ${Date.now() - inicio} ms.`);
} finally {
  await pool.end();
}
