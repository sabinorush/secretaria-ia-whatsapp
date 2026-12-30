import { config as carregarEnv } from 'dotenv';
import { resolve } from 'node:path';
import { z } from 'zod';

// Carrega o .env da raiz do monorepo (api/src -> raiz). Variáveis já definidas no ambiente têm prioridade.
carregarEnv({ path: resolve(import.meta.dirname, '../../.env'), quiet: true });

const ehVerdadeiro = (v: string) => !['false', '0', 'no', 'off', ''].includes(v.trim().toLowerCase());
const booleano = (padrao: boolean) => z.string().default(String(padrao)).transform(ehVerdadeiro);
// Booleano cujo padrão depende de NODE_ENV: fica indefinido aqui e é resolvido no transform final
const booleanoOpcional = z.string().optional().transform((v) => (v === undefined ? undefined : ehVerdadeiro(v)));

const esquemaBase = z.object({
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().min(1),
  PORT: z.coerce.number().int().positive().default(3000),
  INTERNAL_TOKEN: z.string().min(8),
  API_URL: z.string().url().default('http://localhost:3000'),
  WHATSAPP_PROVIDER: z.enum(['cloud', 'simulador']).default('simulador'),
  WHATSAPP_TOKEN: z.string().default(''),
  WHATSAPP_PHONE_NUMBER_ID: z.string().default(''),
  WHATSAPP_APP_SECRET: z.string().default(''),
  WHATSAPP_VERIFY_TOKEN: z.string().default(''),
  WHATSAPP_GRAPH_VERSION: z.string().default('v23.0'),
  // Fila BullMQ consumida pelo worker do agente
  FILA_NOME: z.string().min(1).default('conversas'),
  // Janela de debounce por conversa (ms): cada nova mensagem reinicia a contagem
  // TTL da trava Redis por conversa (processando:<id>)
  TRAVA_TTL_MS: z.coerce.number().int().positive().default(120000),
  // Embeddings locais (RAG): modelo ONNX do Hugging Face, precisão e cache em disco
  EMBEDDINGS_MODELO: z.string().min(1).default('Xenova/multilingual-e5-small'),
  EMBEDDINGS_DTYPE: z.enum(['fp32', 'fp16', 'q8', 'int8', 'uint8', 'q4']).default('q8'),
  EMBEDDINGS_CACHE_DIR: z.string().min(1).default('.cache/modelos'),
  // Agenda: regras de horário livre
  AGENDA_ANTECEDENCIA_MIN: z.coerce.number().int().nonnegative().default(120),
  AGENDA_GRADE_MIN: z.coerce.number().int().positive().default(30),
  AGENDA_DIAS_BUSCA: z.coerce.number().int().positive().max(60).default(14),
  AGENDA_FILA_NOME: z.string().min(1).default('agenda'),
  // Google Agenda (espelho): caminho do JSON da conta de serviço (SEGREDO, fora do git) e agenda do 1o profissional
  GOOGLE_CREDENCIAIS_ARQUIVO: z.string().default(''),
  GOOGLE_CALENDARIO_ID: z.string().default(''),
  NODE_ENV: z.string().default('development'),
  // Painel: segredo de assinatura do cookie de sessão. Obrigatório (>= 32 caracteres) com NODE_ENV=production;
  // em desenvolvimento, se vazio, a API gera um aleatório a cada boot (ver servicos/sessao.ts)
  SESSAO_SEGREDO: z.string().default(''),
  // Confirmação D-1: agendador diário (hora local da clínica), fila BullMQ própria e template da Cloud API
  CONFIRMACAO_ATIVA: z
    .string()
    .default('true')
    .transform((v) => !['false', '0', 'no', 'off'].includes(v.trim().toLowerCase())),
  CONFIRMACAO_HORA: z.coerce.number().int().min(0).max(23).default(18),
  CONFIRMACAO_FILA_NOME: z.string().min(1).default('confirmacoes'),
  WHATSAPP_TEMPLATE_CONFIRMACAO: z.string().min(1).default('confirmacao_consulta'),
  WHATSAPP_TEMPLATE_IDIOMA: z.string().min(1).default('pt_BR'),
  // OPCIONAL: similaridade mínima (0..1) abaixo da qual a busca conta como "sem resposta" nos indicadores. Padrão 0 =
  // desligado: com o multilingual-e5-small nenhum limiar separa bem respondida de não respondida; o agente avisa por
  // POST /internal/conhecimento/sem-resposta.
  RAG_SIMILARIDADE_MINIMA: z.coerce.number().min(0).max(1).default(0),
  DEBOUNCE_MS: z.coerce.number().int().nonnegative().default(3000),
  // Admin do painel criado pelo seed. Em produção ADMIN_EMAIL e ADMIN_SENHA são obrigatórias (ver db/seed.ts); em
  // desenvolvimento são ignoradas (vale a credencial de desenvolvimento do README). A senha só é sobrescrita em um
  // admin já existente com ADMIN_REDEFINIR_SENHA=true.
  ADMIN_EMAIL: z.string().default(''),
  ADMIN_SENHA: z.string().default(''),
  ADMIN_REDEFINIR_SENHA: booleano(false),
  // Simulador: com login (padrão em produção) as rotas exigem a sessão do painel e a página HTML antiga some (404)
  SIMULADOR_EXIGE_LOGIN: booleanoOpcional,
  // Limite de mensagens por sessão (ou IP, sem login) por janela; 0 = sem limite. Padrão: 30 em produção, 0 fora dela
  SIMULADOR_LIMITE_MENSAGENS: z.coerce.number().int().nonnegative().optional(),
  SIMULADOR_LIMITE_JANELA_MIN: z.coerce.number().int().positive().default(10),
  // Swagger em /docs: padrão ligado em desenvolvimento e desligado em produção
  DOCS_ATIVO: booleanoOpcional,
  // Liga o trustProxy do Fastify (IP real pelos cabeçalhos X-Forwarded-*). Só com a API inacessível diretamente
  CONFIAR_PROXY: booleano(false),
  // Tamanho máximo do corpo das requisições, em KB
  LIMITE_CORPO_KB: z.coerce.number().int().positive().default(256),
});

const esquemaEnv = esquemaBase.transform((e) => {
  const producao = e.NODE_ENV === 'production';
  return {
    ...e,
    SIMULADOR_EXIGE_LOGIN: e.SIMULADOR_EXIGE_LOGIN ?? producao,
    SIMULADOR_LIMITE_MENSAGENS: e.SIMULADOR_LIMITE_MENSAGENS ?? (producao ? 30 : 0),
    DOCS_ATIVO: e.DOCS_ATIVO ?? !producao,
  };
});

export type Env = z.output<typeof esquemaEnv>;

/** Placeholder do .env.example: nunca aceito como token interno em produção. */
export const TOKEN_INTERNO_PLACEHOLDER = 'troque-este-token-interno';

/**
 * Confere o que não pode subir inseguro em produção (chamado no boot da API). Lança com uma mensagem clara.
 * Fora de produção não valida nada. O segredo de sessão tem a sua própria checagem (servicos/sessao.ts).
 */
export function validarProducao(env: Env): void {
  if (env.NODE_ENV !== 'production') return;
  if (env.INTERNAL_TOKEN.length < 32 || env.INTERNAL_TOKEN === TOKEN_INTERNO_PLACEHOLDER) {
    throw new Error('INTERNAL_TOKEN precisa ter pelo menos 32 caracteres em produção (ex.: openssl rand -hex 32)');
  }
  if (env.WHATSAPP_PROVIDER === 'cloud' && !env.WHATSAPP_APP_SECRET) {
    throw new Error('WHATSAPP_APP_SECRET é obrigatório em produção com WHATSAPP_PROVIDER=cloud (sem ele o webhook responde sempre 401)');
  }
}

export function carregarConfig(origem: NodeJS.ProcessEnv = process.env): Env {
  const resultado = esquemaEnv.safeParse(origem);
  if (!resultado.success) {
    const problemas = resultado.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Variáveis de ambiente inválidas: ${problemas}`);
  }
  return resultado.data;
}
