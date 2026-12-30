import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { resolve } from 'node:path';
import { carregarConfig } from '../config.js';
import { criarConexao } from './conexao.js';

const env = carregarConfig();
const { pool, db } = criarConexao(env.DATABASE_URL);

try {
  await migrate(db, { migrationsFolder: resolve(import.meta.dirname, 'migrations') });
  console.log('Migrações aplicadas.');
} finally {
  await pool.end();
}
